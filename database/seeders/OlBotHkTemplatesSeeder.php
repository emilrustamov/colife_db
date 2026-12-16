<?php

namespace Database\Seeders;

use App\Models\OlBotSetting;
use App\Support\OlBotCatalogDefaults;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use RuntimeException;

class OlBotHkTemplatesSeeder extends Seeder
{
    /**
     * Upsert active HK Sales instruction templates (main + scenarios) from seed files.
     * Prefer this over migrations that only rewrite prompt text.
     */
    public function run(): void
    {
        $bot = DB::table('ol_bot_bots')->where('slug', 'colife-hong-kong')->first();
        if (! $bot) {
            $this->command?->warn('colife-hong-kong bot missing — skip OlBotHkTemplatesSeeder');

            return;
        }

        $botId = (int) $bot->id;
        $portalId = (int) $bot->portal_id;
        $now = now()->format('Y-m-d H:i:s');
        $dir = database_path('seeders/data/ol_bot/hk');

        $map = [
            'shared_preamble' => 'shared_preamble.txt',
            'main' => 'main.txt',
            'scenario:non_target' => 'non_target.txt',
            'scenario:postponed' => 'postponed.txt',
            'scenario:out_of_budget' => 'out_of_budget.txt',
            'scenario:sharing' => 'sharing.txt',
            'scenario:short_term' => 'short_term.txt',
            'scenario:private_apartment' => 'private_apartment.txt',
            'scenario:corporate_accommodation' => 'corporate_accommodation.txt',
            'skill:client_notices' => 'client_notices.txt',
        ];

        $sharedRuntimeGates = database_path('seeders/data/ol_bot/runtime_gates.txt');
        if (! is_file($sharedRuntimeGates)) {
            throw new RuntimeException("Missing runtime_gates seed file: {$sharedRuntimeGates}");
        }

        $scenarioKeys = [
            'postponed',
            'sharing',
            'short_term',
            'private_apartment',
            'corporate_accommodation',
            'out_of_budget',
            'non_target',
        ];

        foreach ($map as $templateKey => $file) {
            $path = $dir.DIRECTORY_SEPARATOR.$file;
            if (! is_file($path)) {
                throw new RuntimeException("Missing HK template seed file: {$path}");
            }
            $body = file_get_contents($path);
            if ($body === false || trim($body) === '') {
                throw new RuntimeException("Empty HK template seed file: {$path}");
            }

            DB::table('ol_bot_template_versions')
                ->where('bot_id', $botId)
                ->where('template_key', $templateKey)
                ->where('is_active', 1)
                ->update(['is_active' => 0, 'updated_at' => $now]);

            DB::table('ol_bot_template_versions')->insert([
                'portal_id' => $portalId,
                'bot_id' => $botId,
                'template_key' => $templateKey,
                'kind' => 'instruction',
                'body' => $body,
                'note' => 'OlBotHkTemplatesSeeder',
                'is_active' => 1,
                'created_by' => null,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        }

        $runtimeGatesBody = file_get_contents($sharedRuntimeGates);
        if ($runtimeGatesBody === false || trim($runtimeGatesBody) === '') {
            throw new RuntimeException("Empty runtime_gates seed file: {$sharedRuntimeGates}");
        }
        DB::table('ol_bot_template_versions')
            ->where('bot_id', $botId)
            ->where('template_key', 'skill:runtime_gates')
            ->where('is_active', 1)
            ->update(['is_active' => 0, 'updated_at' => $now]);
        DB::table('ol_bot_template_versions')->insert([
            'portal_id' => $portalId,
            'bot_id' => $botId,
            'template_key' => 'skill:runtime_gates',
            'kind' => 'instruction',
            'body' => $runtimeGatesBody,
            'note' => 'OlBotHkTemplatesSeeder',
            'is_active' => 1,
            'created_by' => null,
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        OlBotSetting::setValue($botId, 'skill_keys', json_encode(OlBotCatalogDefaults::SKILLS));
        OlBotSetting::setValue($botId, 'scenario_keys', json_encode($scenarioKeys));
        OlBotSetting::setValue($botId, 'catalog_url', 'https://colife.hk/catalog');

        $scopeToolMap = [
            'scenario:short_term' => ['qualify_lead', 'leave_chat', 'set_wikibot_in_chat_status', 'set_move_in_date'],
            'scenario:sharing' => ['qualify_lead', 'leave_chat', 'set_wikibot_in_chat_status'],
            'scenario:corporate_accommodation' => ['qualify_lead', 'leave_chat', 'set_wikibot_in_chat_status'],
        ];
        foreach ($scopeToolMap as $scopeKey => $toolKeys) {
            DB::table('ol_bot_scope_tools')
                ->where('bot_id', $botId)
                ->where('scope_key', $scopeKey)
                ->delete();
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

        $this->command?->info('HK OL Bot templates seeded (main + scenarios + short_term + client_notices).');
    }
}
