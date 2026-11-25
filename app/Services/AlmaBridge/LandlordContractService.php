<?php

namespace App\Services\AlmaBridge;

use App\Services\AlmaApi;
use Illuminate\Support\Facades\Cache;
use InvalidArgumentException;
use RuntimeException;
use Throwable;

class LandlordContractService
{
    public function __construct(
        private readonly AlmaApi $almaApi,
    ) {}

    /**
     * Create landlord contract in Alma from Bitrix id.
     *
     * @return array<string, mixed>
     */
    public function create(int|string $bitrixId, string $projectName): array
    {
        return $this->upsert($bitrixId, $projectName, ['force_create' => true]);
    }

    /**
     * Update landlord contract in Alma from Bitrix id.
     *
     * @return array<string, mixed>
     */
    public function update(int|string $bitrixId, string $projectName): array
    {
        return $this->upsert($bitrixId, $projectName, ['force_update' => true]);
    }

    /**
     * Upsert landlord (owner) contract SPA into Alma.
     *
     * @param  array{skip_if_integration_update?: bool, force_create?: bool, force_update?: bool}  $options
     * @return array<string, mixed>
     */
    public function upsert(int|string $bitrixId, string $projectName, array $options = []): array
    {
        if (! BridgeSupport::enabled()) {
            return ['skipped' => true, 'reason' => 'bridge_disabled'];
        }

        $llTypeId = ProjectMapping::landlordTypeId($projectName);
        if ($llTypeId === null) {
            return ['skipped' => true, 'reason' => 'll_not_configured'];
        }

        $bitrix = BitrixWebhookClient::forProject($projectName);

        try {
            $res = $bitrix->call('crm.item.get', [
                'entityTypeId' => $llTypeId,
                'id' => $bitrixId,
            ]);
            $item = $res['result']['item'] ?? null;
            if (! is_array($item)) {
                throw new RuntimeException(BridgeSupport::trans('error.landlord_not_found_bitrix', [], $projectName));
            }

            if (! empty($options['skip_if_integration_update'])) {
                if (BridgeSupport::isWebhookEcho(
                    $bitrix,
                    $llTypeId,
                    $bitrixId,
                    $item,
                    $bitrix->restUserId()
                )) {
                    BridgeSupport::log()->info(BridgeSupport::trans('log.landlord_echo_skip', [], $projectName), [
                        'contract_id' => $bitrixId,
                    ]);

                    return ['skipped' => true, 'reason' => 'alma_comment_echo'];
                }
            }

            $apartmentField = ProjectMapping::landlordContractField('apartment_id', $projectName);
            $apartmentExternalId = (string) (ProjectMapping::itemValue($item, $apartmentField) ?? '');
            if ($apartmentExternalId === '') {
                throw new InvalidArgumentException(BridgeSupport::trans('error.apartment_not_linked_landlord', [], $projectName));
            }
            $unit = $this->almaApi->unitByExternalId($apartmentExternalId);
            if ($unit === null || empty($unit['id'])) {
                throw new RuntimeException(
                    BridgeSupport::trans('error.apartment_not_found', ['id' => $apartmentExternalId], $projectName)
                );
            }

            $contactId = $item['contactId'] ?? null;
            if (! $contactId) {
                throw new InvalidArgumentException(BridgeSupport::trans('error.landlord_contact_empty', [], $projectName));
            }
            $contactRes = $bitrix->call('crm.contact.get', ['id' => $contactId]);
            $contact = $contactRes['result'] ?? null;
            if (! is_array($contact)) {
                throw new RuntimeException(BridgeSupport::trans('error.landlord_contact_not_found', [], $projectName));
            }
            $emailField = ProjectMapping::getLandlordField('email', $projectName);
            $clientData = BridgeSupport::contactToClient($contact, $emailField, $projectName);
            $clientData = $this->enrichLandlordClientData($clientData, $item, $projectName);
            $clientExternalId = (string) $clientData['id'];
            $existingClient = Cache::lock(
                'alma-bridge:create-client:'.$clientExternalId,
                30
            )->block(15, function () use ($clientData, $clientExternalId) {
                $existingClient = $this->almaApi->clientByExternalId($clientExternalId);
                if ($existingClient !== null && isset($existingClient['id'])) {
                    $patch = array_filter([
                        'first_name' => $clientData['first_name'] ?? null,
                        'last_name' => $clientData['last_name'] ?? null,
                        'phone' => $clientData['phone'] ?? null,
                        'email' => ($clientData['email'] ?? '') !== '' ? mb_strtolower(trim((string) $clientData['email'])) : null,
                        'country' => $clientData['country'] ?? null,
                        'passport' => $clientData['passport'] ?? null,
                        'id_scan' => $clientData['id_scan'] ?? null,
                    ], static fn ($v) => $v !== null && $v !== '');
                    if ($patch !== []) {
                        $this->almaApi->updateClient((int) $existingClient['id'], $patch);
                    }

                    return $existingClient;
                }

                $payload = array_filter([
                    'external_id' => $clientData['id'],
                    'first_name' => $clientData['first_name'] ?? '',
                    'last_name' => $clientData['last_name'] ?? '',
                    'phone' => $clientData['phone'] ?? '',
                    'email' => ($clientData['email'] ?? '') !== '' ? mb_strtolower(trim((string) $clientData['email'])) : null,
                    'country' => $clientData['country'] ?? 4,
                    'birthday' => '1999-06-03T00:00:00Z',
                    'passport' => $clientData['passport'] ?? null,
                    'id_scan' => $clientData['id_scan'] ?? null,
                    'is_send_password_when_creating' => false,
                ], static fn ($v) => $v !== null && $v !== '');

                return $this->almaApi->createClient($payload);
            });

            $startField = ProjectMapping::landlordContractField('start_date', $projectName);
            $endField = ProjectMapping::landlordContractField('end_date', $projectName);
            $workModelField = ProjectMapping::landlordContractField('work_model', $projectName);
            $workRaw = ProjectMapping::itemValue($item, $workModelField);
            if (is_array($workRaw)) {
                $workRaw = $workRaw[0] ?? null;
            }
            $workModel = ProjectMapping::mapWorkModel($workRaw, $projectName);
            if ($workModel === null) {
                throw new InvalidArgumentException(BridgeSupport::trans('error.unknown_work_model', ['type' => json_encode($workRaw)], $projectName));
            }

            $startDate = BridgeSupport::formatDateForAlma(ProjectMapping::itemValue($item, $startField));
            $endDate = BridgeSupport::formatDateForAlma(ProjectMapping::itemValue($item, $endField));
            if ($startDate === '' || $endDate === '') {
                throw new InvalidArgumentException(BridgeSupport::trans('error.dates_required_landlord', [], $projectName));
            }

            $payload = [
                'external_id' => (string) ($item['id'] ?? $bitrixId),
                'name' => (string) ($item['title'] ?? ''),
                'client_id' => $existingClient['id'],
                'unit_id' => $unit['id'],
                'start_date' => $startDate,
                'end_date' => $endDate,
                'sales_contract_date' => $startDate,
                'work_model' => $workModel,
            ];

            $scanMap = [
                'contract_scan' => 'contract_with_client_scan',
                'title_deed_scan' => 'property_title_deed_scan',
                'pml_scan' => 'property_management_letter_scan',
                'dtcm_scan' => 'dtcm_permit_scan',
            ];
            foreach ($scanMap as $mapKey => $almaKey) {
                $field = ProjectMapping::landlordContractField($mapKey, $projectName);
                if ($field === null) {
                    continue;
                }
                $scanId = $this->almaApi->uploadExternalImage(
                    ProjectMapping::itemValue($item, $field),
                    'Landlord contract document'
                );
                if ($scanId !== null) {
                    $payload[$almaKey] = $scanId;
                }
            }

            $pmlStartField = ProjectMapping::landlordContractField('pml_start_date', $projectName);
            $pmlEndField = ProjectMapping::landlordContractField('pml_end_date', $projectName);
            if ($pmlStartField) {
                $pmlStart = BridgeSupport::formatDateForAlma(ProjectMapping::itemValue($item, $pmlStartField));
                if ($pmlStart !== '') {
                    $payload['pml_start_date'] = $pmlStart;
                }
            }
            if ($pmlEndField) {
                $pmlEnd = BridgeSupport::formatDateForAlma(ProjectMapping::itemValue($item, $pmlEndField));
                if ($pmlEnd !== '') {
                    $payload['pml_end_date'] = $pmlEnd;
                }
            }

            $existing = $this->almaApi->landlordByExternalId($payload['external_id']);

            if (! empty($options['force_create'])) {
                if ($existing !== null) {
                    throw new RuntimeException(BridgeSupport::trans('error.landlord_exists_use_update', [], $projectName));
                }
                $created = $this->almaApi->createLandlordContract($payload);
                BridgeSupport::log()->info(BridgeSupport::trans('log.landlord_sync_ok', [], $projectName), [
                    'contract_id' => $bitrixId,
                    'method' => 'POST',
                ]);

                return $this->finishCreateComment(
                    $bitrix,
                    $llTypeId,
                    $bitrixId,
                    ['method' => 'POST', 'response' => $created],
                    $existingClient['id'] ?? null,
                    $projectName
                );
            }

            if (! empty($options['force_update']) || $existing !== null) {
                if ($existing === null) {
                    throw new RuntimeException(BridgeSupport::trans('error.landlord_not_found_use_create', [], $projectName));
                }
                unset($payload['client_id']);
                $updated = $this->almaApi->updateLandlordContract($existing['id'], $payload);
                BridgeSupport::log()->info(BridgeSupport::trans('log.landlord_sync_ok', [], $projectName), [
                    'contract_id' => $bitrixId,
                    'method' => 'PATCH',
                ]);

                return ['method' => 'PATCH', 'response' => $updated];
            }

            $created = $this->almaApi->createLandlordContract($payload);
            BridgeSupport::log()->info(BridgeSupport::trans('log.landlord_sync_ok', [], $projectName), [
                'contract_id' => $bitrixId,
                'method' => 'POST',
            ]);

            return $this->finishCreateComment(
                $bitrix,
                $llTypeId,
                $bitrixId,
                ['method' => 'POST', 'response' => $created],
                $existingClient['id'] ?? null,
                $projectName
            );
        } catch (Throwable $e) {
            try {
                $almaUnitId = null;
                $periodStart = null;
                $periodEnd = null;
                $apartmentExternalId = '';
                if (isset($item) && is_array($item)) {
                    $apartmentField = ProjectMapping::landlordContractField('apartment_id', $projectName);
                    $apartmentExternalId = (string) (ProjectMapping::itemValue($item, $apartmentField) ?? '');
                    if ($apartmentExternalId !== '') {
                        $almaUnitId = $this->almaApi->unitByExternalId($apartmentExternalId)['id'] ?? null;
                    }
                    $periodStart = ProjectMapping::itemValue(
                        $item,
                        ProjectMapping::landlordContractField('start_date', $projectName)
                    );
                    $periodEnd = ProjectMapping::itemValue(
                        $item,
                        ProjectMapping::landlordContractField('end_date', $projectName)
                    );
                }
                if ($apartmentExternalId === '') {
                    $apartmentExternalId = (string) (BridgeSupport::extractBitrixIdFromMessage($e->getMessage()) ?? '');
                }
                BridgeSupport::addCrmTimelineComment(
                    $bitrix,
                    $llTypeId,
                    $bitrixId,
                    BridgeSupport::formatSyncErrorComment(
                        $e->getMessage(),
                        $almaUnitId,
                        $periodStart,
                        $periodEnd,
                        [
                            'project' => $projectName,
                            'bitrix_apartment_id' => $apartmentExternalId !== '' ? $apartmentExternalId : null,
                        ]
                    )
                );
            } catch (Throwable) {
            }
            BridgeSupport::log()->error(BridgeSupport::trans('log.landlord_sync_failed', [], $projectName), [
                'entity_id' => $bitrixId,
                'project' => $projectName,
                'error' => $e->getMessage(),
            ]);
            throw $e;
        }
    }

    /**
     * Timeline "created" comment only on POST — never on PATCH.
     *
     * @param  array{method: string, response?: array<string, mixed>}  $result
     * @return array{method: string, response?: array<string, mixed>}
     */
    private function finishCreateComment(
        BitrixWebhookClient $bitrix,
        int $entityTypeId,
        int|string $bitrixId,
        array $result,
        int|string|null $almaClientId = null,
        ?string $projectName = null,
    ): array {
        if (($result['method'] ?? '') !== 'POST') {
            return $result;
        }

        $clientId = $almaClientId
            ?? ($result['response']['client_id'] ?? null)
            ?? ($result['response']['client']['id'] ?? null);
        if ($clientId === null || $clientId === '') {
            return $result;
        }

        try {
            BridgeSupport::addCrmTimelineComment(
                $bitrix,
                $entityTypeId,
                $bitrixId,
                BridgeSupport::formatContractCreatedComment($clientId, $projectName)
            );
        } catch (Throwable $commentError) {
            BridgeSupport::log()->warning(BridgeSupport::trans('log.landlord_comment_failed', [], $projectName), [
                'contract_id' => $bitrixId,
                'error' => $commentError->getMessage(),
            ]);
        }

        return $result;
    }

    /**
     * @param  array<string, mixed>  $clientData
     * @param  array<string, mixed>  $contractData
     * @return array<string, mixed>
     */
    private function enrichLandlordClientData(array $clientData, array $contractData, string $projectName): array
    {
        $passportField = ProjectMapping::getLandlordField('passport_number', $projectName);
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

        $idScanField = ProjectMapping::getLandlordField('id_scan', $projectName);
        if ($idScanField !== null) {
            $scanId = $this->almaApi->uploadExternalImage(
                ProjectMapping::itemValue($contractData, $idScanField),
                'ID scan'
            );
            if ($scanId !== null) {
                $clientData['id_scan'] = $scanId;
            }
        }

        return $clientData;
    }
}
