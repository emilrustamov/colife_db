<script setup>
import { Head } from '@inertiajs/vue3';
import AdminShell from '../../Layouts/AdminShell.vue';

defineProps({
    title: { type: String, required: true },
    subtitle: { type: String, default: '' },
    activeKey: { type: String, default: 'ol-bot-analytics' },
    fill: { type: Boolean, default: false },
});
</script>

<template>
    <AdminShell :active-key="activeKey">
        <Head :title="title" />
        <div
            :class="fill
                ? 'flex h-full min-h-0 flex-col gap-4 overflow-hidden'
                : 'space-y-4'"
        >
            <div class="shrink-0">
                <h1 class="ui-section-title">{{ title }}</h1>
                <p v-if="subtitle" class="ui-muted mt-1">{{ subtitle }}</p>
            </div>
            <div :class="fill ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : null">
                <slot />
            </div>
        </div>
    </AdminShell>
</template>
