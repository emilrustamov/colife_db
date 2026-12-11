<script setup>
import { router, useForm } from '@inertiajs/vue3';
import { reactive } from 'vue';
import OlBotLayout from '../OlBotLayout.vue';
import BotSwitcher from '../components/BotSwitcher.vue';
import { useOlBotI18n } from '../composables/useOlBotI18n';

const props = defineProps({
    bots: { type: Array, default: () => [] },
    currentBot: { type: Object, default: null },
});

const { t } = useOlBotI18n();

const createForm = useForm({
    name: '',
    slug: '',
    bitrix_bot_id: '',
    openline_id: '',
    portal_code: 'ae',
    enabled: true,
    crm_enabled: false,
});

/** @type {Record<string, { name: string, bitrix_bot_id: string, openline_id: string, enabled: boolean, crm_enabled: boolean, processing: boolean }>} */
const edits = reactive({});
for (const bot of props.bots) {
    edits[bot.slug] = {
        name: bot.name,
        bitrix_bot_id: bot.bitrix_bot_id,
        openline_id: bot.openline_id || '',
        enabled: Boolean(bot.enabled),
        crm_enabled: Boolean(bot.crm_enabled),
        processing: false,
    };
}

/**
 * Create empty bot registration.
 */
function submitCreate() {
    createForm.post('/ol-bot/bots', {
        preserveScroll: true,
        onSuccess: () => createForm.reset('name', 'slug', 'bitrix_bot_id', 'openline_id'),
    });
}

/**
 * @param {object} bot
 */
function submitUpdate(bot) {
    const form = edits[bot.slug];
    if (!form || form.processing) return;
    form.processing = true;
    router.post(`/ol-bot/bots/${bot.id}`, {
        name: form.name,
        bitrix_bot_id: form.bitrix_bot_id,
        openline_id: form.openline_id,
        enabled: form.enabled,
        crm_enabled: form.crm_enabled,
    }, {
        preserveScroll: true,
        onFinish: () => {
            form.processing = false;
        },
    });
}
</script>

<template>
    <OlBotLayout
        :title="t('botsTitle')"
        :subtitle="t('botsSubtitle')"
        active-key="ol-bot-bots"
    >
        <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
            <BotSwitcher :bots="bots" :current-bot="currentBot" redirect="/ol-bot/bots" />
        </div>

        <div class="space-y-3">
            <div
                v-for="bot in bots"
                :key="bot.id"
                class="ui-panel space-y-3 p-4"
            >
                <div class="flex flex-wrap items-center gap-2 text-sm">
                    <span class="font-semibold text-ink">{{ bot.name }}</span>
                    <span class="ui-chip bg-surface-muted text-ink-muted">{{ bot.slug }}</span>
                    <span
                        v-if="bot.portal_code"
                        class="ui-chip bg-surface-muted text-ink-muted uppercase"
                        :title="bot.site_url || bot.portal_name || ''"
                    >
                        {{ String(bot.portal_code).toUpperCase() }}
                    </span>
                    <a
                        v-if="bot.site_url"
                        :href="bot.site_url"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="ui-link text-xs"
                    >
                        {{ String(bot.site_url).replace(/^https?:\/\//, '') }}
                    </a>
                    <span class="text-xs text-ink-muted">Bitrix {{ bot.bitrix_bot_id }}</span>
                    <span v-if="bot.openline_id" class="text-xs text-ink-muted">OL {{ bot.openline_id }}</span>
                    <span class="ui-chip" :class="bot.enabled ? 'bg-brand-soft text-brand' : 'bg-surface-muted text-ink-muted'">
                        {{ bot.enabled ? t('enabled') : t('disabled') }}
                    </span>
                </div>
                <form
                    v-if="edits[bot.slug]"
                    class="grid gap-3 md:grid-cols-2"
                    @submit.prevent="submitUpdate(bot)"
                >
                    <label class="block text-sm">
                        <span class="text-ink-muted">{{ t('botName') }}</span>
                        <input v-model="edits[bot.slug].name" class="ui-input mt-1 w-full" required>
                    </label>
                    <label class="block text-sm">
                        <span class="text-ink-muted">Bitrix BOT_ID</span>
                        <input v-model="edits[bot.slug].bitrix_bot_id" class="ui-input mt-1 w-full" required>
                    </label>
                    <label class="block text-sm">
                        <span class="text-ink-muted">Openline ID</span>
                        <input v-model="edits[bot.slug].openline_id" class="ui-input mt-1 w-full">
                    </label>
                    <div class="flex flex-wrap items-end gap-4 text-sm">
                        <label class="inline-flex items-center gap-2">
                            <input v-model="edits[bot.slug].enabled" type="checkbox" class="rounded border-line">
                            {{ t('enabled') }}
                        </label>
                        <label class="inline-flex items-center gap-2">
                            <input v-model="edits[bot.slug].crm_enabled" type="checkbox" class="rounded border-line">
                            CRM
                        </label>
                        <button type="submit" class="ui-btn ui-btn-primary" :disabled="edits[bot.slug].processing">
                            {{ t('saveBot') }}
                        </button>
                    </div>
                </form>
            </div>
        </div>

        <div class="ui-panel mt-6 space-y-3 p-4">
            <h2 class="text-base font-semibold text-ink">{{ t('createBot') }}</h2>
            <p class="text-sm text-ink-muted">{{ t('createBotHint') }}</p>
            <form class="grid gap-3 md:grid-cols-2" @submit.prevent="submitCreate">
                <label class="block text-sm">
                    <span class="text-ink-muted">{{ t('botName') }}</span>
                    <input v-model="createForm.name" class="ui-input mt-1 w-full" required>
                </label>
                <label class="block text-sm">
                    <span class="text-ink-muted">slug</span>
                    <input v-model="createForm.slug" class="ui-input mt-1 w-full" placeholder="optional">
                </label>
                <label class="block text-sm">
                    <span class="text-ink-muted">Bitrix BOT_ID</span>
                    <input v-model="createForm.bitrix_bot_id" class="ui-input mt-1 w-full" required>
                </label>
                <label class="block text-sm">
                    <span class="text-ink-muted">Openline ID</span>
                    <input v-model="createForm.openline_id" class="ui-input mt-1 w-full">
                </label>
                <label class="block text-sm">
                    <span class="text-ink-muted">Portal</span>
                    <select v-model="createForm.portal_code" class="ui-input mt-1 w-full" required>
                        <option value="ae">AE — colife.ae</option>
                        <option value="hk">HK — colife.hk</option>
                        <option value="tr">TR</option>
                    </select>
                </label>
                <div class="flex flex-wrap items-center gap-4 text-sm md:col-span-2">
                    <label class="inline-flex items-center gap-2">
                        <input v-model="createForm.enabled" type="checkbox" class="rounded border-line">
                        {{ t('enabled') }}
                    </label>
                    <label class="inline-flex items-center gap-2">
                        <input v-model="createForm.crm_enabled" type="checkbox" class="rounded border-line">
                        CRM
                    </label>
                    <button type="submit" class="ui-btn ui-btn-primary" :disabled="createForm.processing">
                        {{ t('createBot') }}
                    </button>
                </div>
            </form>
        </div>
    </OlBotLayout>
</template>
