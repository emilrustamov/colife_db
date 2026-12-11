<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Scope apartment catalog rows per OL bot.
     */
    public function up(): void
    {
        if (! Schema::hasTable('ol_bot_apartments')) {
            return;
        }

        if (! Schema::hasColumn('ol_bot_apartments', 'bot_id')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->unsignedBigInteger('bot_id')->default(1)->after('id');
            });
        }

        DB::table('ol_bot_apartments')->where('bot_id', 0)->update(['bot_id' => 1]);

        if (Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_source_uid_unique')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->dropUnique('ol_bot_apartments_source_uid_unique');
            });
        }

        if (! Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_bot_source_uid_unique')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->unique(['bot_id', 'source', 'uid'], 'ol_bot_apartments_bot_source_uid_unique');
            });
        }

        if (! Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_bot_id_index')) {
            Schema::table('ol_bot_apartments', function (Blueprint $table) {
                $table->index('bot_id');
            });
        }
    }

    /**
     * Reverse the migration.
     */
    public function down(): void
    {
        if (! Schema::hasTable('ol_bot_apartments') || ! Schema::hasColumn('ol_bot_apartments', 'bot_id')) {
            return;
        }

        Schema::table('ol_bot_apartments', function (Blueprint $table) {
            if (Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_bot_source_uid_unique')) {
                $table->dropUnique('ol_bot_apartments_bot_source_uid_unique');
            }
            if (Schema::hasIndex('ol_bot_apartments', 'ol_bot_apartments_bot_id_index')) {
                $table->dropIndex(['bot_id']);
            }
            $table->dropColumn('bot_id');
            $table->unique(['source', 'uid'], 'ol_bot_apartments_source_uid_unique');
        });
    }
};
