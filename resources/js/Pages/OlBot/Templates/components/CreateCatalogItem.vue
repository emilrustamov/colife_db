<script setup>
import { computed } from 'vue';
import { useForm, usePage } from '@inertiajs/vue3';
import { useOlBotI18n } from '../../composables/useOlBotI18n';

const props = defineProps({
    type: { type: String, required: true },
});

const page = usePage();
const canEdit = computed(() => page.props.auth?.user?.can?.editOlBotTemplates === true);
const { t } = useOlBotI18n();

const form = useForm({
    type: props.type,
    name: '',
    body: '',
});

/**
 * @returns {string}
 */
const titleKey = computed(() => {
    if (props.type === 'scenario') return 'createScenario';
    if (props.type === 'skill') return 'createSkill';
    return 'createTool';
});

/**
 * @returns {string}
 */
const hintKey = computed(() => {
    if (props.type === 'scenario') return 'createScenarioHint';
    if (props.type === 'skill') return 'createSkillHint';
    return 'createToolHint';
});

/**
 * @returns {void}
 */
const submit = () => {
    if (!canEdit.value) {
        return;
    }
    form.type = props.type;
    form.post('/ol-bot/templates/create', {
        preserveScroll: true,
        onSuccess: () => {
            form.reset('name', 'body');
            form.type = props.type;
        },
    });
};
</script>

<template>
    <div v-if="canEdit" class="ui-panel mt-4 space-y-3 p-4">
        <div>
            <h3 class="text-sm font-semibold text-ink">{{ t(titleKey) }}</h3>
            <p class="ui-muted mt-1 text-xs">{{ t(hintKey) }}</p>
        </div>
        <form class="flex flex-col gap-3 sm:flex-row sm:items-end" @submit.prevent="submit">
            <label class="block min-w-0 flex-1 text-sm">
                <span class="text-ink-muted">{{ t('key') }}</span>
                <input
                    v-model="form.name"
                    class="ui-input mt-1 w-full font-mono text-sm"
                    required
                    pattern="[a-z][a-z0-9_]*"
                    maxlength="64"
                    :placeholder="t('keyPlaceholder')"
                >
            </label>
            <button type="submit" class="ui-btn ui-btn-primary !px-4 !py-2 !text-sm" :disabled="form.processing">
                {{ t(titleKey) }}
            </button>
        </form>
        <p v-if="form.errors.name" class="text-sm text-rose-600">{{ form.errors.name }}</p>
    </div>
</template>
