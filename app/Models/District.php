<?php

namespace App\Models;

use App\Support\DistrictNormalizer;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class District extends Model
{
    protected $table = 'districts';

    /**
     * @var list<string>
     */
    protected $fillable = [
        'portal_id',
        'name',
        'sort',
        'is_deleted',
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'sort' => 'integer',
            'is_deleted' => 'boolean',
        ];
    }

    /**
     * Normalize Bitrix district value and upsert directory row for the portal.
     */
    public static function resolveFromBitrix(mixed $raw, int $portalId): ?self
    {
        $name = DistrictNormalizer::normalize($raw);
        if ($name === null) {
            return null;
        }

        return static::query()->firstOrCreate(
            [
                'portal_id' => $portalId,
                'name' => $name,
            ],
            ['sort' => 500, 'is_deleted' => false]
        );
    }

    /**
     * @return BelongsTo<Portal, $this>
     */
    public function portal(): BelongsTo
    {
        return $this->belongsTo(Portal::class);
    }

    /**
     * @return HasMany<Apartment, $this>
     */
    public function apartments(): HasMany
    {
        return $this->hasMany(Apartment::class);
    }
}
