<?php

namespace App\Services\AlmaBridge;

use App\Services\AlmaApi;
use Illuminate\Support\Facades\Cache;
use InvalidArgumentException;
use RuntimeException;
use Throwable;

class TenantContractService
{
    public function __construct(
        private readonly AlmaApi $almaApi,
    ) {}

    /**
     * Create tenant contract in Alma from Bitrix id.
     *
     * @return array<string, mixed>
     */
    public function create(int|string $bitrixId, string $projectName): array
    {
        return $this->upsert($bitrixId, $projectName, ['force_create' => true]);
    }

    /**
     * Update tenant contract in Alma from Bitrix id.
     *
     * @return array<string, mixed>
     */
    public function update(int|string $bitrixId, string $projectName): array
    {
        return $this->upsert($bitrixId, $projectName, ['force_update' => true]);
    }

    /**
     * Upsert tenant contract (webhook / manual): create, update or archive by stage.
     *
     * @param  array{skip_if_integration_update?: bool, force_create?: bool, force_update?: bool}  $options
     * @return array<string, mixed>
     */
    public function upsert(int|string $bitrixId, string $projectName, array $options = []): array
    {
        if (! BridgeSupport::enabled()) {
            BridgeSupport::log()->info(BridgeSupport::trans('log.bridge_disabled_tenant', [], $projectName), [
                'contract_id' => $bitrixId,
                'project' => $projectName,
            ]);

            return ['skipped' => true, 'reason' => 'bridge_disabled'];
        }

        $bitrix = BitrixWebhookClient::forProject($projectName);
        $contractTypeId = ProjectMapping::contractTypeId($projectName);
        $contractData = [];

        try {
            $contractRes = $bitrix->call('crm.item.get', [
                'entityTypeId' => $contractTypeId,
                'id' => $bitrixId,
            ]);
            $contractData = $contractRes['result']['item'] ?? null;
            if (! is_array($contractData)) {
                throw new RuntimeException(BridgeSupport::trans('error.contract_not_found_bitrix', [], $projectName));
            }

            if (! empty($options['skip_if_integration_update'])) {
                if (BridgeSupport::isWebhookEcho(
                    $bitrix,
                    $contractTypeId,
                    $bitrixId,
                    $contractData,
                    $bitrix->restUserId()
                )) {
                    BridgeSupport::log()->info(BridgeSupport::trans('log.tenant_echo_skip', [], $projectName), [
                        'contract_id' => $bitrixId,
                    ]);

                    return ['skipped' => true, 'reason' => 'alma_comment_echo'];
                }
            }

            if ($this->shouldArchive($contractData, $projectName)) {
                $externalId = (string) ($contractData['id'] ?? $bitrixId);
                $existingArchive = $this->almaApi->tenantByExternalId($externalId);
                if ($existingArchive === null) {
                    BridgeSupport::log()->info(BridgeSupport::trans('log.contract_archive_missing', [], $projectName), [
                        'contract_id' => $bitrixId,
                        'project' => $projectName,
                    ]);

                    return ['method' => 'ARCHIVE', 'external_id' => $externalId, 'skipped' => true, 'reason' => 'not_in_alma'];
                }
                if (BridgeSupport::isAlmaContractArchived($existingArchive)) {
                    BridgeSupport::log()->info(BridgeSupport::trans('log.contract_already_archived', [], $projectName), [
                        'contract_id' => $bitrixId,
                        'project' => $projectName,
                    ]);

                    return ['method' => 'ARCHIVE', 'external_id' => $externalId];
                }
                try {
                    $this->almaApi->archiveTenant($externalId, true);
                } catch (RuntimeException $e) {
                    if (! str_contains(strtolower($e->getMessage()), 'already archived')) {
                        throw $e;
                    }
                    BridgeSupport::log()->info(BridgeSupport::trans('log.contract_already_archived', [], $projectName), [
                        'contract_id' => $bitrixId,
                        'project' => $projectName,
                    ]);

                    return ['method' => 'ARCHIVE', 'external_id' => $externalId];
                }
                BridgeSupport::log()->info(BridgeSupport::trans('log.contract_archived', [], $projectName), [
                    'contract_id' => $bitrixId,
                    'project' => $projectName,
                ]);
                try {
                    BridgeSupport::addCrmTimelineComment(
                        $bitrix,
                        $contractTypeId,
                        $bitrixId,
                        BridgeSupport::formatContractArchiveStageComment($projectName)
                    );
                } catch (Throwable $commentError) {
                    BridgeSupport::log()->warning(BridgeSupport::trans('log.contract_comment_failed', [], $projectName), [
                        'contract_id' => $bitrixId,
                        'error' => $commentError->getMessage(),
                    ]);
                }

                return ['method' => 'ARCHIVE', 'external_id' => $externalId];
            }

            $contactId = $contractData['contactId'] ?? $contractData['CONTACT_ID'] ?? null;
            if ($contactId === null || $contactId === '' || (int) $contactId <= 0) {
                throw new InvalidArgumentException(BridgeSupport::trans('error.contact_not_linked', [], $projectName));
            }
            $contactRes = $bitrix->call('crm.contact.get', ['id' => $contactId]);
            $contact = $contactRes['result'] ?? null;
            if (! is_array($contact)) {
                throw new RuntimeException(BridgeSupport::trans('error.contact_fetch_failed', [], $projectName));
            }

            $emailField = ProjectMapping::getTenantField('email', $projectName);
            $clientData = BridgeSupport::contactToClient($contact, $emailField, $projectName);
            $clientData = $this->enrichClientData($clientData, $contractData, $projectName);

            $unitField = ProjectMapping::getContractField('unit_id', $projectName);
            $unitExternalId = (string) (ProjectMapping::itemValue($contractData, $unitField) ?? '');
            if ($unitExternalId === '') {
                throw new InvalidArgumentException(BridgeSupport::trans('error.unit_not_linked', [], $projectName));
            }

            $contractTypeField = ProjectMapping::getContractField('contract_type', $projectName);
            $contractType = (string) (ProjectMapping::itemValue($contractData, $contractTypeField) ?? '');
            $typeContract = ProjectMapping::mapContractType($contractType, $projectName);
            if ($typeContract === null) {
                throw new InvalidArgumentException(BridgeSupport::trans('error.unknown_contract_type', ['type' => $contractType], $projectName));
            }

            $clientAlmaId = $this->ensureClientExists($clientData, $contractType, $projectName);
            $unitAlmaId = $this->findAlmaObjectById($unitExternalId, $projectName);

            $startField = ProjectMapping::getContractField('start_date', $projectName);
            $endField = ProjectMapping::getContractField('end_date', $projectName);
            $startDate = BridgeSupport::formatDateForAlma(ProjectMapping::itemValue($contractData, $startField));
            $endDate = BridgeSupport::formatDateForAlma(ProjectMapping::itemValue($contractData, $endField));
            if ($startDate === '' || $endDate === '') {
                throw new InvalidArgumentException(BridgeSupport::trans('error.dates_required_contract', [], $projectName));
            }

            $terminationDate = $this->apartmentTerminationDate($bitrix, $unitExternalId, $projectName);
            if ($terminationDate !== null && substr($endDate, 0, 10) > $terminationDate) {
                throw new InvalidArgumentException(
                    BridgeSupport::trans('error.contract_end_after_termination', [
                        'end' => substr($endDate, 0, 10),
                        'termination' => $terminationDate,
                    ], $projectName)
                );
            }

            $payload = [
                'external_id' => (string) ($contractData['id'] ?? $bitrixId),
                'unit_id' => $unitAlmaId,
                'client_id' => $clientAlmaId,
                'name' => (string) ($contractData['title'] ?? ''),
                'start_date' => $startDate,
                'end_date' => $endDate,
                'price' => number_format((float) ($contractData['opportunity'] ?? 0), 2, '.', ''),
                'type_contract' => $typeContract,
                'rent_type' => $typeContract === 'Ejari' ? 'long_term' : 'short_term',
            ];

            $historyField = ProjectMapping::getContractField('history', $projectName);
            if ($historyField !== null) {
                $history = ProjectMapping::itemValue($contractData, $historyField);
                if (is_array($history)) {
                    $history = implode('; ', array_filter(array_map(
                        static fn ($v) => trim((string) $v),
                        $history
                    )));
                } else {
                    $history = trim((string) ($history ?? ''));
                }
                if ($history !== '') {
                    $payload['history'] = $history;
                }
            }

            $contractScanField = ProjectMapping::getContractField('contract_scan', $projectName);
            if ($contractScanField !== null) {
                $scanId = $this->almaApi->uploadExternalImage(
                    ProjectMapping::itemValue($contractData, $contractScanField),
                    'Contract document'
                );
                if ($scanId !== null) {
                    $payload['contract_scan'] = $scanId;
                }
            }

            $payingPartyField = ProjectMapping::getContractField('paying_party', $projectName);
            if ($payingPartyField !== null) {
                $payload['paying_party'] = trim((string) (ProjectMapping::itemValue($contractData, $payingPartyField) ?? ''));
            }

            $existing = $this->almaApi->tenantByExternalId($payload['external_id']);

            if (! empty($options['force_create'])) {
                if ($existing !== null && BridgeSupport::isAlmaContractArchived($existing)) {
                    $this->clearArchivedId($existing, $projectName);
                    $existing = null;
                }
                if ($existing !== null) {
                    throw new RuntimeException(BridgeSupport::trans('error.contract_exists_use_update', [], $projectName));
                }
                $created = $this->createTenantOrUpdateOnConflict($payload, $projectName);
                BridgeSupport::log()->info(BridgeSupport::trans('log.contract_sync_ok', [], $projectName), [
                    'contract_id' => $bitrixId,
                    'alma_id' => $created['response']['id'] ?? null,
                    'method' => $created['method'],
                ]);

                return $this->finishSync($bitrix, $contractTypeId, $bitrixId, $created, $clientAlmaId, $projectName);
            }

            if (! empty($options['force_update'])) {
                if ($existing === null) {
                    throw new RuntimeException(BridgeSupport::trans('error.contract_not_found_use_create', [], $projectName));
                }
                if (BridgeSupport::isAlmaContractArchived($existing)) {
                    $this->clearArchivedId($existing, $projectName);
                    $created = $this->createTenantOrUpdateOnConflict($payload, $projectName);
                    BridgeSupport::log()->info(BridgeSupport::trans('log.contract_recreated_archive', [], $projectName), [
                        'contract_id' => $bitrixId,
                        'alma_id' => $created['response']['id'] ?? null,
                    ]);

                    return $this->finishSync($bitrix, $contractTypeId, $bitrixId, $created, $clientAlmaId, $projectName);
                }
                unset($payload['client_id']);
                $updated = $this->almaApi->updateTenantContract($existing['id'], $payload);
                BridgeSupport::log()->info(BridgeSupport::trans('log.contract_sync_ok', [], $projectName), [
                    'contract_id' => $bitrixId,
                    'alma_id' => $existing['id'],
                    'method' => 'PATCH',
                ]);

                return ['method' => 'PATCH', 'response' => $updated];
            }

            if ($existing !== null) {
                if (BridgeSupport::isAlmaContractArchived($existing)) {
                    $this->clearArchivedId($existing, $projectName);
                    $created = $this->createTenantOrUpdateOnConflict($payload, $projectName);
                    BridgeSupport::log()->info(BridgeSupport::trans('log.contract_sync_ok', [], $projectName), [
                        'contract_id' => $bitrixId,
                        'alma_id' => $created['response']['id'] ?? null,
                        'method' => $created['method'],
                    ]);

                    return $this->finishSync($bitrix, $contractTypeId, $bitrixId, $created, $clientAlmaId, $projectName);
                }
                unset($payload['client_id']);
                try {
                    $updated = $this->almaApi->updateTenantContract($existing['id'], $payload);
                } catch (RuntimeException $e) {
                    if (AlmaApi::isArchivedConflict($e)) {
                        $this->clearArchivedId($existing, $projectName);
                        $created = $this->createTenantOrUpdateOnConflict($payload, $projectName);
                        BridgeSupport::log()->info(BridgeSupport::trans('log.contract_recreated_usage', [], $projectName), [
                            'contract_id' => $bitrixId,
                            'alma_id' => $created['response']['id'] ?? null,
                        ]);

                        return $this->finishSync($bitrix, $contractTypeId, $bitrixId, $created, $clientAlmaId, $projectName);
                    }
                    throw $e;
                }
                BridgeSupport::log()->info(BridgeSupport::trans('log.contract_sync_ok', [], $projectName), [
                    'contract_id' => $bitrixId,
                    'alma_id' => $existing['id'],
                    'method' => 'PATCH',
                ]);

                return ['method' => 'PATCH', 'response' => $updated];
            }

            $created = $this->createTenantOrUpdateOnConflict($payload, $projectName);
            BridgeSupport::log()->info(BridgeSupport::trans('log.contract_sync_ok', [], $projectName), [
                'contract_id' => $bitrixId,
                'alma_id' => $created['response']['id'] ?? null,
                'method' => $created['method'],
            ]);

            return $this->finishSync($bitrix, $contractTypeId, $bitrixId, $created, $clientAlmaId, $projectName);
        } catch (Throwable $e) {
            try {
                $startField = ProjectMapping::getContractField('start_date', $projectName);
                $endField = ProjectMapping::getContractField('end_date', $projectName);
                $unitField = ProjectMapping::getContractField('unit_id', $projectName);
                $unitExternalId = (string) (ProjectMapping::itemValue($contractData, $unitField) ?? '');
                $almaUnitId = null;
                if ($unitExternalId !== '') {
                    $almaUnitId = $this->almaApi->rentalObjectByBitrixId($unitExternalId)['id'] ?? null;
                }
                BridgeSupport::addCrmTimelineComment(
                    $bitrix,
                    $contractTypeId,
                    $bitrixId,
                    BridgeSupport::formatSyncErrorComment(
                        $e->getMessage(),
                        $almaUnitId,
                        ProjectMapping::itemValue($contractData, $startField),
                        ProjectMapping::itemValue($contractData, $endField),
                        [
                            'project' => $projectName,
                            'bitrix_unit_id' => $unitExternalId !== '' ? $unitExternalId : null,
                        ]
                    )
                );
            } catch (Throwable) {
            }
            BridgeSupport::log()->error(BridgeSupport::trans('log.contract_sync_failed', [], $projectName), [
                'entity_id' => $bitrixId,
                'project' => $projectName,
                'error' => $e->getMessage(),
            ]);
            throw $e;
        }
    }

    /**
     * @param  array<string, mixed>  $bitrixData
     */
    private function shouldArchive(array $bitrixData, string $projectName): bool
    {
        $stageIds = ProjectMapping::tenantArchiveStages($projectName);
        $current = $bitrixData['stageId'] ?? null;

        return $current !== null && in_array((string) $current, $stageIds, true);
    }

    /**
     * @param  array<string, mixed>  $clientData
     */
    private function ensureClientExists(array $clientData, string $contractType, string $projectName): string
    {
        $isAirbnb = ProjectMapping::airbnbTypeId($projectName) === (string) $contractType;
        if (empty($clientData['email']) && $isAirbnb) {
            $clientData['email'] = $this->buildAirbnbEmail(
                (string) ($clientData['first_name'] ?? ''),
                (string) ($clientData['last_name'] ?? '')
            );
        }
        if ($isAirbnb && ! empty($clientData['last_name']) && ! str_ends_with($clientData['last_name'], ' airbnb')) {
            $clientData['last_name'] = trim($clientData['last_name']).' airbnb';
        }

        $externalId = (string) $clientData['id'];
        $lock = Cache::lock('alma-bridge:create-client:'.$externalId, 30);

        return $lock->block(15, function () use ($clientData, $contractType, $projectName, $externalId): string {
            $existing = $this->almaApi->clientByExternalId($externalId);
            if ($existing !== null && isset($existing['id'])) {
                $patch = array_filter([
                    'first_name' => $clientData['first_name'] ?? null,
                    'last_name' => $clientData['last_name'] ?? null,
                    'phone' => $clientData['phone'] ?? null,
                    'email' => ($clientData['email'] ?? '') !== '' ? mb_strtolower(trim((string) $clientData['email'])) : null,
                    'country' => $clientData['country'] ?? null,
                    'passport' => $clientData['passport'] ?? null,
                    'passport_scan' => $clientData['passport_scan'] ?? null,
                    'id_scan' => $clientData['id_scan'] ?? null,
                ], static fn ($v) => $v !== null && $v !== '');
                if ($patch !== []) {
                    $this->almaApi->updateClient((int) $existing['id'], $patch);
                }

                return (string) $existing['id'];
            }

            $noInvitation = ProjectMapping::noInviteTypes($projectName);
            $sendInvitation = ! in_array((string) $contractType, $noInvitation, true);
            $payload = array_filter([
                'external_id' => $clientData['id'],
                'first_name' => $clientData['first_name'] ?? '',
                'last_name' => $clientData['last_name'] ?? '',
                'phone' => $clientData['phone'] ?? '',
                'country' => $clientData['country'] ?? 4,
                'email' => ($clientData['email'] ?? '') !== '' ? mb_strtolower(trim((string) $clientData['email'])) : null,
                'birthday' => $clientData['birthday'] ?? '1999-06-03T00:00:00Z',
                'passport' => $clientData['passport'] ?? null,
                'passport_scan' => $clientData['passport_scan'] ?? null,
                'id_scan' => $clientData['id_scan'] ?? null,
                'is_send_password_when_creating' => $sendInvitation,
            ], static fn ($v) => $v !== null && $v !== '');

            $created = $this->almaApi->createClient($payload);

            return (string) $created['id'];
        });
    }

    private function findAlmaObjectById(string $bitrixId, string $projectName): int|string
    {
        $object = $this->almaApi->rentalObjectByBitrixId($bitrixId);
        if ($object === null || ! isset($object['id'])) {
            throw new RuntimeException(
                BridgeSupport::trans('error.apartment_not_found', ['id' => $bitrixId], $projectName)
            );
        }

        return $object['id'];
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array{method: string, response: array<string, mixed>}
     */
    private function createTenantOrUpdateOnConflict(array $payload, string $projectName): array
    {
        try {
            return [
                'method' => 'POST',
                'response' => $this->almaApi->createTenantContract($payload),
            ];
        } catch (RuntimeException $e) {
            $msg = $e->getMessage();
            if (! str_contains($msg, 'intersection') && ! str_contains($msg, 'Not a unique external id')) {
                throw $e;
            }
            $existing = $this->almaApi->tenantByExternalId((string) $payload['external_id']);
            if ($existing === null || empty($existing['id'])) {
                throw $e;
            }
            unset($payload['client_id']);
            BridgeSupport::log()->info(BridgeSupport::trans('log.contract_create_conflict_update', [], $projectName), [
                'external_id' => $payload['external_id'],
                'alma_id' => $existing['id'],
            ]);

            return [
                'method' => 'PATCH',
                'response' => $this->almaApi->updateTenantContract($existing['id'], $payload),
            ];
        }
    }

    private function apartmentTerminationDate(
        BitrixWebhookClient $bitrix,
        string $unitOrApartmentBitrixId,
        string $projectName
    ): ?string {
        $dateField = ProjectMapping::getApartmentField('date_of_refused', $projectName);
        if ($dateField === null) {
            return null;
        }

        $unitTypeId = ProjectMapping::unitTypeId($projectName);
        $apartmentTypeIds = ProjectMapping::apartmentTypeIds($projectName);
        $apartmentTypeId = $apartmentTypeIds[0] ?? null;
        if ($apartmentTypeId === null) {
            return null;
        }

        $apartmentId = null;
        if ($unitTypeId !== null) {
            try {
                $unitRes = $bitrix->call('crm.item.get', [
                    'entityTypeId' => $unitTypeId,
                    'id' => $unitOrApartmentBitrixId,
                ]);
                $unitItem = $unitRes['result']['item'] ?? null;
                if (is_array($unitItem)) {
                    $link = ProjectMapping::itemValue(
                        $unitItem,
                        ProjectMapping::unitApartmentField($projectName)
                    );
                    if (is_array($link)) {
                        $link = $link['id'] ?? reset($link);
                    }
                    if ($link !== null && $link !== '' && $link !== false) {
                        $apartmentId = $link;
                    }
                }
            } catch (Throwable) {
            }
        }

        if ($apartmentId === null) {
            try {
                $aptRes = $bitrix->call('crm.item.get', [
                    'entityTypeId' => $apartmentTypeId,
                    'id' => $unitOrApartmentBitrixId,
                ]);
                if (! empty($aptRes['result']['item'])) {
                    $apartmentId = $unitOrApartmentBitrixId;
                }
            } catch (Throwable) {
                return null;
            }
        }

        if ($apartmentId === null) {
            return null;
        }

        try {
            $apartmentRes = $bitrix->call('crm.item.get', [
                'entityTypeId' => $apartmentTypeId,
                'id' => $apartmentId,
            ]);
        } catch (Throwable) {
            return null;
        }

        $apt = $apartmentRes['result']['item'] ?? null;
        if (! is_array($apt)) {
            return null;
        }
        $raw = ProjectMapping::itemValue($apt, $dateField);
        if ($raw === null || trim((string) $raw) === '') {
            return null;
        }
        $formatted = BridgeSupport::formatDateForAlma($raw);

        return $formatted !== '' ? substr($formatted, 0, 10) : null;
    }

    /**
     * Timeline "created" comment only on POST (legacy parity) — never on PATCH.
     *
     * @param  array{method: string, response?: array<string, mixed>}  $result
     * @return array{method: string, response?: array<string, mixed>}
     */
    private function finishSync(
        BitrixWebhookClient $bitrix,
        int $contractTypeId,
        int|string $bitrixId,
        array $result,
        int|string|null $almaClientId = null,
        ?string $projectName = null,
    ): array {
        if (($result['method'] ?? '') !== 'POST') {
            return $result;
        }

        $clientId = $almaClientId
            ?? ($result['response']['unit_usage']['client_id'] ?? null)
            ?? ($result['response']['client']['id'] ?? null);
        if ($clientId === null || $clientId === '') {
            return $result;
        }

        try {
            BridgeSupport::addCrmTimelineComment(
                $bitrix,
                $contractTypeId,
                $bitrixId,
                BridgeSupport::formatContractCreatedComment($clientId, $projectName)
            );
        } catch (Throwable $commentError) {
            BridgeSupport::log()->warning(BridgeSupport::trans('log.contract_comment_failed', [], $projectName), [
                'contract_id' => $bitrixId,
                'error' => $commentError->getMessage(),
            ]);
        }

        return $result;
    }

    private function buildAirbnbEmail(string $firstName, string $lastName): string
    {
        $firstClean = preg_replace('/[^a-z0-9]/', '', mb_strtolower(trim($firstName))) ?? '';
        $lastClean = preg_replace('/[^a-z0-9]/', '', mb_strtolower(trim($lastName))) ?? '';
        if ($firstClean === '' && $lastClean === '') {
            $username = 'airbnb'.bin2hex(random_bytes(2));
        } elseif ($firstClean === '') {
            $username = $lastClean;
        } elseif ($lastClean === '') {
            $username = $firstClean;
        } else {
            $username = $firstClean.'.'.$lastClean;
        }

        return $username.'@airbnb.colife';
    }

    /**
     * @param  array<string, mixed>  $clientData
     * @param  array<string, mixed>  $contractData
     * @return array<string, mixed>
     */
    private function enrichClientData(array $clientData, array $contractData, string $projectName): array
    {
        $passportField = ProjectMapping::getTenantField('passport_number', $projectName);
        $idScanField = ProjectMapping::getTenantField('id_scan', $projectName);
        if ($passportField === null && $idScanField === null) {
            return $clientData;
        }

        if ($passportField !== null) {
            $passport = ProjectMapping::itemValue($contractData, $passportField);
            if (is_array($passport)) {
                $passport = $passport[0] ?? '';
            }
            $passport = trim((string) $passport);
            if ($passport !== '') {
                $clientData['passport'] = $passport;
            }
        }

        if ($idScanField !== null) {
            $scanData = ProjectMapping::itemValue($contractData, $idScanField);
            $scanFields = ['id_scan', 'passport_scan'];
            foreach (AlmaApi::extractBitrixFileUrls($scanData) as $index => $fileUrl) {
                $almaField = $scanFields[$index] ?? null;
                if ($almaField === null) {
                    break;
                }
                $scanId = $this->almaApi->uploadExternalImage(
                    $fileUrl,
                    $index === 0 ? 'ID scan' : 'Passport scan'
                );
                if ($scanId !== null) {
                    $clientData[$almaField] = $scanId;
                }
            }
        }

        return $clientData;
    }

    /**
     * @param  array<string, mixed>  $contract
     */
    private function clearArchivedId(array $contract, string $projectName): void
    {
        $almaId = $contract['id'] ?? null;
        $externalId = $contract['external_id'] ?? null;
        if ($almaId === null || $externalId === null || $externalId === '') {
            return;
        }
        $newExternalId = $externalId.'_old_'.$almaId;
        $this->almaApi->updateTenantContract($almaId, ['external_id' => $newExternalId]);
        BridgeSupport::log()->info(BridgeSupport::trans('log.contract_external_id_released', [], $projectName), [
            'alma_id' => $almaId,
            'from' => $externalId,
            'to' => $newExternalId,
        ]);
    }
}
