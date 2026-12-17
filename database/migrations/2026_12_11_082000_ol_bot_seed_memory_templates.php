<?php

use Illuminate\Database\Migrations\Migration;

return new class extends Migration
{
    /**
     * Historical: memory once imported from kb memory.txt into ol_bot_template_versions.
     * Templates are admin SoT now; kb files are gone — no-op.
     */
    public function up(): void
    {
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
    }
};
