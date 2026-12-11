<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class OlBotTemplateVersion extends Model
{
    protected $table = 'ol_bot_template_versions';

    protected $fillable = [
        'portal_id',
        'bot_id',
        'template_key',
        'kind',
        'body',
        'note',
        'is_active',
        'created_by',
    ];

    protected function casts(): array
    {
        return [
            'is_active' => 'boolean',
        ];
    }

    /**
     * Owning bot.
     */
    public function bot(): BelongsTo
    {
        return $this->belongsTo(OlBotBot::class, 'bot_id');
    }

    /**
     * Author of the version.
     */
    public function author(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }
}
