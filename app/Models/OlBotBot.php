<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class OlBotBot extends Model
{
    protected $table = 'ol_bot_bots';

    protected $fillable = [
        'portal_id',
        'slug',
        'name',
        'bitrix_bot_id',
        'openline_id',
        'enabled',
        'crm_enabled',
    ];

    protected function casts(): array
    {
        return [
            'enabled' => 'boolean',
            'crm_enabled' => 'boolean',
        ];
    }

    /**
     * @return BelongsTo<Portal, $this>
     */
    public function portal(): BelongsTo
    {
        return $this->belongsTo(Portal::class);
    }

    /**
     * Template versions owned by this bot.
     */
    public function templateVersions(): HasMany
    {
        return $this->hasMany(OlBotTemplateVersion::class, 'bot_id');
    }

    /**
     * Scope tool bindings owned by this bot.
     */
    public function scopeTools(): HasMany
    {
        return $this->hasMany(OlBotScopeTool::class, 'bot_id');
    }

    /**
     * Settings rows owned by this bot.
     */
    public function settings(): HasMany
    {
        return $this->hasMany(OlBotSetting::class, 'bot_id');
    }

    /**
     * Analytics chats for this bot.
     */
    public function chats(): HasMany
    {
        return $this->hasMany(OlBotChat::class, 'bot_id');
    }

    /**
     * Find by slug or fail.
     */
    public static function findBySlug(string $slug): ?self
    {
        return static::query()->where('slug', $slug)->first();
    }

    /**
     * Payload for admin switcher / menus.
     *
     * @return array{
     *     id: int,
     *     slug: string,
     *     name: string,
     *     bitrix_bot_id: string,
     *     openline_id: string|null,
     *     enabled: bool,
     *     crm_enabled: bool,
     *     portal_id: int,
     *     portal_code: string|null,
     *     portal_name: string|null,
     *     site_url: string|null
     * }
     */
    public function toSwitcherArray(): array
    {
        $this->loadMissing('portal');

        return [
            'id' => (int) $this->id,
            'slug' => (string) $this->slug,
            'name' => (string) $this->name,
            'bitrix_bot_id' => (string) $this->bitrix_bot_id,
            'openline_id' => $this->openline_id !== null ? (string) $this->openline_id : null,
            'enabled' => (bool) $this->enabled,
            'crm_enabled' => (bool) $this->crm_enabled,
            'portal_id' => (int) $this->portal_id,
            'portal_code' => $this->portal?->code,
            'portal_name' => $this->portal?->name,
            'site_url' => $this->portal?->site_url,
        ];
    }
}
