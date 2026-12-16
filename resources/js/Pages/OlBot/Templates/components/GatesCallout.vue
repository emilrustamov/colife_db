<script setup>
import { Link } from '@inertiajs/vue3';
import { useOlBotI18n } from '../../composables/useOlBotI18n';

defineProps({
    compact: { type: Boolean, default: false },
});

const { t } = useOlBotI18n();
</script>

<template>
    <div
        class="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100"
    >
        <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="min-w-0 flex-1">
                <span class="font-medium">{{ t('gatesCalloutTitle') }}.</span>
                <span v-if="!compact" class="text-amber-900/90 dark:text-amber-100/90">
                    {{ ' ' }}{{ t('gatesCallout') }}
                </span>
            </p>
            <Link href="/ol-bot/templates/gates" class="ui-btn ui-btn-secondary shrink-0">
                {{ t('navGates') }}
            </Link>
        </div>
    </div>
</template>
