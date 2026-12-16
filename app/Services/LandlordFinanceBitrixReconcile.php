<?php

namespace App\Services;

use App\Models\LandlordFinanceSheet;
use Illuminate\Support\Facades\Log;
use RuntimeException;
use Throwable;

class LandlordFinanceBitrixReconcile
{
    public function __construct(
        private readonly BitrixRest $bitrixRest,
        private readonly AlmaApi $almaApi,
        private readonly TelegramAlert $telegramAlert,
        private readonly TelegramAlertText $telegramText,
        private readonly BitrixOAuth $oauth,
    ) {}

    /**
     * Compare registry Alma external_ids with Bitrix SPA 148 owner/apartment.
     * Also alerts actionable inactive registry errors (missing Alma client, etc.).
     *
     * @param  list<int>|null  $registryIds
     * @return array{checked: int, matched: int, mismatched: int, missing_bitrix: int, inactive_actionable: int, issues: list<array<string, mixed>>}
     */
    public function reconcile(?array $registryIds = null, bool $notify = true): array
    {
        $logger = Log::channel('landlord_finance');
        $query = LandlordFinanceSheet::query()
            ->active()
            ->whereNotNull('landlord_id')
            ->whereNotNull('apart_id')
            ->where('landlord_id', '!=', '')
            ->where('apart_id', '!=', '')
            ->orderBy('id');

        if ($registryIds !== null && $registryIds !== []) {
            $query->whereIn('id', $registryIds);
        }

        $checked = 0;
        $matched = 0;
        $mismatched = 0;
        $missingBitrix = 0;
        $issues = [];

        foreach ($query->cursor() as $entry) {
            $checked++;
            try {
                $result = $this->checkEntry($entry);
            } catch (Throwable $e) {
                $mismatched++;
                $issue = [
                    'registry_id' => $entry->id,
                    'spreadsheet_id' => $entry->spreadsheet_id,
                    'sheet_name' => $entry->sheet_name,
                    'alma_landlord_external_id' => (string) $entry->landlord_id,
                    'alma_apart_external_id' => (string) $entry->apart_id,
                    'status' => 'error',
                    'message' => $e->getMessage(),
                ];
                $issues[] = $issue;
                $logger->warning('Landlord finance Bitrix reconcile error', $issue);

                continue;
            }

            if ($result['status'] === 'matched') {
                $matched++;

                continue;
            }

            if ($result['status'] === 'missing_bitrix') {
                $missingBitrix++;
            } else {
                $mismatched++;
            }

            $issues[] = $result;
            $logger->warning('Landlord finance Bitrix reconcile mismatch', $result);
        }

        $inactiveIssues = $this->actionableInactiveIssues($registryIds);
        foreach ($inactiveIssues as $issue) {
            $issues[] = $issue;
            $logger->warning('Landlord finance actionable inactive error', $issue);
        }

        $summary = [
            'checked' => $checked,
            'matched' => $matched,
            'mismatched' => $mismatched,
            'missing_bitrix' => $missingBitrix,
            'inactive_actionable' => count($inactiveIssues),
            'issues' => $issues,
        ];

        $logger->info('Landlord finance Bitrix reconcile finished', [
            'checked' => $checked,
            'matched' => $matched,
            'mismatched' => $mismatched,
            'missing_bitrix' => $missingBitrix,
            'inactive_actionable' => count($inactiveIssues),
            'issues' => count($issues),
        ]);

        if ($notify && $issues !== []) {
            $this->notifyIssues($issues);
        }

        return $summary;
    }

    /**
     * @return array<string, mixed>
     */
    private function checkEntry(LandlordFinanceSheet $entry): array
    {
        $almaLandlord = trim((string) $entry->landlord_id);
        $almaLandlord2 = trim((string) ($entry->landlord_id_2 ?? ''));
        $almaUnit = trim((string) $entry->apart_id);
        $base = [
            'registry_id' => $entry->id,
            'spreadsheet_id' => $entry->spreadsheet_id,
            'sheet_name' => $entry->sheet_name,
            'title' => $entry->title,
            'alma_landlord_external_id' => $almaLandlord,
            'alma_landlord_external_id_2' => $almaLandlord2 !== '' ? $almaLandlord2 : null,
            'alma_apart_external_id' => $almaUnit,
        ];

        $ownerships = $this->bitrixOwnershipsForApartment($almaUnit);
        if ($ownerships === []) {
            return $base + [
                'status' => 'missing_bitrix',
                'message' => 'Bitrix SPA 148 not found for apartment '.$almaUnit,
            ];
        }

        $ownership = $this->pickCurrentOwnership($ownerships, (int) ($entry->bitrix_ownership_id ?? 0));
        $bitrixContactIds = $this->ownershipContactIds($ownership);
        $bitrixApartmentId = $this->firstId(
            $ownership['parentId144'] ?? null,
            $ownership['ufCrm10_1693823301'] ?? null,
        );
        $bitrixOwnershipId = (int) ($ownership['id'] ?? 0);

        $ownerIds = array_values(array_filter([$almaLandlord, $almaLandlord2], static fn (string $id): bool => $id !== ''));
        $matchedContactId = '';
        foreach ($ownerIds as $ownerId) {
            if (in_array($ownerId, $bitrixContactIds, true)) {
                $matchedContactId = $ownerId;
                break;
            }
        }
        $ownerMatch = $matchedContactId !== '';
        $apartmentMatch = $bitrixApartmentId !== '' && $bitrixApartmentId === $almaUnit;
        $bitrixSide = $bitrixContactIds !== [] ? implode(',', $bitrixContactIds) : '∅';

        $almaContractOwner = $this->almaActiveOwnerExternalId($bitrixOwnershipId);
        $almaOwnerMatch = $almaContractOwner === null
            || $almaContractOwner === ''
            || in_array($almaContractOwner, $bitrixContactIds, true);

        if ($ownerMatch && $apartmentMatch && $almaOwnerMatch) {
            if ((int) ($entry->bitrix_ownership_id ?? 0) !== $bitrixOwnershipId && $bitrixOwnershipId > 0) {
                $entry->forceFill(['bitrix_ownership_id' => $bitrixOwnershipId])->save();
            }

            return $base + [
                'status' => 'matched',
                'bitrix_ownership_id' => $bitrixOwnershipId,
                'bitrix_contact_id' => $matchedContactId,
                'bitrix_apartment_id' => $bitrixApartmentId,
            ];
        }

        $parts = [];
        if (! $ownerMatch) {
            $almaSide = $almaLandlord2 !== ''
                ? $almaLandlord.'|'.$almaLandlord2
                : $almaLandlord;
            $parts[] = 'owner external_id Alma='.$almaSide.' Bitrix contactIds='.$bitrixSide;
        }
        if (! $apartmentMatch) {
            $parts[] = 'apartment external_id Alma='.$almaUnit.' Bitrix='.($bitrixApartmentId !== '' ? $bitrixApartmentId : '∅');
        }
        if (! $almaOwnerMatch) {
            $parts[] = 'Alma owner-contract client='.$almaContractOwner.' not in Bitrix contactIds='.$bitrixSide;
        }

        return $base + [
            'status' => 'mismatched',
            'bitrix_ownership_id' => $bitrixOwnershipId,
            'bitrix_contact_id' => $matchedContactId !== '' ? $matchedContactId : ($bitrixContactIds[0] ?? ''),
            'bitrix_apartment_id' => $bitrixApartmentId,
            'bitrix_title' => (string) ($ownership['title'] ?? ''),
            'bitrix_stage' => (string) ($ownership['stageId'] ?? ''),
            'message' => implode('; ', $parts),
        ];
    }

    /**
     * Active Alma owner-contract client.external_id for Bitrix ownership id, or null if none.
     */
    private function almaActiveOwnerExternalId(int $bitrixOwnershipId): ?string
    {
        if ($bitrixOwnershipId <= 0) {
            return null;
        }

        $contract = $this->almaApi->landlordByExternalId((string) $bitrixOwnershipId);
        if ($contract === null) {
            return null;
        }

        $usage = is_array($contract['unit_usage'] ?? null) ? $contract['unit_usage'] : [];
        $status = strtolower(trim((string) ($usage['status'] ?? '')));
        if ($status !== '' && $status !== 'active') {
            return null;
        }

        $clientId = (int) ($usage['client_id'] ?? 0);
        if ($clientId <= 0) {
            return null;
        }

        $client = $this->almaApi->clientById($clientId);
        $externalId = trim((string) ($client['external_id'] ?? ''));

        return $externalId !== '' ? $externalId : null;
    }

    /**
     * Inactive registry rows with actionable last_error (should Telegram like mismatches).
     *
     * @param  list<int>|null  $registryIds
     * @return list<array<string, mixed>>
     */
    private function actionableInactiveIssues(?array $registryIds): array
    {
        $query = LandlordFinanceSheet::query()
            ->where('is_active', false)
            ->whereNotNull('last_error')
            ->where('last_error', '!=', '')
            ->orderBy('id');

        if ($registryIds !== null && $registryIds !== []) {
            $query->whereIn('id', $registryIds);
        }

        $issues = [];
        foreach ($query->cursor() as $entry) {
            $error = trim((string) $entry->last_error);
            if (! $this->isActionableRegistryError($error)) {
                continue;
            }

            $issues[] = [
                'registry_id' => $entry->id,
                'spreadsheet_id' => $entry->spreadsheet_id,
                'sheet_name' => $entry->sheet_name,
                'title' => $entry->title,
                'alma_landlord_external_id' => (string) ($entry->landlord_id ?? ''),
                'alma_apart_external_id' => (string) ($entry->apart_id ?? ''),
                'status' => 'inactive_error',
                'message' => $error,
            ];
        }

        return $issues;
    }

    /**
     * Whether inactive last_error is an actionable ops signal (not housekeeping).
     */
    private function isActionableRegistryError(string $error): bool
    {
        if ($error === '') {
            return false;
        }

        if (str_contains($error, 'Alma client missing')
            || str_contains($error, 'Alma unit missing')
            || str_contains($error, 'outdated vs Bitrix Actual')
            || str_starts_with($error, 'Alma ')) {
            return true;
        }

        return false;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function bitrixOwnershipsForApartment(string $apartmentBitrixId): array
    {
        $domain = rtrim(trim((string) config('services.bitrix.portal_domain', '')), '/');
        $entityTypeId = (int) config('services.landlord_finance.bitrix_ownership_entity_type_id', 148);

        $response = $this->bitrixRest->postJson('crm.item.list.json', [
            'entityTypeId' => $entityTypeId,
            'filter' => [
                'ufCrm10_1693823301' => $apartmentBitrixId,
            ],
            'select' => [
                'id',
                'title',
                'stageId',
                'contactId',
                'contactIds',
                'parentId144',
                'ufCrm10_1693823301',
            ],
            'order' => ['id' => 'DESC'],
        ], $domain);

        $items = $response['result']['items'] ?? null;
        if (! is_array($items)) {
            $items = $response['result'] ?? [];
        }
        if (! is_array($items)) {
            throw new RuntimeException('Bitrix ownership list response is invalid.');
        }

        return array_values(array_filter($items, 'is_array'));
    }

    /**
     * @param  list<array<string, mixed>>  $ownerships
     * @return array<string, mixed>
     */
    private function pickCurrentOwnership(array $ownerships, int $preferredId): array
    {
        foreach ($ownerships as $item) {
            $stage = strtoupper((string) ($item['stageId'] ?? ''));
            if (str_contains($stage, ':NEW') || str_contains($stage, 'PREPARATION') || str_contains($stage, 'PROCESS')) {
                return $item;
            }
        }

        if ($preferredId > 0) {
            foreach ($ownerships as $item) {
                if ((int) ($item['id'] ?? 0) === $preferredId) {
                    return $item;
                }
            }
        }

        return $ownerships[0];
    }

    /**
     * @param  array<string, mixed>  $ownership
     * @return list<string>
     */
    private function ownershipContactIds(array $ownership): array
    {
        $ids = [];
        foreach ((array) ($ownership['contactIds'] ?? []) as $raw) {
            $id = trim((string) $raw);
            if ($id !== '' && $id !== '0') {
                $ids[] = $id;
            }
        }

        $primary = trim((string) ($ownership['contactId'] ?? ''));
        if ($primary !== '' && $primary !== '0') {
            $ids[] = $primary;
        }

        return array_values(array_unique($ids));
    }

    /**
     * @param  list<array<string, mixed>>  $issues
     */
    private function notifyIssues(array $issues): void
    {
        $lines = [];
        foreach (array_slice($issues, 0, 15) as $issue) {
            $lines[] = '#'.($issue['registry_id'] ?? '?')
                .' unit='.($issue['alma_apart_external_id'] ?? '')
                .' '.($issue['message'] ?? ($issue['status'] ?? ''));
        }
        if (count($issues) > 15) {
            $lines[] = '… ещё '.(count($issues) - 15);
        }

        $domain = null;
        $portals = $this->oauth->configuredPortals();
        if (isset($portals['AE'])) {
            $domain = $portals['AE'];
        }

        $message = $this->telegramText->message(
            '📊',
            'Landlord finance: ошибки Alma ↔ Bitrix / реестр',
            $domain,
            'ошибок: '.count($issues)."\n".implode("\n", $lines),
        );

        $this->telegramAlert->notifyOnce(
            'landlord_finance_bitrix_reconcile_'.md5(json_encode($issues)),
            $message,
        );
    }

    /**
     * @param  mixed  ...$candidates
     */
    private function firstId(mixed ...$candidates): string
    {
        foreach ($candidates as $candidate) {
            if (is_array($candidate)) {
                $candidate = $candidate[0] ?? null;
            }
            $value = trim((string) ($candidate ?? ''));
            if ($value !== '' && $value !== '0') {
                return $value;
            }
        }

        return '';
    }
}
