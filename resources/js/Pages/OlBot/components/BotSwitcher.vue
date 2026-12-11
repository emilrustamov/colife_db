<script setup>
import { router } from '@inertiajs/vue3';
import { computed } from 'vue';

const props = defineProps({
    bots: { type: Array, default: () => [] },
    currentBot: { type: Object, default: null },
    redirect: { type: String, default: '' },
});

const currentSlug = computed(() => String(props.currentBot?.slug || ''));

/**
 * @param {Event} event
 */
function onChange(event) {
    const slug = String(event.target?.value || '');
    if (!slug || slug === currentSlug.value) return;
    router.post('/ol-bot/bots/select', {
        slug,
        redirect: props.redirect || window.location.pathname + window.location.search,
    }, { preserveScroll: true });
}
</script>

<template>
    <div v-if="bots.length" class="inline-flex flex-wrap items-center gap-2 text-sm text-ink">
        <label class="inline-flex items-center gap-2">
            <span class="text-ink-muted">Bot</span>
            <select
                class="ui-input min-w-[12rem] py-1.5"
                :value="currentSlug"
                @change="onChange"
            >
                <option
                    v-for="bot in bots"
                    :key="bot.slug"
                    :value="bot.slug"
                >
                    {{ bot.name }} ({{ bot.bitrix_bot_id }})
                </option>
            </select>
        </label>
        <span
            v-if="currentBot?.portal_code"
            class="ui-chip bg-surface-muted text-ink-muted uppercase"
            :title="currentBot.site_url || currentBot.portal_name || ''"
        >
            {{ String(currentBot.portal_code).toUpperCase() }}
        </span>
        <a
            v-if="currentBot?.site_url"
            :href="currentBot.site_url"
            target="_blank"
            rel="noopener noreferrer"
            class="ui-link text-xs"
        >
            {{ currentBot.site_url.replace(/^https?:\/\//, '') }}
        </a>
    </div>
</template>
