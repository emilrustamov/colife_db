<?php

use App\Models\OlBotBot;
use App\Models\OlBotTemplateVersion;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\File;

return new class extends Migration
{
    /**
     * Move company memory from kb memory.txt files into ol_bot_template_versions.
     */
    public function up(): void
    {
        $map = [
            'colife-rentals' => base_path('vibecode-openlines-bot/kb/memory.txt'),
            'colife-hong-kong' => base_path('vibecode-openlines-bot/kb-hong-kong/memory.txt'),
        ];

        foreach ($map as $slug => $path) {
            $bot = OlBotBot::query()->where('slug', $slug)->first();
            if (! $bot) {
                continue;
            }
            $exists = OlBotTemplateVersion::query()
                ->where('bot_id', $bot->id)
                ->where('template_key', 'memory')
                ->where('kind', 'instruction')
                ->where('is_active', true)
                ->exists();
            if ($exists) {
                continue;
            }
            $body = File::exists($path) ? trim(File::get($path)) : '';
            if ($body === '') {
                continue;
            }

            OlBotTemplateVersion::query()->create([
                'portal_id' => (int) $bot->portal_id,
                'bot_id' => (int) $bot->id,
                'template_key' => 'memory',
                'kind' => 'instruction',
                'body' => $body."\n",
                'note' => 'imported from memory.txt',
                'is_active' => true,
                'created_by' => null,
            ]);
        }
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        OlBotTemplateVersion::query()
            ->where('template_key', 'memory')
            ->where('kind', 'instruction')
            ->where('note', 'imported from memory.txt')
            ->delete();
    }
};
