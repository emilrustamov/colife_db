<?php

use App\Models\OlBotBot;
use App\Models\OlBotSetting;
use Illuminate\Database\Migrations\Migration;

return new class extends Migration
{
    /**
     * Explicit AE postponed threshold (same as Node config default).
     */
    public function up(): void
    {
        $ae = OlBotBot::query()->where('slug', 'colife-rentals')->first();
        if (! $ae) {
            return;
        }
        $existing = OlBotSetting::getValue((int) $ae->id, 'postponed_from_date');
        if (is_string($existing) && $existing !== '') {
            return;
        }
        OlBotSetting::setValue(
            (int) $ae->id,
            'postponed_from_date',
            (string) config('ol_bot.postponed_from_date', '2026-12-10'),
        );
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        $ae = OlBotBot::query()->where('slug', 'colife-rentals')->first();
        if (! $ae) {
            return;
        }
        OlBotSetting::query()
            ->where('bot_id', $ae->id)
            ->where('key', 'postponed_from_date')
            ->delete();
    }
};
