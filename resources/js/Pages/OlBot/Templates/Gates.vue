<script setup>
import { computed } from 'vue';
import { usePage } from '@inertiajs/vue3';
import OlBotLayout from '../OlBotLayout.vue';
import BotSwitcher from '../components/BotSwitcher.vue';
import { useOlBotI18n } from '../composables/useOlBotI18n';
import InstructionEditor from './components/InstructionEditor.vue';
import TemplatesSubnav from './components/TemplatesSubnav.vue';
import VersionHistory from './components/VersionHistory.vue';

const props = defineProps({
    scope: { type: Object, required: true },
    history: { type: Array, default: () => [] },
    currentBot: { type: Object, default: null },
    bots: { type: Array, default: () => [] },
});

const page = usePage();
const { t } = useOlBotI18n();

const keyHistory = computed(() =>
    props.history.filter((item) => item.template_key === props.scope.template_key),
);
</script>

<template>
    <OlBotLayout
        :title="t('gatesTitle')"
        :subtitle="t('gatesSubtitle')"
        active-key="ol-bot-templates"
    >
        <div v-if="page.props.flash?.status" class="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-emerald-200">
            {{ page.props.flash.status }}
        </div>

        <div class="mb-3">
            <BotSwitcher :bots="bots" :current-bot="currentBot" redirect="/ol-bot/templates/gates" />
        </div>
        <TemplatesSubnav section="gates" />

        <div
            class="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100"
        >
            {{ t('gatesSourceHint') }}
        </div>

        <div>
            <h2 class="text-base font-semibold text-ink">{{ t('navGates') }}</h2>
            <p class="ui-muted mt-1 text-sm">{{ t('gatesEditorHint') }}</p>
        </div>

        <InstructionEditor
            :template-key="scope.template_key"
            kind="instruction"
            :body="scope.version?.body || ''"
            :scope="scope.scope_key"
        />

        <VersionHistory :items="keyHistory" :scope="scope.scope_key" />
    </OlBotLayout>
</template>
