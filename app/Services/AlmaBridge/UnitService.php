<?php

namespace App\Services\AlmaBridge;

use App\Services\AlmaApi;
use InvalidArgumentException;
use RuntimeException;
use Throwable;

class UnitService
{
    public function __construct(
        private readonly AlmaApi $almaApi,
    ) {}

    /**
     * Upsert one Bitrix unit/room into Alma (HongKong webhook / manual).
     *
     * @param  array{from_webhook?: bool}  $options
     * @return array<string, mixed>
     */
    public function upsert(int|string $bitrixId, string $projectName, array $options = []): array
    {
        if (! BridgeSupport::enabled()) {
            BridgeSupport::log()->info(BridgeSupport::trans('log.bridge_disabled_unit', [], $projectName), [
                'unit_id' => $bitrixId,
                'project' => $projectName,
            ]);

            return ['skipped' => true, 'reason' => 'bridge_disabled'];
        }

        if ($projectName === 'Dubai' && ! empty($options['from_webhook'])) {
            BridgeSupport::log()->info(BridgeSupport::trans('log.dubai_unit_ignored', [], $projectName), [
                'unit_id' => $bitrixId,
            ]);

            return ['skipped' => true, 'reason' => 'dubai_unit_webhook_ignored'];
        }

        $bitrix = BitrixWebhookClient::forProject($projectName);

        return $this->upsertRoomById((string) $bitrixId, $projectName, $bitrix);
    }

    /**
     * Cascade rooms for a sharing apartment.
     * HongKong: unit ids from apartment.additional_external_id (ufCrm11Units) — legacy parity.
     * Dubai: list units by unit→apartment link field.
     */
    public function upsertRoomsForApartment(string $apartmentBitrixId, string $projectName, BitrixWebhookClient $bitrix): void
    {
        $unitIds = $this->listRoomBitrixIds($apartmentBitrixId, $projectName, $bitrix);
        foreach ($unitIds as $unitId) {
            try {
                $this->upsertRoomById($unitId, $projectName, $bitrix, $apartmentBitrixId);
            } catch (Throwable $e) {
                BridgeSupport::log()->warning(BridgeSupport::trans('log.room_cascade_failed', [], $projectName), [
                    'unit_id' => $unitId,
                    'error' => $e->getMessage(),
                ]);
            }
        }
    }

    /**
     * @return list<string>
     */
    private function listRoomBitrixIds(
        string $apartmentBitrixId,
        string $projectName,
        BitrixWebhookClient $bitrix
    ): array {
        $unitTypeId = ProjectMapping::unitTypeId($projectName);

        // Legacy AppartApi::syncRooms: HK reads unit ids from apartment UF list.
        if ($projectName === 'HongKong') {
            $aptTypeId = ProjectMapping::apartmentTypeIds($projectName)[0] ?? null;
            $unitsField = ProjectMapping::getApartmentField('additional_external_id', $projectName);
            if ($aptTypeId === null || $unitsField === null) {
                return [];
            }
            $apartment = $bitrix->call('crm.item.get', [
                'entityTypeId' => $aptTypeId,
                'id' => $apartmentBitrixId,
            ])['result']['item'] ?? null;
            if (! is_array($apartment)) {
                return [];
            }
            $raw = ProjectMapping::itemValue($apartment, $unitsField) ?? [];
            if (! is_array($raw)) {
                $raw = ($raw === null || $raw === '') ? [] : [$raw];
            }
            $ids = [];
            foreach ($raw as $unitId) {
                $unitId = trim((string) $unitId);
                if ($unitId !== '') {
                    $ids[] = $unitId;
                }
            }

            return array_values(array_unique($ids));
        }

        $aptLinkField = ProjectMapping::unitApartmentField($projectName);
        $ids = [];
        $start = 0;
        do {
            $list = $bitrix->call('crm.item.list', [
                'entityTypeId' => $unitTypeId,
                'filter' => [$aptLinkField => $apartmentBitrixId],
                'select' => ['id'],
                'start' => $start,
            ]);
            $items = $list['result']['items'] ?? $list['result'] ?? [];
            if (! is_array($items)) {
                break;
            }
            foreach ($items as $item) {
                if (is_array($item) && ! empty($item['id'])) {
                    $ids[] = (string) $item['id'];
                }
            }
            $start = isset($list['next']) ? (int) $list['next'] : -1;
        } while ($start >= 0);

        return array_values(array_unique($ids));
    }

    /**
     * @return array<string, mixed>
     */
    private function upsertRoomById(
        string $bitrixId,
        string $projectName,
        BitrixWebhookClient $bitrix,
        ?string $knownApartmentId = null
    ): array {
        $unitTypeId = ProjectMapping::unitTypeId($projectName);
        $res = $bitrix->call('crm.item.get', [
            'entityTypeId' => $unitTypeId,
            'id' => $bitrixId,
        ]);
        $unit = $res['result']['item'] ?? null;
        if (! is_array($unit)) {
            throw new RuntimeException(BridgeSupport::trans('error.unit_not_found_bitrix', [], $projectName));
        }

        $aptLinkField = ProjectMapping::unitApartmentField($projectName);
        if ($knownApartmentId !== null && $knownApartmentId !== '') {
            $apartmentBitrixId = $knownApartmentId;
        } else {
            $rawApt = ProjectMapping::itemValue($unit, $aptLinkField);
            if (is_array($rawApt)) {
                $rawApt = $rawApt[0] ?? null;
            }
            $apartmentBitrixId = (string) ($rawApt ?? '');
        }
        if ($apartmentBitrixId === '') {
            throw new RuntimeException(BridgeSupport::trans('error.unit_not_linked_apartment', [], $projectName));
        }

        $aptTypeIds = ProjectMapping::apartmentTypeIds($projectName);
        $aptTypeId = $aptTypeIds[0] ?? null;
        if ($aptTypeId === null) {
            throw new RuntimeException(BridgeSupport::trans('error.apartment_type_not_configured', ['project' => $projectName], $projectName));
        }
        $aptRes = $bitrix->call('crm.item.get', [
            'entityTypeId' => $aptTypeId,
            'id' => $apartmentBitrixId,
        ]);
        $apartment = $aptRes['result']['item'] ?? null;
        if (! is_array($apartment)) {
            throw new RuntimeException(BridgeSupport::trans('error.apartment_fetch_failed_room', [], $projectName));
        }
        $rentType = ProjectMapping::resolveRentType($apartment, $projectName);
        if ($rentType !== 'rooms') {
            throw new InvalidArgumentException(
                BridgeSupport::trans('error.rent_type_not_rooms', [], $projectName).': '.$rentType
            );
        }

        $existingRoom = $this->almaApi->roomByExternalId($bitrixId);
        if ($existingRoom !== null && ! empty($existingRoom['id'])) {
            $parent = $existingRoom['parent_unit'] ?? null;
            $parentUnitId = is_array($parent) ? ($parent['id'] ?? null) : $parent;
        } else {
            $parentUnitId = null;
        }

        if ($parentUnitId === null) {
            $parent = $this->almaApi->unitByExternalId($apartmentBitrixId);
            if ($parent === null || empty($parent['id'])) {
                throw new RuntimeException(
                    BridgeSupport::trans('error.apartment_not_found', ['id' => $apartmentBitrixId], $projectName)
                );
            }
            $parentUnitId = $parent['id'];
        }

        $numberField = ProjectMapping::getUnitField('number', $projectName);
        $numberRaw = ProjectMapping::itemValue($unit, $numberField);
        if (is_array($numberRaw)) {
            $numberRaw = $numberRaw[0] ?? null;
        }
        $numberMap = ProjectMapping::unitNumbers($projectName);
        $number = ($numberRaw !== null && $numberRaw !== '')
            ? ($numberMap[(string) $numberRaw] ?? (string) $numberRaw)
            : '0';
        if ($number === '') {
            $number = '0';
        }

        $goal = ProjectMapping::itemValue($unit, ProjectMapping::getUnitField('goal_rent_cost', $projectName));
        if ($goal === null || $goal === '') {
            $goal = ProjectMapping::itemValue($unit, ProjectMapping::getUnitField('goal_rent_cost_alt', $projectName));
        }
        $goalRentCost = ($goal === null || $goal === '') ? 0.0 : (float) $goal;
        $internalAreaRaw = ProjectMapping::itemValue(
            $unit,
            ProjectMapping::getUnitField('internal_area', $projectName)
        );
        $internalArea = ($internalAreaRaw === null || $internalAreaRaw === '') ? 0.0 : (float) $internalAreaRaw;

        $name = trim((string) ($unit['title'] ?? ('Room '.$bitrixId)));
        $payload = [
            'parent_unit' => $parentUnitId,
            'property_type' => 'room',
            'number' => $number,
            'name' => $name,
            'header' => $name,
            'photos' => [],
            'internal_area' => $internalArea,
            'goal_rent_cost' => $goalRentCost,
        ];

        $result = $this->almaApi->upsertRoom($bitrixId, $payload);

        BridgeSupport::log()->info(BridgeSupport::trans('log.unit_sync_ok', [], $projectName), [
            'unit_id' => $bitrixId,
            'method' => $result['method'],
            'alma_id' => $result['response']['id'] ?? null,
        ]);

        return $result;
    }
}
