<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class ContactType extends Model
{
    protected $table = 'contact_types';

    /**
     * @var list<string>
     */
    protected $fillable = [
        'portal_id',
        'code',
        'name',
        'sort',
    ];

    /**
     * @return BelongsTo<Portal, $this>
     */
    public function portal(): BelongsTo
    {
        return $this->belongsTo(Portal::class);
    }
}
