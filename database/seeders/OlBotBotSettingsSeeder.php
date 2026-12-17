<?php

namespace Database\Seeders;

use App\Models\OlBotSetting;
use App\Support\OlBotCatalogDefaults;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;

class OlBotBotSettingsSeeder extends Seeder
{
    /**
     * Per-bot settings and empty scope-tools only. Never writes template bodies.
     */
    public function run(): void
    {
        $now = now()->format('Y-m-d H:i:s');
        $bots = DB::table('ol_bot_bots')->orderBy('id')->get(['id', 'slug', 'portal_id']);
        if ($bots->isEmpty()) {
            $this->command?->warn('No ol_bot_bots — skip OlBotBotSettingsSeeder');

            return;
        }

        foreach ($bots as $bot) {
            $botId = (int) $bot->id;
            OlBotSetting::setValue($botId, 'skill_keys', json_encode(OlBotCatalogDefaults::SKILLS));
            $this->command?->info("skill_keys ensured for {$bot->slug}");
        }

        $hk = $bots->firstWhere('slug', 'colife-hong-kong');
        if (! $hk) {
            $this->command?->warn('colife-hong-kong bot missing — skip HK settings');

            return;
        }

        $botId = (int) $hk->id;
        $portalId = (int) $hk->portal_id;

        $scenarioKeys = [
            'postponed',
            'sharing',
            'short_term',
            'private_apartment',
            'corporate_accommodation',
            'out_of_budget',
            'non_target',
        ];

        OlBotSetting::setValue($botId, 'scenario_keys', json_encode($scenarioKeys));
        OlBotSetting::setValue($botId, 'catalog_url', 'https://colife.hk/catalog');

        $scopeToolMap = [
            'scenario:short_term' => ['qualify_lead', 'leave_chat', 'set_wikibot_in_chat_status', 'set_move_in_date'],
            'scenario:sharing' => ['qualify_lead', 'leave_chat', 'set_wikibot_in_chat_status'],
            'scenario:corporate_accommodation' => ['qualify_lead', 'leave_chat', 'set_wikibot_in_chat_status'],
        ];
        foreach ($scopeToolMap as $scopeKey => $toolKeys) {
            $existing = DB::table('ol_bot_scope_tools')
                ->where('bot_id', $botId)
                ->where('scope_key', $scopeKey)
                ->count();
            if ($existing > 0) {
                continue;
            }
            foreach ($toolKeys as $i => $toolKey) {
                DB::table('ol_bot_scope_tools')->insert([
                    'portal_id' => $portalId,
                    'bot_id' => $botId,
                    'scope_key' => $scopeKey,
                    'tool_key' => $toolKey,
                    'sort_order' => $i,
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }
        }

        $this->command?->info('HK settings + empty scope-tools synced (templates stay in admin).');
    }
}
