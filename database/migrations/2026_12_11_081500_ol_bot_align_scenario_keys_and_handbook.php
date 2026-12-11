<?php

use App\Models\OlBotBot;
use App\Models\OlBotSetting;
use Illuminate\Database\Migrations\Migration;

return new class extends Migration
{
    /**
     * @var list<string>
     */
    private const AE_SCENARIOS = [
        'ejari',
        'non_target',
        'out_of_budget',
        'postponed',
        'sharing',
        'short_term',
        'urgent_move_in',
    ];

    /**
     * @var list<string>
     */
    private const HK_SCENARIOS = [
        'postponed',
        'sharing',
        'private_apartment',
        'corporate_accommodation',
        'out_of_budget',
        'non_target',
    ];

    /**
     * @var list<string>
     */
    private const SKILLS = [
        'robot_message',
        'operator_summary',
    ];

    /**
     * @var list<string>
     */
    private const TOOLS = [
        'search_apartments',
        'get_min_price',
        'get_apartment_by_unit_number',
        'classify_budget_target',
        'qualify_lead',
        'leave_chat',
        'set_wikibot_in_chat_status',
        'set_move_in_date',
    ];

    /**
     * Explicit catalog keys per bot; strip HK-only categories from AE handbook.
     */
    public function up(): void
    {
        $ae = OlBotBot::query()->where('slug', 'colife-rentals')->first();
        if ($ae) {
            OlBotSetting::setValue((int) $ae->id, 'scenario_keys', json_encode(self::AE_SCENARIOS));
            OlBotSetting::setValue((int) $ae->id, 'skill_keys', json_encode(self::SKILLS));
            OlBotSetting::setValue((int) $ae->id, 'tool_keys', json_encode(self::TOOLS));
            $this->stripHandbookCategories((int) $ae->id, [
                'private_apartment',
                'corporate_accommodation',
            ]);
        }

        $hk = OlBotBot::query()->where('slug', 'colife-hong-kong')->first();
        if ($hk) {
            OlBotSetting::setValue((int) $hk->id, 'scenario_keys', json_encode(self::HK_SCENARIOS));
            OlBotSetting::setValue((int) $hk->id, 'skill_keys', json_encode(self::SKILLS));
            OlBotSetting::setValue((int) $hk->id, 'tool_keys', json_encode(self::TOOLS));
            $this->stripHandbookCategories((int) $hk->id, [
                'student',
                'short_term',
                'ejari',
            ]);
        }
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        // Keys remain valid; no destructive rollback.
    }

    /**
     * @param  list<string>  $remove
     */
    private function stripHandbookCategories(int $botId, array $remove): void
    {
        $raw = OlBotSetting::getValue($botId, 'handbook_crm');
        if (! is_string($raw) || $raw === '') {
            return;
        }
        $decoded = json_decode($raw, true);
        if (! is_array($decoded) || ! is_array($decoded['category'] ?? null)) {
            return;
        }
        foreach ($remove as $key) {
            unset($decoded['category'][$key]);
        }
        OlBotSetting::setValue(
            $botId,
            'handbook_crm',
            json_encode($decoded, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT),
        );
    }
};
