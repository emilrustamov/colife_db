<?php

namespace Database\Seeders;

use App\Support\OlBotCatalogDefaults;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use RuntimeException;

class OlBotClientNoticesSeeder extends Seeder
{
    /**
     * Upsert skill:client_notices for AE/HK and register skill_keys.
     */
    public function run(): void
    {
        $now = now()->format('Y-m-d H:i:s');
        $map = [
            'colife-hong-kong' => database_path('seeders/data/ol_bot/hk/client_notices.txt'),
            'colife-rentals' => database_path('seeders/data/ol_bot/ae/client_notices.txt'),
        ];

        foreach ($map as $slug => $path) {
            $bot = DB::table('ol_bot_bots')->where('slug', $slug)->first();
            if (! $bot) {
                $this->command?->warn("{$slug} missing — skip client_notices");

                continue;
            }
            if (! is_file($path)) {
                throw new RuntimeException("Missing client_notices seed: {$path}");
            }
            $body = file_get_contents($path);
            if ($body === false || trim($body) === '') {
                throw new RuntimeException("Empty client_notices seed: {$path}");
            }

            $botId = (int) $bot->id;
            $portalId = (int) $bot->portal_id;

            DB::table('ol_bot_template_versions')
                ->where('bot_id', $botId)
                ->where('template_key', 'skill:client_notices')
                ->where('is_active', 1)
                ->update(['is_active' => 0, 'updated_at' => $now]);

            DB::table('ol_bot_template_versions')->insert([
                'portal_id' => $portalId,
                'bot_id' => $botId,
                'template_key' => 'skill:client_notices',
                'kind' => 'instruction',
                'body' => $body,
                'note' => 'OlBotClientNoticesSeeder',
                'is_active' => 1,
                'created_by' => null,
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            DB::table('ol_bot_settings')->updateOrInsert(
                ['bot_id' => $botId, 'key' => 'skill_keys'],
                [
                    'value' => json_encode(OlBotCatalogDefaults::SKILLS),
                    'updated_at' => $now,
                    'created_at' => $now,
                ],
            );

            $this->command?->info("client_notices seeded for {$slug}");
        }
    }
}
