<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class OlBotScopeTool extends Model
{
    protected $table = 'ol_bot_scope_tools';

    protected $fillable = [
        'portal_id',
        'bot_id',
        'scope_key',
        'tool_key',
        'sort_order',
    ];
}
