<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Templates/tools/handbooks live in DB; kb files on disk are memory.txt only.
     */
    public function up(): void
    {
        if (! Schema::hasTable('ol_bot_bots') || ! Schema::hasColumn('ol_bot_bots', 'use_kb_files')) {
            return;
        }

        Schema::table('ol_bot_bots', function (Blueprint $table): void {
            $table->dropColumn('use_kb_files');
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        if (! Schema::hasTable('ol_bot_bots') || Schema::hasColumn('ol_bot_bots', 'use_kb_files')) {
            return;
        }

        Schema::table('ol_bot_bots', function (Blueprint $table): void {
            $table->boolean('use_kb_files')->default(false)->after('crm_enabled');
        });
    }
};
