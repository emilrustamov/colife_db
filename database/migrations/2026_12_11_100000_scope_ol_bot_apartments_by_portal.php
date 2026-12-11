<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Scope apartment catalog by portal (shared across bots of one portal).
     */
    public function up(): void
    {
        if (! Schema::hasTable('ol_bot_apartments')) {
            return;
        }

        $duplicates = DB::table('ol_bot_apartments')
            ->select('portal_id', 'source', 'uid', DB::raw('MAX(id) as keep_id'), DB::raw('COUNT(*) as c'))
            ->groupBy('portal_id', 'source', 'uid')
            ->having('c', '>', 1)
            ->get();

        foreach ($duplicates as $dup) {
            DB::table('ol_bot_apartments')
                ->where('portal_id', $dup->portal_id)
                ->where('source', $dup->source)
                ->where('uid', $dup->uid)
                ->where('id', '!=', $dup->keep_id)
                ->delete();
        }

        if (Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_bot_source_uid_unique')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->dropUnique('ol_bot_apartments_bot_source_uid_unique');
            });
        }

        if (! Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_portal_source_uid_unique')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->unique(['portal_id', 'source', 'uid'], 'ol_bot_apartments_portal_source_uid_unique');
            });
        }

        if (! Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_portal_id_index')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->index('portal_id', 'ol_bot_apartments_portal_id_index');
            });
        }

        if (Schema::hasColumn('ol_bot_apartments', 'bot_id')) {
            DB::statement('ALTER TABLE ol_bot_apartments MODIFY bot_id BIGINT UNSIGNED NULL');
        }
    }

    /**
     * Reverse the migration.
     */
    public function down(): void
    {
        if (! Schema::hasTable('ol_bot_apartments')) {
            return;
        }

        if (Schema::hasColumn('ol_bot_apartments', 'bot_id')) {
            DB::table('ol_bot_apartments')->whereNull('bot_id')->update(['bot_id' => 1]);
            DB::statement('ALTER TABLE ol_bot_apartments MODIFY bot_id BIGINT UNSIGNED NOT NULL DEFAULT 1');
        }

        if (Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_portal_source_uid_unique')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->dropUnique('ol_bot_apartments_portal_source_uid_unique');
            });
        }

        if (Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_portal_id_index')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->dropIndex('ol_bot_apartments_portal_id_index');
            });
        }

        if (! Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_bot_source_uid_unique')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->unique(['bot_id', 'source', 'uid'], 'ol_bot_apartments_bot_source_uid_unique');
            });
        }
    }
};
