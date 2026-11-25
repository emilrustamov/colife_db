<?php

namespace App\Services\AlmaBridge;

use App\Services\AlmaApi;
use RuntimeException;

class TerminationService
{
    private const PROP_ENTITY_ID = 'PROPERTY_1626';

    private const PROP_STATUS = 'PROPERTY_1628';

    private const PROP_ACTIVE = 'PROPERTY_1800';

    public function __construct(
        private readonly AlmaApi $almaApi,
    ) {}

    /**
     * Sync termination synthetic contract from apartment date_of_refused field.
     *
     * @param  array<string, mixed>  $apartmentData
     */
    public function applyForApartment(string $projectName, string $apartmentBitrixId, array $apartmentData): void
    {
        $dateField = ProjectMapping::getApartmentField('date_of_refused', $projectName);
        if ($dateField === null) {
            return;
        }

        $externalId = 'termination_'.$apartmentBitrixId;
        $raw = ProjectMapping::itemValue($apartmentData, $dateField);
        if ($raw === null || trim((string) $raw) === '') {
            $existing = $this->almaApi->tenantByExternalId($externalId);
            if ($existing !== null) {
                $this->almaApi->archiveTenant($externalId, true);
                BridgeSupport::log()->info(BridgeSupport::trans('log.termination_archived_no_date', [], $projectName), [
                    'apartment_id' => $apartmentBitrixId,
                ]);
            }

            return;
        }

        $startDate = $this->normalizeDate((string) $raw);
        if ($startDate === null) {
            return;
        }
        $endDate = (new \DateTime($startDate))->modify('+5 days')->format('Y-m-d');
        $clientId = ProjectMapping::terminationClientId($projectName);
        if ($clientId === null) {
            BridgeSupport::log()->warning(BridgeSupport::trans('log.termination_skipped_no_client', [], $projectName), [
                'apartment_id' => $apartmentBitrixId,
            ]);

            return;
        }

        $unit = $this->almaApi->unitByExternalId($apartmentBitrixId);
        if ($unit === null || empty($unit['id'])) {
            BridgeSupport::log()->warning(BridgeSupport::trans('log.termination_skipped_apartment_not_in_alma', [], $projectName), [
                'apartment_id' => $apartmentBitrixId,
            ]);

            return;
        }

        $typeId = ProjectMapping::terminationTypeId($projectName);
        $typeName = $typeId ? ProjectMapping::mapContractType($typeId, $projectName) : 'Termination';
        $payload = [
            'external_id' => $externalId,
            'unit_id' => $unit['id'],
            'client_id' => $clientId,
            'name' => 'Termination '.$apartmentBitrixId,
            'start_date' => BridgeSupport::formatDateForAlma($startDate),
            'end_date' => BridgeSupport::formatDateForAlma($endDate),
            'price' => '0.00',
            'type_contract' => $typeName ?? 'Termination',
            'rent_type' => 'short_term',
        ];

        $existing = $this->almaApi->tenantByExternalId($externalId);
        if ($existing !== null) {
            if (BridgeSupport::isAlmaContractArchived($existing)) {
                $this->almaApi->updateTenantContract($existing['id'], [
                    'external_id' => $externalId.'_old_'.$existing['id'],
                ]);
                $this->almaApi->createTenantContract($payload);
                BridgeSupport::log()->info(BridgeSupport::trans('log.termination_recreated_from_apartment', [], $projectName), [
                    'apartment_id' => $apartmentBitrixId,
                ]);

                return;
            }
            unset($payload['client_id']);
            $this->almaApi->updateTenantContract($existing['id'], $payload);
            BridgeSupport::log()->info(BridgeSupport::trans('log.termination_updated_from_apartment', [], $projectName), [
                'apartment_id' => $apartmentBitrixId,
            ]);

            return;
        }

        $this->almaApi->createTenantContract($payload);
        BridgeSupport::log()->info(BridgeSupport::trans('log.termination_created_from_apartment', [], $projectName), [
            'apartment_id' => $apartmentBitrixId,
        ]);
    }

    /**
     * Apply termination list element (legacy: archive by apt id / sync via apartment date_of_refused).
     *
     * @return array<string, mixed>
     */
    public function apply(int|string $listElementId, string $projectName): array
    {
        if (! BridgeSupport::enabled()) {
            return ['skipped' => true, 'reason' => 'bridge_disabled'];
        }

        $element = $this->fetchListElement($projectName, $listElementId);
        $status = trim((string) ($this->firstProp($element, self::PROP_STATUS) ?? ''));
        $expected = ProjectMapping::terminationEvent($projectName);
        $inactive = in_array(
            (string) $this->firstProp($element, self::PROP_ACTIVE),
            ProjectMapping::inactiveStatuses($projectName),
            true
        );

        $apartmentId = $this->normalizeEntityId($this->firstProp($element, self::PROP_ENTITY_ID));
        if ($apartmentId === null) {
            if ($inactive) {
                BridgeSupport::log()->warning(BridgeSupport::trans('log.termination_skipped_apartment_not_in_alma', [], $projectName), [
                    'list_id' => $listElementId,
                ]);

                return ['skipped' => true, 'reason' => 'inactive_no_apartment'];
            }
            throw new RuntimeException(BridgeSupport::trans('error.termination_apartment_empty', [], $projectName));
        }

        $externalId = 'termination_'.$apartmentId;

        if ($inactive) {
            $existing = $this->almaApi->tenantByExternalId($externalId);
            if ($existing !== null) {
                $this->almaApi->archiveTenant($externalId, true);
                BridgeSupport::log()->info(BridgeSupport::trans('log.termination_archived', [], $projectName), [
                    'external_id' => $externalId,
                ]);

                return ['method' => 'ARCHIVE', 'external_id' => $externalId];
            }

            return ['skipped' => true, 'reason' => 'inactive_no_contract'];
        }

        if ($status !== $expected) {
            return ['skipped' => true, 'reason' => 'not_termination_event'];
        }

        $apartmentTypeId = ProjectMapping::apartmentTypeIds($projectName)[0] ?? null;
        if ($apartmentTypeId === null) {
            throw new RuntimeException(BridgeSupport::trans('error.apartment_type_not_configured', [
                'project' => $projectName,
            ], $projectName));
        }

        $bitrix = BitrixWebhookClient::forProject($projectName);
        $res = $bitrix->call('crm.item.get', [
            'entityTypeId' => $apartmentTypeId,
            'id' => $apartmentId,
        ]);
        $apartmentData = $res['result']['item'] ?? null;
        if (! is_array($apartmentData)) {
            throw new RuntimeException(BridgeSupport::trans('error.apartment_not_found_bitrix', [], $projectName));
        }

        $this->applyForApartment($projectName, (string) $apartmentId, $apartmentData);

        return ['method' => 'APARTMENT', 'apartment_id' => $apartmentId, 'external_id' => $externalId];
    }

    /**
     * @return array<string, mixed>
     */
    private function fetchListElement(string $projectName, int|string $listElementId): array
    {
        $iblockId = (int) (ProjectMapping::fields($projectName)['blocking_list_iblock_id'] ?? 0);
        if ($iblockId <= 0) {
            throw new RuntimeException(BridgeSupport::trans('error.list_not_configured', [], $projectName));
        }
        $bitrix = BitrixWebhookClient::forProject($projectName);
        $elRes = $bitrix->call('lists.element.get', [
            'IBLOCK_TYPE_ID' => 'lists',
            'IBLOCK_ID' => $iblockId,
            'ELEMENT_ID' => $listElementId,
        ]);
        $raw = $elRes['result'] ?? [];
        $element = isset($raw['ID']) ? $raw : (is_array($raw) && isset($raw[0]) ? $raw[0] : null);
        if (! is_array($element) || $element === []) {
            throw new RuntimeException(BridgeSupport::trans('error.list_element_not_found', [], $projectName));
        }

        return $element;
    }

    /**
     * @param  array<string, mixed>  $element
     */
    private function firstProp(array $element, string $key): ?string
    {
        $prop = $element[$key] ?? null;
        if (! is_array($prop) || $prop === []) {
            return null;
        }
        $v = reset($prop);

        return $v === false ? null : (string) $v;
    }

    private function normalizeEntityId(?string $raw): ?string
    {
        if ($raw === null) {
            return null;
        }
        $raw = trim($raw);
        if ($raw === '') {
            return null;
        }
        if (preg_match('/(\d+)\s*$/', $raw, $m) === 1) {
            return $m[1];
        }

        return ctype_digit($raw) ? $raw : null;
    }

    private function normalizeDate(?string $value): ?string
    {
        if ($value === null || trim($value) === '') {
            return null;
        }
        $formatted = BridgeSupport::formatDateForAlma($value);

        return $formatted !== '' ? substr($formatted, 0, 10) : null;
    }
}
