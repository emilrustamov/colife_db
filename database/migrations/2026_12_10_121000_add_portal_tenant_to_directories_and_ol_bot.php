<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        $aePortalId = (int) DB::table('portals')->where('code', 'ae')->value('id');
        $hkPortalId = (int) DB::table('portals')->where('code', 'hk')->value('id');
        if ($aePortalId <= 0 || $hkPortalId <= 0) {
            throw new RuntimeException('Portals ae/hk are required.');
        }

        if (! Schema::hasColumn('portals', 'site_url')) {
            Schema::table('portals', function (Blueprint $table): void {
                $table->string('site_url', 255)->nullable()->after('domain');
            });
        }

        DB::table('portals')->where('code', 'ae')->update(['site_url' => 'https://colife.ae']);
        DB::table('portals')->where('code', 'hk')->update(['site_url' => 'https://colife.hk']);

        $directoryTables = [
            'buildings' => ['bitrix_id'],
            'districts' => ['name'],
            'metro_stations' => ['bitrix_id'],
            'apartment_types' => ['bitrix_enum_id', 'code'],
            'contract_types' => ['name', 'bitrix_enum_id'],
            'contact_types' => ['code'],
            'contacts' => ['bitrix_id'],
            'pipelines' => ['bitrix_id'],
            'stages' => ['bitrix_stage_id'],
            'utilities' => ['bitrix_id'],
            'landlord_finance_sheets' => [],
            'bitrix_units_snapshot' => ['unit_id'],
            'disk_synced_files' => [],
        ];

        foreach (array_keys($directoryTables) as $table) {
            $this->addPortalIdColumn($table, $aePortalId);
        }

        $this->replaceUniques('buildings', ['bitrix_id'], ['portal_id', 'bitrix_id']);
        $this->replaceUniques('districts', ['name'], ['portal_id', 'name']);
        $this->replaceUniques('metro_stations', ['bitrix_id'], ['portal_id', 'bitrix_id']);
        $this->replaceUniques('apartment_types', ['bitrix_enum_id'], ['portal_id', 'bitrix_enum_id']);
        $this->replaceUniques('apartment_types', ['code'], ['portal_id', 'code']);
        $this->replaceUniques('contract_types', ['name'], ['portal_id', 'name']);
        if (Schema::hasIndex('contract_types', 'contract_types_bitrix_enum_id_unique')) {
            $this->replaceUniques('contract_types', ['bitrix_enum_id'], ['portal_id', 'bitrix_enum_id']);
        }
        $this->replaceUniques('contact_types', ['code'], ['portal_id', 'code']);
        $this->replaceUniques('contacts', ['bitrix_id'], ['portal_id', 'bitrix_id']);
        $this->replaceUniques('pipelines', ['bitrix_id'], ['portal_id', 'bitrix_id']);
        $this->replaceUniques('stages', ['bitrix_stage_id'], ['portal_id', 'bitrix_stage_id']);
        $this->replaceUniques('utilities', ['bitrix_id'], ['portal_id', 'bitrix_id']);
        $this->replaceUniques('bitrix_units_snapshot', ['unit_id'], ['portal_id', 'unit_id']);

        if (Schema::hasIndex('landlord_finance_sheets', 'lfs_spreadsheet_sheet_uq')) {
            Schema::table('landlord_finance_sheets', function (Blueprint $table): void {
                $table->dropUnique('lfs_spreadsheet_sheet_uq');
            });
            Schema::table('landlord_finance_sheets', function (Blueprint $table): void {
                $table->unique(['portal_id', 'spreadsheet_id', 'sheet_name'], 'lfs_portal_spreadsheet_sheet_uq');
            });
        }

        if (Schema::hasIndex('disk_synced_files', 'disk_synced_files_unique')) {
            Schema::table('disk_synced_files', function (Blueprint $table): void {
                $table->dropUnique('disk_synced_files_unique');
            });
            Schema::table('disk_synced_files', function (Blueprint $table): void {
                $table->unique(
                    ['portal_id', 'list_id', 'element_bitrix_id', 'field_code', 'bitrix_file_id'],
                    'disk_synced_files_portal_unique'
                );
            });
        }

        $this->addPortalIdColumn('ol_bot_bots', $aePortalId, makeNotNull: false);
        DB::table('ol_bot_bots')->where('slug', 'colife-rentals')->update(['portal_id' => $aePortalId]);
        DB::table('ol_bot_bots')->where('slug', 'colife-hong-kong')->update(['portal_id' => $hkPortalId]);
        DB::table('ol_bot_bots')->whereNull('portal_id')->update(['portal_id' => $aePortalId]);
        DB::statement('ALTER TABLE ol_bot_bots MODIFY portal_id BIGINT UNSIGNED NOT NULL');

        foreach (['ol_bot_apartments', 'ol_bot_chats', 'ol_bot_settings', 'ol_bot_template_versions', 'ol_bot_scope_tools'] as $table) {
            $this->addPortalIdColumn($table, $aePortalId, makeNotNull: false);
        }

        $botPortals = DB::table('ol_bot_bots')->pluck('portal_id', 'id');
        foreach ($botPortals as $botId => $portalId) {
            foreach (['ol_bot_apartments', 'ol_bot_chats', 'ol_bot_settings', 'ol_bot_template_versions', 'ol_bot_scope_tools'] as $table) {
                if (! Schema::hasColumn($table, 'bot_id')) {
                    continue;
                }
                DB::table($table)->where('bot_id', $botId)->update(['portal_id' => $portalId]);
            }
        }

        foreach (['ol_bot_apartments', 'ol_bot_chats', 'ol_bot_settings', 'ol_bot_template_versions', 'ol_bot_scope_tools'] as $table) {
            DB::table($table)->whereNull('portal_id')->update(['portal_id' => $aePortalId]);
            DB::statement("ALTER TABLE {$table} MODIFY portal_id BIGINT UNSIGNED NOT NULL");
        }

        DB::table('ol_bot_settings')
            ->where('bot_id', DB::table('ol_bot_bots')->where('slug', 'colife-hong-kong')->value('id'))
            ->where('key', 'catalog_source')
            ->update(['value' => 'colife_hk', 'updated_at' => now()]);
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        foreach ([
            'ol_bot_scope_tools',
            'ol_bot_template_versions',
            'ol_bot_settings',
            'ol_bot_chats',
            'ol_bot_apartments',
            'ol_bot_bots',
            'disk_synced_files',
            'bitrix_units_snapshot',
            'landlord_finance_sheets',
            'utilities',
            'stages',
            'pipelines',
            'contacts',
            'contact_types',
            'contract_types',
            'apartment_types',
            'metro_stations',
            'districts',
            'buildings',
        ] as $table) {
            if (Schema::hasTable($table) && Schema::hasColumn($table, 'portal_id')) {
                Schema::table($table, function (Blueprint $blueprint): void {
                    $blueprint->dropConstrainedForeignId('portal_id');
                });
            }
        }

        if (Schema::hasColumn('portals', 'site_url')) {
            Schema::table('portals', function (Blueprint $table): void {
                $table->dropColumn('site_url');
            });
        }
    }

    /**
     * @param  string  $table
     * @param  int  $aePortalId
     * @param  bool  $makeNotNull
     */
    private function addPortalIdColumn(string $table, int $aePortalId, bool $makeNotNull = true): void
    {
        if (! Schema::hasTable($table) || Schema::hasColumn($table, 'portal_id')) {
            return;
        }

        Schema::table($table, function (Blueprint $blueprint): void {
            $blueprint->foreignId('portal_id')->nullable()->after('id')->constrained('portals')->restrictOnDelete();
        });

        DB::table($table)->whereNull('portal_id')->update(['portal_id' => $aePortalId]);

        if ($makeNotNull) {
            DB::statement("ALTER TABLE {$table} MODIFY portal_id BIGINT UNSIGNED NOT NULL");
        }
    }

    /**
     * @param  list<string>  $old
     * @param  list<string>  $new
     */
    private function replaceUniques(string $table, array $old, array $new): void
    {
        if (! Schema::hasTable($table)) {
            return;
        }

        Schema::table($table, function (Blueprint $blueprint) use ($old): void {
            $blueprint->dropUnique($old);
        });

        Schema::table($table, function (Blueprint $blueprint) use ($new): void {
            $blueprint->unique($new);
        });
    }
};
