<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Register OL bots and scope templates/settings/chats by bot_id.
     */
    public function up(): void
    {
        if (! Schema::hasTable('ol_bot_bots')) {
            Schema::create('ol_bot_bots', function (Blueprint $table) {
                $table->id();
                $table->string('slug', 64)->unique();
                $table->string('name', 128);
                $table->string('bitrix_bot_id', 32);
                $table->string('openline_id', 32)->nullable();
                $table->boolean('enabled')->default(true);
                $table->boolean('crm_enabled')->default(true);
                $table->boolean('use_kb_files')->default(false);
                $table->timestamps();
            });
        }

        $now = now();
        $existingId = DB::table('ol_bot_bots')->where('slug', 'colife-rentals')->value('id');
        if (! $existingId) {
            $existingId = DB::table('ol_bot_bots')->insertGetId([
                'slug' => 'colife-rentals',
                'name' => 'Sales AE',
                'bitrix_bot_id' => (string) env('OL_BOT_BITRIX_BOT_ID', env('BOT_ID', '43591')),
                'openline_id' => (string) env('OL_BOT_OPENLINE_ID', env('OPENLINE_ID', '35')),
                'enabled' => true,
                'crm_enabled' => true,
                'use_kb_files' => true,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        }
        $botId = (int) $existingId;

        if (Schema::hasTable('ol_bot_template_versions') && ! Schema::hasColumn('ol_bot_template_versions', 'bot_id')) {
            Schema::table('ol_bot_template_versions', function (Blueprint $table) {
                $table->unsignedBigInteger('bot_id')->nullable()->after('id');
            });
            DB::table('ol_bot_template_versions')->whereNull('bot_id')->update(['bot_id' => $botId]);
            DB::statement('ALTER TABLE ol_bot_template_versions MODIFY bot_id BIGINT UNSIGNED NOT NULL');
            Schema::table('ol_bot_template_versions', function (Blueprint $table) {
                $table->foreign('bot_id')->references('id')->on('ol_bot_bots')->cascadeOnDelete();
                $table->index(['bot_id', 'template_key', 'kind', 'is_active'], 'ol_bot_tv_bot_key_kind_active');
            });
        }

        if (Schema::hasTable('ol_bot_scope_tools') && ! Schema::hasColumn('ol_bot_scope_tools', 'bot_id')) {
            Schema::table('ol_bot_scope_tools', function (Blueprint $table) {
                $table->dropUnique('ol_bot_scope_tools_scope_key_tool_key_unique');
                $table->unsignedBigInteger('bot_id')->nullable()->after('id');
            });
            DB::table('ol_bot_scope_tools')->whereNull('bot_id')->update(['bot_id' => $botId]);
            DB::statement('ALTER TABLE ol_bot_scope_tools MODIFY bot_id BIGINT UNSIGNED NOT NULL');
            Schema::table('ol_bot_scope_tools', function (Blueprint $table) {
                $table->foreign('bot_id')->references('id')->on('ol_bot_bots')->cascadeOnDelete();
                $table->unique(['bot_id', 'scope_key', 'tool_key'], 'ol_bot_scope_tools_bot_scope_tool_unique');
                $table->index(['bot_id', 'scope_key'], 'ol_bot_scope_tools_bot_scope_index');
            });
        }

        if (Schema::hasTable('ol_bot_settings') && ! Schema::hasColumn('ol_bot_settings', 'bot_id')) {
            Schema::rename('ol_bot_settings', 'ol_bot_settings_legacy');
            Schema::create('ol_bot_settings', function (Blueprint $table) {
                $table->id();
                $table->foreignId('bot_id')->constrained('ol_bot_bots')->cascadeOnDelete();
                $table->string('key', 64);
                $table->text('value')->nullable();
                $table->timestamps();
                $table->unique(['bot_id', 'key']);
            });
            $rows = DB::table('ol_bot_settings_legacy')->get();
            foreach ($rows as $row) {
                DB::table('ol_bot_settings')->insert([
                    'bot_id' => $botId,
                    'key' => $row->key,
                    'value' => $row->value,
                    'created_at' => $row->created_at ?? $now,
                    'updated_at' => $row->updated_at ?? $now,
                ]);
            }
            Schema::drop('ol_bot_settings_legacy');
        }

        if (Schema::hasTable('ol_bot_chats') && ! Schema::hasColumn('ol_bot_chats', 'bot_id')) {
            Schema::table('ol_bot_chats', function (Blueprint $table) {
                $table->unsignedBigInteger('bot_id')->nullable()->after('id');
                $table->index('bot_id');
            });
            DB::table('ol_bot_chats')->whereNull('bot_id')->update(['bot_id' => $botId]);
            Schema::table('ol_bot_chats', function (Blueprint $table) {
                $table->foreign('bot_id')->references('id')->on('ol_bot_bots')->nullOnDelete();
            });
        }
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        if (Schema::hasTable('ol_bot_chats') && Schema::hasColumn('ol_bot_chats', 'bot_id')) {
            Schema::table('ol_bot_chats', function (Blueprint $table) {
                $table->dropForeign(['bot_id']);
                $table->dropIndex(['bot_id']);
                $table->dropColumn('bot_id');
            });
        }

        if (Schema::hasTable('ol_bot_settings') && Schema::hasColumn('ol_bot_settings', 'bot_id')) {
            Schema::rename('ol_bot_settings', 'ol_bot_settings_multi');
            Schema::create('ol_bot_settings', function (Blueprint $table) {
                $table->string('key', 64)->primary();
                $table->text('value')->nullable();
                $table->timestamps();
            });
            $firstBotId = DB::table('ol_bot_bots')->orderBy('id')->value('id');
            $rows = DB::table('ol_bot_settings_multi')
                ->when($firstBotId, fn ($q) => $q->where('bot_id', $firstBotId))
                ->get();
            foreach ($rows as $row) {
                DB::table('ol_bot_settings')->insert([
                    'key' => $row->key,
                    'value' => $row->value,
                    'created_at' => $row->created_at,
                    'updated_at' => $row->updated_at,
                ]);
            }
            Schema::drop('ol_bot_settings_multi');
        }

        if (Schema::hasTable('ol_bot_scope_tools') && Schema::hasColumn('ol_bot_scope_tools', 'bot_id')) {
            Schema::table('ol_bot_scope_tools', function (Blueprint $table) {
                $table->dropForeign(['bot_id']);
                $table->dropUnique('ol_bot_scope_tools_bot_scope_tool_unique');
                $table->dropIndex('ol_bot_scope_tools_bot_scope_index');
                $table->dropColumn('bot_id');
                $table->unique(['scope_key', 'tool_key']);
            });
        }

        if (Schema::hasTable('ol_bot_template_versions') && Schema::hasColumn('ol_bot_template_versions', 'bot_id')) {
            Schema::table('ol_bot_template_versions', function (Blueprint $table) {
                $table->dropForeign(['bot_id']);
                $table->dropIndex('ol_bot_tv_bot_key_kind_active');
                $table->dropColumn('bot_id');
            });
        }

        Schema::dropIfExists('ol_bot_bots');
    }
};
