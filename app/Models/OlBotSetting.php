<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Cache;

class OlBotSetting extends Model
{
    protected $table = 'ol_bot_settings';

    protected $fillable = [
        'portal_id',
        'bot_id',
        'key',
        'value',
    ];

    /**
     * @param  int  $botId
     * @param  string  $key
     * @param  string|null  $default
     */
    public static function getValue(int $botId, string $key, ?string $default = null): ?string
    {
        $cacheKey = self::cacheKey($botId, $key);
        if (Cache::has($cacheKey)) {
            $cached = Cache::get($cacheKey);

            return (is_string($cached) && $cached !== '') ? $cached : $default;
        }

        $value = static::query()
            ->where('bot_id', $botId)
            ->where('key', $key)
            ->value('value');
        $resolved = (is_string($value) && $value !== '') ? $value : $default;
        Cache::put($cacheKey, $resolved, 30);

        return $resolved;
    }

    /**
     * @param  int  $botId
     * @param  string  $key
     * @param  string|null  $value
     */
    public static function setValue(int $botId, string $key, ?string $value): void
    {
        $portalId = (int) OlBotBot::query()->whereKey($botId)->value('portal_id');
        if ($portalId <= 0) {
            throw new \RuntimeException('OL bot portal_id required for settings: '.$botId);
        }

        static::query()->updateOrInsert(
            ['bot_id' => $botId, 'key' => $key],
            [
                'portal_id' => $portalId,
                'value' => $value,
                'updated_at' => now(),
                'created_at' => now(),
            ],
        );
        Cache::forget(self::cacheKey($botId, $key));
    }

    /**
     * @param  int  $botId
     * @param  string  $key
     */
    private static function cacheKey(int $botId, string $key): string
    {
        return 'ol_bot_setting:'.$botId.':'.$key;
    }
}
