<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        if (! Schema::hasTable('ol_bot_chats') || Schema::hasColumn('ol_bot_chats', 'is_sandbox')) {
            return;
        }

        Schema::table('ol_bot_chats', function (Blueprint $table) {
            $table->boolean('is_sandbox')->default(false)->after('line_id');
            $table->index(['bot_id', 'is_sandbox', 'started_at']);
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        if (! Schema::hasTable('ol_bot_chats') || ! Schema::hasColumn('ol_bot_chats', 'is_sandbox')) {
            return;
        }

        Schema::table('ol_bot_chats', function (Blueprint $table) {
            $table->dropIndex(['bot_id', 'is_sandbox', 'started_at']);
            $table->dropColumn('is_sandbox');
        });
    }
};
