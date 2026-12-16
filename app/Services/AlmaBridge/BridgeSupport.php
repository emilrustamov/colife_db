<?php

namespace App\Services\AlmaBridge;

use Carbon\Carbon;
use DateTime;
use Illuminate\Support\Facades\Log;

class BridgeSupport
{
    /**
     * Whether Alma Bridge may call Alma / Bitrix write APIs.
     */
    public static function enabled(): bool
    {
        return (bool) config('alma_bridge.enabled', false);
    }

    /**
     * @return \Psr\Log\LoggerInterface
     */
    public static function log()
    {
        return Log::channel('alma_bridge');
    }

    public static function localeForProject(?string $projectName = null): string
    {
        if ($projectName !== null && $projectName !== '') {
            $locale = config('alma_bridge.projects.'.$projectName.'.locale');
            if (is_string($locale) && $locale !== '') {
                return $locale;
            }
        }

        return (string) config('alma_bridge.locale', 'ru');
    }

    /**
     * @param  array<string, mixed>  $replace
     */
    public static function trans(string $key, array $replace = [], ?string $projectName = null): string
    {
        return trans('alma_bridge.'.$key, $replace, self::localeForProject($projectName));
    }

    /**
     * Format Bitrix date value for Alma ISO UTC.
     */
    public static function formatDateForAlma(mixed $value): string
    {
        if ($value === null || $value === '') {
            return '';
        }
        if (is_array($value)) {
            $value = $value[0] ?? '';
        }
        $raw = trim((string) $value);
        if ($raw === '') {
            return '';
        }
        if (preg_match('/^(\d{4}-\d{2}-\d{2})/', $raw, $m) === 1) {
            return $m[1].'T00:00:00Z';
        }
        try {
            return Carbon::parse($raw)->format('Y-m-d').'T00:00:00Z';
        } catch (\Throwable) {
            return '';
        }
    }

    /**
     * Extract email from Bitrix contact (UF field or EMAIL multi-field).
     *
     * @param  array<string, mixed>  $contact
     */
    public static function contactEmail(array $contact, ?string $emailField): string
    {
        $email = '';
        if ($emailField) {
            $raw = ProjectMapping::itemValue($contact, $emailField);
            if (is_array($raw)) {
                $email = (string) ($raw[0]['VALUE'] ?? $raw['VALUE'] ?? '');
            } else {
                $email = (string) $raw;
            }
        }
        if ($email === '') {
            $emails = $contact['EMAIL'] ?? [];
            if (is_array($emails) && isset($emails[0]['VALUE'])) {
                $email = (string) $emails[0]['VALUE'];
            }
        }

        return mb_strtolower(trim($email));
    }

    /**
     * Ordered unique contact ids from SPA item (contactIds, else contactId).
     *
     * @param  array<string, mixed>  $item
     * @return list<int>
     */
    public static function linkedContactIds(array $item): array
    {
        $raw = $item['contactIds'] ?? null;
        if (! is_array($raw) || $raw === []) {
            $single = $item['contactId'] ?? $item['CONTACT_ID'] ?? null;
            $raw = ($single !== null && $single !== '' && (int) $single > 0) ? [$single] : [];
        }

        $ids = [];
        foreach ($raw as $id) {
            $intId = (int) $id;
            if ($intId <= 0 || in_array($intId, $ids, true)) {
                continue;
            }
            $ids[] = $intId;
        }

        return $ids;
    }

    /**
     * Load linked Bitrix contact: first with email; single contact without email is allowed.
     *
     * @param  array<string, mixed>  $item
     * @return array<string, mixed>
     */
    public static function resolveLinkedContact(
        BitrixWebhookClient $bitrix,
        array $item,
        ?string $emailField,
        string $projectName,
    ): array {
        $ids = self::linkedContactIds($item);
        if ($ids === []) {
            throw new \InvalidArgumentException(self::trans('error.landlord_contact_empty', [], $projectName));
        }

        $first = null;
        foreach ($ids as $contactId) {
            $contactRes = $bitrix->call('crm.contact.get', ['id' => $contactId]);
            $contact = $contactRes['result'] ?? null;
            if (! is_array($contact)) {
                throw new \RuntimeException(self::trans('error.landlord_contact_not_found', [], $projectName));
            }
            $first ??= $contact;
            if (self::contactEmail($contact, $emailField) !== '') {
                return $contact;
            }
        }

        if (count($ids) === 1 && is_array($first)) {
            return $first;
        }

        throw new \InvalidArgumentException(self::trans('error.landlord_contact_email_missing', [], $projectName));
    }

    /**
     * Map Bitrix contact to Alma client payload.
     *
     * @param  array<string, mixed>  $contact
     * @return array<string, mixed>
     */
    public static function contactToClient(array $contact, ?string $emailField, string $projectName): array
    {
        $phone = '';
        $phones = $contact['PHONE'] ?? [];
        if (is_array($phones) && isset($phones[0]['VALUE'])) {
            $phone = (string) $phones[0]['VALUE'];
        }

        $nationalityField = ProjectMapping::getTenantField('nationality', $projectName)
            ?: ProjectMapping::getLandlordField('nationality', $projectName);
        $nationality = $nationalityField
            ? ProjectMapping::mapNationality(ProjectMapping::itemValue($contact, $nationalityField), $projectName)
            : null;

        return [
            'id' => (string) ($contact['ID'] ?? $contact['id'] ?? ''),
            'first_name' => (string) ($contact['NAME'] ?? ''),
            'last_name' => (string) ($contact['LAST_NAME'] ?? ''),
            'email' => self::contactEmail($contact, $emailField),
            'phone' => $phone,
            'country' => $nationality ?? 4,
        ];
    }

    /**
     * Detect ONUPDATE echo after our timeline comment (create or error).
     * Comments contain "Alma sync"; author must be the Bitrix REST integration user.
     * Prevents: create/error comment → item update webhook → sync → comment → loop.
     *
     * @param  array<string, mixed>  $entityData
     */
    public static function isWebhookEcho(
        BitrixWebhookClient $bitrix,
        int $entityTypeId,
        int|string $entityId,
        array $entityData,
        ?int $integrationUserId
    ): bool {
        if ($integrationUserId === null) {
            return false;
        }

        $list = $bitrix->call('crm.timeline.comment.list', [
            'filter' => [
                'ENTITY_ID' => (int) $entityId,
                'ENTITY_TYPE' => 'dynamic_'.$entityTypeId,
            ],
            'order' => ['ID' => 'DESC'],
        ]);
        $items = $list['result'] ?? [];
        if (! is_array($items) || $items === []) {
            return false;
        }

        $latest = $items[0];
        $text = (string) ($latest['COMMENT'] ?? '');
        $authorId = (int) ($latest['AUTHOR_ID'] ?? 0);
        if ($authorId !== $integrationUserId || ! str_contains($text, 'Alma sync')) {
            return false;
        }

        $commentTs = strtotime((string) ($latest['CREATED'] ?? ''));
        $updatedTs = strtotime((string) ($entityData['updatedTime'] ?? $entityData['UPDATED_TIME'] ?? ''));
        if ($commentTs === false) {
            return false;
        }
        if ($updatedTs === false) {
            return true;
        }

        return $updatedTs <= $commentTs;
    }

    public static function addCrmTimelineComment(
        BitrixWebhookClient $bitrix,
        int $entityTypeId,
        int|string $entityId,
        string $comment
    ): void {
        $bitrix->call('crm.timeline.comment.add', [
            'fields' => [
                'ENTITY_ID' => (int) $entityId,
                'ENTITY_TYPE' => 'dynamic_'.$entityTypeId,
                'COMMENT' => $comment,
            ],
        ]);
    }

    public static function formatErrorComment(string $rawMessage): string
    {
        return self::formatSyncErrorComment($rawMessage);
    }

    /**
     * @param  array{project?: string, bitrix_apartment_id?: int|string|null, bitrix_unit_id?: int|string|null}  $context
     */
    public static function formatSyncErrorComment(
        string $rawMessage,
        int|string|null $almaUnitId = null,
        mixed $startDate = null,
        mixed $endDate = null,
        array $context = [],
    ): string {
        $detail = trim($rawMessage);
        $detail = preg_replace('/^API request failed \(\d+\):\s*/', '', $detail) ?? $detail;
        $detail = preg_replace('/^Alma API request failed \(\d+\):\s*/', '', $detail) ?? $detail;
        $detail = preg_replace('/^Bitrix24 API error \(HTTP \d+\):\s*/', '', $detail) ?? $detail;
        $detail = preg_replace('/^API error:\s*/', '', $detail) ?? $detail;
        $detail = preg_replace('/^Validation error:\s*/', '', $detail) ?? $detail;

        $decoded = json_decode($detail, true);
        if (json_last_error() === JSON_ERROR_NONE) {
            if (is_array($decoded) && isset($decoded['error_description']) && (string) $decoded['error_description'] !== '') {
                $detail = (string) $decoded['error_description'];
            } elseif (is_array($decoded)) {
                $detail = self::flattenErrorPayload($decoded);
            }
        }

        $detail = trim((string) $detail);
        if ($detail === '') {
            $detail = trim($rawMessage);
        }

        $projectName = (string) ($context['project'] ?? '');
        $bitrixApartmentId = $context['bitrix_apartment_id'] ?? self::extractBitrixIdFromMessage($detail);
        $bitrixUnitId = $context['bitrix_unit_id'] ?? null;

        $project = $projectName !== '' ? $projectName : null;
        $prefix = self::trans('sync_error_prefix', [], $project);

        if (stripos($detail, 'intersection') !== false) {
            $comment = '[color=#ff0000]'.$prefix.'[/color]'."\n[b]"
                .self::trans('comment.date_intersection', [], $project).'[/b]';
            $link = self::formatUnitLink($almaUnitId, $project);
            if ($link !== '') {
                $comment .= "\n".$link;
            }
            if ($project !== null && $bitrixApartmentId !== null && $bitrixApartmentId !== '') {
                $bx = self::formatBitrixEntityLink($project, 'apartment', $bitrixApartmentId);
                if ($bx !== '') {
                    $comment .= "\n".$bx;
                }
            }

            return $comment;
        }

        $missingObject = self::isMissingObjectMessage($detail);
        $detail = self::clarifyErrorDetail($detail, $startDate, $endDate, $project);
        $comment = '[color=#ff0000]'.$prefix.'[/color]'."\n[b]".$detail.'[/b]';

        $almaLink = self::formatUnitLink($almaUnitId, $project);
        if ($almaLink !== '') {
            $comment .= "\n".$almaLink;
        }

        if ($missingObject && $project !== null) {
            if ($bitrixApartmentId !== null && $bitrixApartmentId !== '') {
                $bx = self::formatBitrixEntityLink($project, 'apartment', $bitrixApartmentId);
                if ($bx !== '') {
                    $comment .= "\n".$bx;
                }
            } elseif ($bitrixUnitId !== null && $bitrixUnitId !== '') {
                $bx = self::formatBitrixEntityLink($project, 'unit', $bitrixUnitId);
                if ($bx !== '') {
                    $comment .= "\n".$bx;
                }
            }
        }

        return $comment;
    }

    public static function isMissingObjectMessage(string $detail): bool
    {
        return stripos($detail, 'Apartment not found') !== false
            || stripos($detail, 'Parent apartment not found') !== false
            || stripos($detail, 'rental object not found') !== false
            || stripos($detail, 'Sync the apartment or unit first') !== false
            || stripos($detail, 'Апартамент (Bitrix ID:') !== false
            || stripos($detail, 'Юнит/апартамент (Bitrix ID:') !== false
            || (stripos($detail, 'Апартамент') !== false && stripos($detail, 'не найден в Alma') !== false)
            || (stripos($detail, 'not found in Alma') !== false
                && (stripos($detail, 'Apartment') !== false || stripos($detail, 'apartment') !== false || stripos($detail, 'unit') !== false));
    }

    public static function extractBitrixIdFromMessage(string $message): ?string
    {
        if (preg_match('/Bitrix ID:\s*(\d+)/i', $message, $m) === 1) {
            return $m[1];
        }
        if (preg_match('/external_id[=: ]+(\d+)/i', $message, $m) === 1) {
            return $m[1];
        }

        return null;
    }

    public static function formatBitrixEntityLink(
        string $projectName,
        string $entity,
        int|string $entityId
    ): string {
        $entityId = trim((string) $entityId);
        if ($entityId === '' || $entityId === '0') {
            return '';
        }

        $project = config('alma_bridge.projects.'.$projectName, []);
        $domain = preg_replace('#^https?://#', '', trim((string) ($project['domain'] ?? '')));
        if ($domain === '') {
            return '';
        }

        $typeId = match ($entity) {
            'apartment' => ProjectMapping::apartmentTypeIds($projectName)[0] ?? null,
            'unit' => ProjectMapping::unitTypeId($projectName),
            'contract' => ProjectMapping::contractTypeId($projectName),
            'landlord' => ProjectMapping::landlordTypeId($projectName),
            default => null,
        };
        if ($typeId === null || (int) $typeId <= 0) {
            return '';
        }

        $page = trim((string) ($project['pages'][$entity] ?? ''));
        if ($page !== '') {
            $url = 'https://'.$domain.'/page/'.$page.'/type/'.$typeId.'/details/'.$entityId.'/';
        } else {
            $url = 'https://'.$domain.'/crm/type/'.$typeId.'/details/'.$entityId.'/';
        }

        $labelKey = match ($entity) {
            'apartment' => 'comment.open_apartment_bitrix',
            'unit' => 'comment.open_unit_bitrix',
            'landlord' => 'comment.open_landlord_bitrix',
            'contract' => 'comment.open_contract_bitrix',
            default => 'comment.open_bitrix',
        };

        return '[url='.$url.']'.self::trans($labelKey, [], $projectName).'[/url]';
    }

    public static function formatApartmentCreatedComment(int|string $almaUnitId, ?string $projectName = null): string
    {
        $lines = [
            '[color=#008000]'.self::trans('sync_ok_prefix', [], $projectName).'[/color]',
            '[b]'.self::trans('comment.apartment_created', [], $projectName).'[/b]',
        ];
        $link = self::formatUnitLink($almaUnitId, $projectName);
        if ($link !== '') {
            $lines[] = $link;
        }

        return implode("\n", $lines);
    }

    public static function formatContractCreatedComment(int|string $almaClientId, ?string $projectName = null): string
    {
        $base = rtrim((string) config('services.alma.web_url', 'https://colife.alma-app.com'), '/');
        $url = $base.'/clients/'.rawurlencode((string) $almaClientId);

        return '[color=#008000]'.self::trans('sync_ok_prefix', [], $projectName).'[/color]'
            ."\n[b]".self::trans('comment.contract_created', [], $projectName).'[/b]'
            ."\n[url=".$url.']'.self::trans('comment.open_client_alma', [], $projectName).'[/url]';
    }

    /**
     * Timeline note when tenant contract is archived due to Bitrix archive stage.
     */
    public static function formatContractArchiveStageComment(?string $projectName = null): string
    {
        return '[color=#008000]'.self::trans('sync_ok_prefix', [], $projectName).'[/color]'
            ."\n[b]".self::trans('comment.contract_archive_stage', [], $projectName).'[/b]';
    }

    public static function formatUnitLink(int|string|null $almaUnitId, ?string $projectName = null): string
    {
        if ($almaUnitId === null || $almaUnitId === '') {
            return '';
        }
        $base = rtrim((string) config('services.alma.web_url', 'https://colife.alma-app.com'), '/');
        $url = $base.'/units/'.rawurlencode((string) $almaUnitId);

        return '[url='.$url.']'.self::trans('comment.open_unit_alma', [], $projectName).'[/url]';
    }

    /**
     * @param  array<string, mixed>  $contract
     */
    public static function isAlmaContractArchived(array $contract): bool
    {
        $status = (string) ($contract['unit_usage']['status'] ?? '');
        if ($status === 'archived' || $status === 'canceled') {
            return true;
        }

        return ! empty($contract['is_archived']);
    }

    private static function clarifyErrorDetail(
        string $detail,
        mixed $startDate = null,
        mixed $endDate = null,
        ?string $projectName = null
    ): string {
        if (stripos($detail, 'Client with received email already exists') !== false) {
            return self::trans('error.email_exists', [], $projectName);
        }
        if (stripos($detail, 'Invalid rental period') !== false) {
            return self::formatInvalidRentalPeriodDetail($startDate, $endDate, $projectName);
        }
        if (stripos($detail, 'intersection') !== false) {
            return self::trans('error.date_intersection', [], $projectName);
        }
        if (stripos($detail, 'unit cannot be selected') !== false) {
            return self::trans('error.unit_cannot_select', [], $projectName);
        }
        if (stripos($detail, 'active usage record already exists') !== false) {
            return self::trans('error.active_usage_exists', [], $projectName);
        }
        if (stripos($detail, 'forbidden to edit the archive') !== false
            || stripos($detail, 'archive usage') !== false) {
            return self::trans('error.archive_edit_forbidden', [], $projectName);
        }
        if (stripos($detail, 'Not a unique external id') !== false
            || stripos($detail, 'not a unique external id') !== false) {
            return self::trans('error.external_id_not_unique', [], $projectName);
        }
        if (stripos($detail, 'Contract is already archived') !== false
            || stripos($detail, 'already archived') !== false) {
            return self::trans('error.already_archived', [], $projectName);
        }
        if (stripos($detail, 'No TenantContract matches') !== false) {
            return self::trans('error.tenant_contract_not_found', [], $projectName);
        }
        if (self::isMissingObjectMessage($detail)) {
            $bitrixId = self::extractBitrixIdFromMessage($detail);
            if ($bitrixId !== null) {
                return self::trans('error.apartment_not_found', ['id' => $bitrixId], $projectName);
            }

            return self::trans('error.apartment_not_found_generic', [], $projectName);
        }
        if (stripos($detail, 'Contact is not linked') !== false
            || stripos($detail, 'contactId is empty') !== false
            || stripos($detail, 'Контакт не привязан к контракту') !== false) {
            return self::trans('error.contact_not_linked', [], $projectName);
        }
        if (stripos($detail, 'Landlord contact is empty') !== false
            || stripos($detail, 'Контакт собственника не привязан') !== false) {
            return self::trans('error.landlord_contact_empty', [], $projectName);
        }
        if (stripos($detail, 'Unit is not linked') !== false
            || stripos($detail, 'Юнит не привязан к контракту') !== false) {
            return self::trans('error.unit_not_linked', [], $projectName);
        }
        if (stripos($detail, 'Apartment is not linked') !== false
            || stripos($detail, 'Апартамент не привязан к СОБА') !== false) {
            return self::trans('error.apartment_not_linked_landlord', [], $projectName);
        }
        if (stripos($detail, 'must not be after apartment termination') !== false
            || stripos($detail, 'позже даты расторжения') !== false) {
            return $detail;
        }

        $fieldKeys = [
            'sales_contract_date',
            'last_name',
            'first_name',
            'email',
            'start_date',
            'end_date',
            'unit_id',
            'client_id',
            'work_model',
        ];
        if (stripos($detail, 'This field is required') !== false
            || stripos($detail, 'field is required') !== false
            || stripos($detail, 'required') !== false) {
            $missing = [];
            foreach ($fieldKeys as $field) {
                if (stripos($detail, $field) !== false) {
                    $missing[] = self::trans('error.field.'.$field, [], $projectName);
                }
            }
            if ($missing !== []) {
                return count($missing) === 1
                    ? self::trans('error.field_required', ['field' => $missing[0]], $projectName)
                    : self::trans('error.fields_required', ['fields' => implode(', ', $missing)], $projectName);
            }

            if (stripos($detail, 'This field is required') !== false
                || stripos($detail, 'field is required') !== false) {
                return self::trans('error.field_required_generic', [], $projectName);
            }
        }

        return $detail;
    }

    private static function formatInvalidRentalPeriodDetail(
        mixed $startDate = null,
        mixed $endDate = null,
        ?string $projectName = null
    ): string {
        $startLabel = self::formatDateForComment($startDate);
        $endLabel = self::formatDateForComment($endDate);
        if ($startLabel === '' && $endLabel === '') {
            return self::trans('error.invalid_rental_period', [], $projectName);
        }

        $startDt = self::parseCommentDate($startDate);
        $endDt = self::parseCommentDate($endDate);
        if ($startDt instanceof DateTime && $endDt instanceof DateTime && $endDt < $startDt) {
            return self::trans('error.checkout_before_checkin', [
                'end' => $endLabel,
                'start' => $startLabel,
            ], $projectName);
        }

        return self::trans('error.invalid_rental_period_dates', [
            'start' => $startLabel !== '' ? $startLabel : '—',
            'end' => $endLabel !== '' ? $endLabel : '—',
        ], $projectName);
    }

    private static function formatDateForComment(mixed $date): string
    {
        $dt = self::parseCommentDate($date);
        if ($dt instanceof DateTime) {
            return $dt->format('d.m.Y');
        }

        return trim((string) $date);
    }

    private static function parseCommentDate(mixed $date): ?DateTime
    {
        $raw = trim((string) $date);
        if ($raw === '') {
            return null;
        }
        $dt = date_create(substr($raw, 0, 10)) ?: date_create($raw);
        if (! $dt instanceof DateTime) {
            return null;
        }
        $dt->setTime(0, 0, 0);

        return $dt;
    }

    /**
     * @param  array<mixed>  $payload
     */
    private static function flattenErrorPayload(array $payload): string
    {
        $parts = [];
        foreach ($payload as $key => $value) {
            if (is_array($value)) {
                $parts[] = $key.': '.self::flattenErrorPayload($value);
            } else {
                $parts[] = $key.': '.(string) $value;
            }
        }

        return implode('; ', $parts);
    }
}
