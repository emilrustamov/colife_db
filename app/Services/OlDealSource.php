<?php

namespace App\Services;

use App\Exceptions\OlDealNotReadyException;
use App\Exceptions\OlDialogAccessException;
use Illuminate\Support\Facades\Log;
use Throwable;

class OlDealSource
{
    public function __construct(
        private readonly BitrixRest $bitrixRest,
        private readonly BitrixOAuth $oauth
    ) {}

    /**
     * Process one Open Lines message packet and set deal SOURCE_ID when matched.
     *
     * @param  array<string, mixed>  $packet
     */
    public function handle(string $domain, array $packet): void
    {
        $logger = Log::channel('bitrix_open_lines');
        $domain = $this->oauth->normalizeDomain($domain);
        $expectedDomain = $this->oauth->normalizeDomain((string) config('open_lines_source.portal_domain'));

        if ($domain === '' || $expectedDomain === '' || strcasecmp($domain, $expectedDomain) !== 0) {
            $logger->info('OL_SOURCE_SKIP_DOMAIN', ['domain' => $domain]);

            return;
        }

        $lineId = (int) data_get($packet, 'connector.line_id', 0);
        if (! $this->isAllowedLine($lineId)) {
            $logger->info('OL_SOURCE_SKIP_LINE', [
                'line_id' => $lineId,
                'allowed_line_ids' => $this->allowedLineIds(),
                'chat_id' => (int) data_get($packet, 'chat.id', 0),
            ]);

            return;
        }

        if (! $this->isClientInbound($packet)) {
            $logger->info('OL_SOURCE_SKIP_NOT_INBOUND', [
                'chat_id' => (int) data_get($packet, 'chat.id', 0),
                'message_id' => (int) data_get($packet, 'message.id', 0),
                'system' => (string) data_get($packet, 'message.system', ''),
            ]);

            return;
        }

        $text = trim((string) data_get($packet, 'message.text', ''));
        if ($text === '') {
            return;
        }

        $rule = $this->matchRule($text, $lineId);
        if ($rule === null) {
            $logger->info('OL_SOURCE_NO_MATCH', [
                'chat_id' => (int) data_get($packet, 'chat.id', 0),
                'message_id' => (int) data_get($packet, 'message.id', 0),
                'line_id' => $lineId,
                'text_preview' => mb_substr($text, 0, 120),
            ]);

            return;
        }

        $chatId = (int) data_get($packet, 'chat.id', 0);
        $dealId = $this->resolveDealId($domain, $packet);
        if ($dealId <= 0) {
            $logger->info('OL_SOURCE_NO_DEAL', [
                'chat_id' => $chatId,
                'rule' => $rule['name'],
                'user_code' => $this->buildUserCode($packet),
            ]);

            throw new OlDealNotReadyException(
                'Open Lines dialog has no deal yet for chat '.$chatId
            );
        }

        $this->applyMatchedRule($domain, $dealId, $text, $rule, $chatId);
    }

    /**
     * Match first-message text against configured OL source rules.
     *
     * @return array{name: string, source_id: string|null, promo_value: int|string|null, category_id: int, category_ids: list<int>, patterns: list<string>}|null
     */
    public function matchTextRule(string $text, int $lineId): ?array
    {
        $text = trim($text);
        if ($text === '' || $lineId <= 0) {
            return null;
        }

        return $this->matchRule($text, $lineId);
    }

    /**
     * Match first-message text against rules and apply SOURCE_ID / promo to an existing deal.
     *
     * @return string applied|no_match|skip_category|skip_stage|skip_flag
     */
    public function applyTextToDeal(
        string $domain,
        int $dealId,
        string $text,
        int $lineId,
        bool $ignoreCategory = false
    ): string {
        $domain = $this->oauth->normalizeDomain($domain);
        $rule = $this->matchTextRule($text, $lineId);
        if ($rule === null || $dealId <= 0) {
            return 'no_match';
        }

        return $this->applyMatchedRule($domain, $dealId, trim($text), $rule, 0, $ignoreCategory);
    }

    /**
     * Whether SOURCE_ID looks like an auto OL connector value (safe to overwrite).
     */
    public function isConnectorSourceId(string $sourceId): bool
    {
        return $this->isConnectorSource($sourceId);
    }

    /**
     * @param  array{name: string, source_id: string|null, promo_value: int|string|null, category_id: int, category_ids: list<int>, patterns: list<string>}  $rule
     * @return string applied|skip_category|skip_stage|skip_flag
     */
    private function applyMatchedRule(
        string $domain,
        int $dealId,
        string $text,
        array $rule,
        int $chatId,
        bool $ignoreCategory = false
    ): string {
        $logger = Log::channel('bitrix_open_lines');
        $ufFlag = (string) config('open_lines_source.uf_flag');
        $ufValue = (string) config('open_lines_source.uf_flag_value', 'Y');
        $allowedCategories = $rule['category_ids'] ?? [(int) $rule['category_id']];
        if (! is_array($allowedCategories) || $allowedCategories === []) {
            $allowedCategories = [(int) $rule['category_id']];
        }
        $allowedCategories = array_values(array_map('intval', $allowedCategories));
        $deal = $this->bitrixRest->postJson('crm.deal.get', ['id' => $dealId], $domain);
        $fields = is_array($deal['result'] ?? null) ? $deal['result'] : [];
        $dealCategoryId = (int) ($fields['CATEGORY_ID'] ?? -1);

        if (! $ignoreCategory && ! in_array($dealCategoryId, $allowedCategories, true)) {
            $logger->info('OL_SOURCE_SKIP_CATEGORY', [
                'deal_id' => $dealId,
                'category_id' => $fields['CATEGORY_ID'] ?? null,
                'expected_category_ids' => $allowedCategories,
                'rule' => $rule['name'],
            ]);

            return 'skip_category';
        }

        $stageSemantic = strtoupper(trim((string) ($fields['STAGE_SEMANTIC_ID'] ?? '')));
        $allowedSemantics = config('open_lines_source.allowed_stage_semantics', ['P']);
        if (! is_array($allowedSemantics)) {
            $allowedSemantics = ['P'];
        }
        $allowedSemantics = array_map(
            static fn ($value): string => strtoupper(trim((string) $value)),
            $allowedSemantics
        );
        if ($stageSemantic === '' || ! in_array($stageSemantic, $allowedSemantics, true)) {
            $logger->info('OL_SOURCE_SKIP_STAGE', [
                'deal_id' => $dealId,
                'stage_id' => $fields['STAGE_ID'] ?? null,
                'stage_semantic' => $stageSemantic !== '' ? $stageSemantic : null,
            ]);

            return 'skip_stage';
        }

        $existingFlag = trim((string) ($fields[$ufFlag] ?? ''));
        if ($existingFlag !== '') {
            $logger->info('OL_SOURCE_SKIP_FLAG', ['deal_id' => $dealId]);

            return 'skip_flag';
        }

        $updateFields = [
            $ufFlag => $ufValue,
        ];
        $sourceChanged = false;
        $promoChanged = false;
        $promoField = (string) config('open_lines_source.uf_promo', 'UF_CRM_1793861655792');
        $isPromoRule = array_key_exists('promo_value', $rule) && $rule['promo_value'] !== null && $rule['promo_value'] !== '';

        if ($isPromoRule) {
            $existingPromo = trim((string) ($fields[$promoField] ?? ''));
            if ($existingPromo === '') {
                $updateFields[$promoField] = $rule['promo_value'];
                $promoChanged = true;
            }
        } else {
            $existingSource = trim((string) ($fields['SOURCE_ID'] ?? ''));
            if ($existingSource === '' || $this->isConnectorSource($existingSource)) {
                $updateFields['SOURCE_ID'] = $rule['source_id'];
                $sourceChanged = true;
            }
        }

        try {
            $this->bitrixRest->postJson('crm.deal.update', [
                'id' => $dealId,
                'fields' => $updateFields,
            ], $domain);

            if ($isPromoRule) {
                $comment = $promoChanged
                    ? sprintf(
                        'Промокод «%s» проставлен автоматикой по сообщению: «%s»',
                        $rule['name'],
                        $this->truncateCommentText($text)
                    )
                    : sprintf(
                        'Промокод уже был заполнен; автоматика зафиксировала совпадение с «%s» по сообщению: «%s»',
                        $rule['name'],
                        $this->truncateCommentText($text)
                    );
            } else {
                $comment = $sourceChanged
                    ? sprintf(
                        'Источник «%s» проставлен автоматикой по сообщению: «%s»',
                        $rule['name'],
                        $this->truncateCommentText($text)
                    )
                    : sprintf(
                        'Источник уже был заполнен; автоматика зафиксировала совпадение с «%s» по сообщению: «%s»',
                        $rule['name'],
                        $this->truncateCommentText($text)
                    );
            }

            $this->bitrixRest->postJson('crm.timeline.comment.add', [
                'fields' => [
                    'ENTITY_ID' => $dealId,
                    'ENTITY_TYPE' => 'deal',
                    'COMMENT' => $comment,
                ],
            ], $domain);

            $logger->info('OL_SOURCE_APPLIED', [
                'deal_id' => $dealId,
                'rule' => $rule['name'],
                'source_id' => $isPromoRule ? null : $rule['source_id'],
                'promo_value' => $isPromoRule ? $rule['promo_value'] : null,
                'source_changed' => $sourceChanged,
                'promo_changed' => $promoChanged,
                'chat_id' => $chatId,
            ]);

            return 'applied';
        } catch (Throwable $e) {
            $logger->error('OL_SOURCE_UPDATE_FAILED', [
                'deal_id' => $dealId,
                'rule' => $rule['name'],
                'error' => $e->getMessage(),
            ]);

            throw $e;
        }
    }

    /**
     * Whether the message line is covered by default or per-rule line_id.
     */
    private function isAllowedLine(int $lineId): bool
    {
        return $lineId > 0 && in_array($lineId, $this->allowedLineIds(), true);
    }

    /**
     * @return list<int>
     */
    private function allowedLineIds(): array
    {
        $ids = [];
        $defaultLineId = (int) config('open_lines_source.line_id', 0);
        if ($defaultLineId > 0) {
            $ids[$defaultLineId] = true;
        }

        foreach (config('open_lines_source.rules', []) as $rule) {
            if (! is_array($rule)) {
                continue;
            }

            $ruleLineId = array_key_exists('line_id', $rule)
                ? (int) $rule['line_id']
                : $defaultLineId;
            if ($ruleLineId > 0) {
                $ids[$ruleLineId] = true;
            }
        }

        return array_map('intval', array_keys($ids));
    }

    /**
     * Client message: not system, author is connector external user (not operator).
     *
     * @param  array<string, mixed>  $packet
     */
    private function isClientInbound(array $packet): bool
    {
        $system = strtoupper((string) data_get($packet, 'message.system', 'N'));
        if ($system === 'Y') {
            return false;
        }

        $messageUserId = (int) data_get($packet, 'message.user_id', 0);
        $connectorUserId = (int) data_get($packet, 'connector.user_id', 0);

        if ($messageUserId <= 0 || $connectorUserId <= 0) {
            return false;
        }

        return $messageUserId === $connectorUserId;
    }

    /**
     * @return array{name: string, source_id: string|null, promo_value: int|string|null, category_id: int, category_ids: list<int>, patterns: list<string>}|null
     */
    private function matchRule(string $text, int $lineId): ?array
    {
        $haystack = mb_strtolower($text);
        $defaultLineId = (int) config('open_lines_source.line_id', 0);
        $defaultCategoryId = (int) config('open_lines_source.category_id', 0);

        foreach (config('open_lines_source.rules', []) as $rule) {
            if (! is_array($rule)) {
                continue;
            }

            $sourceId = trim((string) ($rule['source_id'] ?? ''));
            $hasPromo = array_key_exists('promo_value', $rule)
                && $rule['promo_value'] !== null
                && $rule['promo_value'] !== '';
            $name = trim((string) ($rule['name'] ?? ''));
            $patterns = $rule['patterns'] ?? [];
            if (($sourceId === '' && ! $hasPromo) || $name === '' || ! is_array($patterns)) {
                continue;
            }

            $ruleLineId = array_key_exists('line_id', $rule)
                ? (int) $rule['line_id']
                : $defaultLineId;
            if ($ruleLineId !== $lineId) {
                continue;
            }

            foreach ($patterns as $pattern) {
                $needle = mb_strtolower(trim((string) $pattern));
                if ($needle !== '' && str_contains($haystack, $needle)) {
                    $promoValue = null;
                    if ($hasPromo) {
                        $promoValue = is_numeric($rule['promo_value'])
                            ? (int) $rule['promo_value']
                            : $rule['promo_value'];
                    }

                    $categoryIds = $this->ruleCategoryIds($rule, $defaultCategoryId);

                    return [
                        'name' => $name,
                        'source_id' => $sourceId !== '' ? $sourceId : null,
                        'promo_value' => $promoValue,
                        'category_id' => $categoryIds[0],
                        'category_ids' => $categoryIds,
                        'patterns' => array_values(array_map('strval', $patterns)),
                    ];
                }
            }
        }

        return null;
    }

    /**
     * @param  array<string, mixed>  $rule
     * @return list<int>
     */
    private function ruleCategoryIds(array $rule, int $defaultCategoryId): array
    {
        if (array_key_exists('category_ids', $rule) && is_array($rule['category_ids'])) {
            $ids = [];
            foreach ($rule['category_ids'] as $id) {
                $ids[] = (int) $id;
            }
            $ids = array_values(array_unique($ids));
            if ($ids !== []) {
                return $ids;
            }
        }

        if (array_key_exists('category_id', $rule)) {
            return [(int) $rule['category_id']];
        }

        return [$defaultCategoryId];
    }

    /**
     * @param  array<string, mixed>  $packet
     */
    private function resolveDealId(string $domain, array $packet): int
    {
        $payloads = [];
        $userCode = $this->buildUserCode($packet);
        if ($userCode !== '') {
            $payloads[] = ['USER_CODE' => $userCode];
        }

        $chatId = (int) data_get($packet, 'chat.id', 0);
        if ($chatId > 0) {
            $payloads[] = ['CHAT_ID' => $chatId];
            $payloads[] = ['DIALOG_ID' => 'chat'.$chatId];
        }

        $accessDenied = false;

        foreach ($payloads as $payload) {
            try {
                $dialog = $this->bitrixRest->postJson('imopenlines.dialog.get', $payload, $domain);
            } catch (Throwable $e) {
                Log::channel('bitrix_open_lines')->warning('OL_SOURCE_DIALOG_GET_FAILED', [
                    'payload' => $payload,
                    'error' => $e->getMessage(),
                ]);

                if ($this->isDialogAccessDenied($e)) {
                    $accessDenied = true;
                    break;
                }

                continue;
            }

            $result = is_array($dialog['result'] ?? null) ? $dialog['result'] : [];
            $dealId = $this->dealIdFromData((string) ($result['entity_data_2'] ?? ''));
            if ($dealId > 0) {
                return $dealId;
            }

            $dealId = $this->dealIdFromData1((string) ($result['entity_data_1'] ?? ''));
            if ($dealId > 0) {
                return $dealId;
            }
        }

        if ($accessDenied) {
            throw new OlDialogAccessException(
                'Open Lines dialog access denied for chat '.(int) data_get($packet, 'chat.id', 0)
            );
        }

        return 0;
    }

    /**
     * Whether Bitrix denied access to the Open Lines dialog permanently.
     */
    private function isDialogAccessDenied(Throwable $e): bool
    {
        $message = $e->getMessage();

        return str_contains($message, 'ACCESS_ERROR')
            || str_contains($message, 'You do not have access to the specified dialog');
    }

    /**
     * Auto connector SOURCE_ID from Bitrix OL: "5|ANK_…", "31|WZ_…", or "WZ…".
     */
    private function isConnectorSource(string $sourceId): bool
    {
        if (str_contains($sourceId, '|')) {
            return true;
        }

        return (bool) preg_match('/^WZ/i', $sourceId);
    }

    /**
     * @param  array<string, mixed>  $packet
     */
    private function buildUserCode(array $packet): string
    {
        $connectorId = trim((string) data_get($packet, 'connector.connector_id', ''));
        $lineId = (int) data_get($packet, 'connector.line_id', 0);
        $chatId = (int) data_get($packet, 'chat.id', data_get($packet, 'connector.chat_id', 0));
        $userId = (int) data_get($packet, 'connector.user_id', data_get($packet, 'message.user_id', 0));

        if ($connectorId === '' || $lineId <= 0 || $chatId <= 0 || $userId <= 0) {
            return '';
        }

        return $connectorId.'|'.$lineId.'|'.$chatId.'|'.$userId;
    }

    private function dealIdFromData(string $entityData2): int
    {
        if ($entityData2 === '') {
            return 0;
        }

        if (preg_match('/(?:^|\|)DEAL\|(\d+)/i', $entityData2, $matches) === 1) {
            return (int) $matches[1];
        }

        return 0;
    }

    private function dealIdFromData1(string $entityData1): int
    {
        if ($entityData1 === '') {
            return 0;
        }

        $parts = explode('|', $entityData1);
        if (count($parts) >= 3 && strcasecmp((string) $parts[1], 'DEAL') === 0) {
            return (int) $parts[2];
        }

        return 0;
    }

    private function truncateCommentText(string $text): string
    {
        $normalized = preg_replace('/\s+/u', ' ', trim($text)) ?? trim($text);
        if (mb_strlen($normalized) <= 400) {
            return $normalized;
        }

        return mb_substr($normalized, 0, 397).'...';
    }
}
