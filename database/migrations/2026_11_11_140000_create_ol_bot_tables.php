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
        if (! Schema::hasTable('ol_bot_apartments')) {
            Schema::create('ol_bot_apartments', function (Blueprint $table) {
                $table->id();
                $table->string('uid', 64);
                $table->string('source', 64)->default('');
                $table->string('title')->default('');
                $table->string('sku', 128)->nullable();
                $table->string('unit_number', 128)->nullable();
                $table->string('link', 512)->nullable();
                $table->string('area', 128)->nullable();
                $table->string('type', 64)->nullable();
                $table->string('capacity', 64)->nullable();
                $table->string('available_from', 128)->nullable();
                $table->string('rent_type', 32)->nullable();
                $table->string('category', 32)->nullable();
                $table->string('price_unit', 32)->nullable();
                $table->decimal('price', 12, 2)->nullable();
                $table->json('price_variants_json')->nullable();
                $table->text('text_body')->nullable();
                $table->timestamp('synced_at')->nullable();
                $table->timestamps();
                $table->unique(['source', 'uid']);
                $table->index('unit_number');
                $table->index('area');
                $table->index('type');
            });
        }

        if (! Schema::hasTable('ol_bot_template_versions')) {
            Schema::create('ol_bot_template_versions', function (Blueprint $table) {
                $table->id();
                $table->string('template_key', 128);
                $table->string('kind', 32)->default('instruction');
                $table->longText('body');
                $table->string('note')->nullable();
                $table->boolean('is_active')->default(false);
                $table->foreignId('created_by')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamps();
                $table->index(['template_key', 'kind', 'is_active']);
            });
        }

        if (! Schema::hasTable('ol_bot_chats')) {
            Schema::create('ol_bot_chats', function (Blueprint $table) {
                $table->id();
                $table->string('chat_id', 64);
                $table->string('dialog_id', 128)->nullable();
                $table->timestamp('started_at')->nullable();
                $table->timestamp('ended_at')->nullable();
                $table->unsignedInteger('messages_count')->default(0);
                $table->unsignedInteger('duration_sec')->nullable();
                $table->unsignedInteger('first_response_sec')->nullable();
                $table->unsignedInteger('avg_response_sec')->nullable();
                $table->unsignedInteger('max_response_sec')->nullable();
                $table->boolean('escalated')->default(false);
                $table->string('escalate_reason')->nullable();
                $table->string('escalate_bucket', 32)->nullable();
                $table->decimal('credits', 12, 3)->default(0);
                $table->string('tags')->nullable();
                $table->string('category', 64)->nullable();
                $table->string('line_id', 32)->nullable();
                $table->timestamps();
                $table->unique('chat_id');
                $table->index('started_at');
                $table->index('escalated');
            });
        }

        if (! Schema::hasTable('ol_bot_messages')) {
            Schema::create('ol_bot_messages', function (Blueprint $table) {
                $table->id();
                $table->string('chat_id', 64);
                $table->string('dialog_id', 128)->nullable();
                $table->string('role', 32);
                $table->text('body')->nullable();
                $table->unsignedInteger('response_sec')->nullable();
                $table->decimal('credits', 12, 3)->default(0);
                $table->json('meta_json')->nullable();
                $table->timestamp('created_at')->nullable();
                $table->index(['chat_id', 'created_at']);
            });
        }
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('ol_bot_messages');
        Schema::dropIfExists('ol_bot_chats');
        Schema::dropIfExists('ol_bot_template_versions');
        Schema::dropIfExists('ol_bot_apartments');
    }
};
