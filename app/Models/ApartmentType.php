<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class ApartmentType extends Model
{
    use HasFactory;

    protected $table = 'apartment_types';

    /**
     * @var list<string>
     */
    protected $fillable = [
        'portal_id',
        'bitrix_enum_id',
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

