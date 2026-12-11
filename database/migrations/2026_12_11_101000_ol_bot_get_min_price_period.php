<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    /**
     * Add period to get_min_price tool schema so min uses price ladder by stay length.
     */
    public function up(): void
    {
        $rows = DB::table('ol_bot_template_versions')
            ->where('template_key', 'get_min_price')
            ->where('kind', 'tool')
            ->where('is_active', 1)
            ->get(['id', 'body']);

        foreach ($rows as $row) {
            $schema = json_decode((string) $row->body, true);
            if (! is_array($schema)) {
                throw new RuntimeException("get_min_price template #{$row->id} is not valid JSON");
            }
            if (! isset($schema['parameters']) || ! is_array($schema['parameters'])) {
                $schema['parameters'] = ['type' => 'object', 'required' => [], 'properties' => []];
            }
            if (! isset($schema['parameters']['properties']) || ! is_array($schema['parameters']['properties'])) {
                $schema['parameters']['properties'] = [];
            }
            $schema['parameters']['properties']['period'] = [
                'type' => 'number',
                'description' => 'Срок аренды в месяцах (1, 3, 6, 12…). Минимум берётся со ступени priceVariants для этого срока; без period — самая низкая ступень лесенки.',
            ];
            $description = (string) ($schema['description'] ?? '');
            if ($description !== '' && ! str_contains($description, 'period')) {
                $schema['description'] = rtrim($description, '.').'. Учитывает лесенку цен по сроку (period), а не только месячную базовую цену.';
            }
            DB::table('ol_bot_template_versions')
                ->where('id', $row->id)
                ->update([
                    'body' => json_encode($schema, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT),
                    'updated_at' => now(),
                ]);
        }
    }

    /**
     * Reverse the migration.
     */
    public function down(): void
    {
        $rows = DB::table('ol_bot_template_versions')
            ->where('template_key', 'get_min_price')
            ->where('kind', 'tool')
            ->where('is_active', 1)
            ->get(['id', 'body']);

        foreach ($rows as $row) {
            $schema = json_decode((string) $row->body, true);
            if (! is_array($schema)) {
                continue;
            }
            unset($schema['parameters']['properties']['period']);
            DB::table('ol_bot_template_versions')
                ->where('id', $row->id)
                ->update([
                    'body' => json_encode($schema, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT),
                    'updated_at' => now(),
                ]);
        }
    }
};
