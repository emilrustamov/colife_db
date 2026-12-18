<script setup>
import { router, useForm, usePage } from '@inertiajs/vue3';
import { computed, nextTick, ref, watch } from 'vue';
import { useOlBotI18n } from '../../composables/useOlBotI18n';
import { filterTemplateMentions, linkifyInstructionHtml } from './extractTemplateRefs.js';

const props = defineProps({
    templateKey: { type: String, required: true },
    kind: { type: String, default: 'instruction' },
    body: { type: String, default: '' },
    scope: { type: String, default: 'main' },
});

const page = usePage();
const canEdit = computed(() => page.props.auth?.user?.can?.editOlBotTemplates === true);
const { t } = useOlBotI18n();

const form = useForm({
    template_key: props.templateKey,
    kind: props.kind,
    body: props.body,
    note: '',
    scope: props.scope,
});

const editorEl = ref(null);
const focused = ref(false);
const isInstruction = computed(() => props.kind !== 'tool');

const mentionOpen = ref(false);
const mentionQuery = ref('');
const mentionStart = ref(-1);
const mentionIndex = ref(0);
const mentionStyle = ref({ top: '0px', left: '0px' });
const mentionItems = computed(() => filterTemplateMentions(mentionQuery.value));

/**
 * Place the @-menu near the caret (editor is tall — flow position is off-screen).
 *
 * @returns {void}
 */
const placeMentionMenu = () => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) {
        return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const menuWidth = 360;
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - menuWidth - 12);
    const top = Math.min(rect.bottom + 6, window.innerHeight - 220);
    mentionStyle.value = {
        top: `${Math.max(8, top)}px`,
        left: `${left}px`,
    };
};

/**
 * @returns {string}
 */
const readPlainBody = () => {
    if (!editorEl.value) {
        return form.body || '';
    }
    return editorEl.value.innerText.replace(/\u00a0/g, ' ');
};

/**
 * @param {HTMLElement} el
 * @returns {number}
 */
const getCaretOffset = (el) => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) {
        return 0;
    }
    const range = sel.getRangeAt(0).cloneRange();
    const pre = range.cloneRange();
    pre.selectNodeContents(el);
    pre.setEnd(range.endContainer, range.endOffset);
    return pre.toString().length;
};

/**
 * @param {HTMLElement} el
 * @param {number} offset
 * @returns {void}
 */
const setCaretOffset = (el, offset) => {
    const sel = window.getSelection();
    if (!sel) {
        return;
    }
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let remaining = Math.max(0, offset);
    /** @type {Node|null} */
    let node = walker.nextNode();
    while (node) {
        const len = node.textContent?.length || 0;
        if (remaining <= len) {
            const range = document.createRange();
            range.setStart(node, remaining);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            return;
        }
        remaining -= len;
        node = walker.nextNode();
    }
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
};

/**
 * @returns {void}
 */
const renderLinked = () => {
    if (!editorEl.value || !isInstruction.value) {
        return;
    }
    editorEl.value.innerHTML = linkifyInstructionHtml(form.body) || '<br>';
};

/**
 * @returns {void}
 */
const syncMentionFromCaret = () => {
    if (!editorEl.value || !canEdit.value) {
        mentionOpen.value = false;
        return;
    }
    const text = readPlainBody();
    const caret = getCaretOffset(editorEl.value);
    const before = text.slice(0, caret);
    const atIndex = before.lastIndexOf('@');
    if (atIndex < 0) {
        mentionOpen.value = false;
        mentionQuery.value = '';
        mentionStart.value = -1;
        return;
    }
    const prev = atIndex === 0 ? '' : before[atIndex - 1];
    if (prev && !/[\s(\[{«"'`]/.test(prev)) {
        mentionOpen.value = false;
        return;
    }
    const query = before.slice(atIndex + 1);
    if (/[^a-z0-9_:#.]/i.test(query)) {
        mentionOpen.value = false;
        return;
    }
    mentionOpen.value = true;
    mentionQuery.value = query;
    mentionStart.value = atIndex;
    mentionIndex.value = 0;
    nextTick(() => placeMentionMenu());
};

/**
 * @param {{ insert: string }} item
 * @returns {void}
 */
const applyMention = async (item) => {
    if (!editorEl.value || mentionStart.value < 0) {
        return;
    }
    const text = readPlainBody();
    const caret = getCaretOffset(editorEl.value);
    const start = mentionStart.value;
    const next = `${text.slice(0, start)}${item.insert}${text.slice(caret)}`;
    const nextCaret = start + item.insert.length;
    form.body = next;
    mentionOpen.value = false;
    mentionQuery.value = '';
    mentionStart.value = -1;
    renderLinked();
    await nextTick();
    editorEl.value.focus();
    setCaretOffset(editorEl.value, nextCaret);
    focused.value = true;
};

watch(
    () => [props.templateKey, props.kind, props.body, props.scope],
    async () => {
        form.template_key = props.templateKey;
        form.kind = props.kind;
        form.body = props.body || '';
        form.note = '';
        form.scope = props.scope;
        focused.value = false;
        mentionOpen.value = false;
        await nextTick();
        renderLinked();
    },
);

/**
 * @param {MouseEvent} event
 * @returns {void}
 */
const onEditorMouseDown = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
        return;
    }
    const anchor = target.closest('a[data-ol-ref]');
    if (!anchor) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    const href = anchor.getAttribute('href');
    if (href) {
        router.visit(href);
    }
};

/**
 * @returns {void}
 */
const onEditorFocus = () => {
    focused.value = true;
};

/**
 * @returns {void}
 */
const onEditorInput = () => {
    form.body = readPlainBody();
    syncMentionFromCaret();
};

/**
 * @param {KeyboardEvent} event
 * @returns {void}
 */
const onEditorKeyDown = (event) => {
    if (!mentionOpen.value || !mentionItems.value.length) {
        return;
    }
    if (event.key === 'ArrowDown') {
        event.preventDefault();
        mentionIndex.value = (mentionIndex.value + 1) % mentionItems.value.length;
        return;
    }
    if (event.key === 'ArrowUp') {
        event.preventDefault();
        mentionIndex.value = (mentionIndex.value - 1 + mentionItems.value.length) % mentionItems.value.length;
        return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        applyMention(mentionItems.value[mentionIndex.value]);
        return;
    }
    if (event.key === 'Escape') {
        event.preventDefault();
        mentionOpen.value = false;
    }
};

/**
 * @returns {void}
 */
const onEditorBlur = () => {
    window.setTimeout(() => {
        if (document.activeElement?.closest?.('[data-mention-menu]')) {
            return;
        }
        mentionOpen.value = false;
        form.body = readPlainBody();
        focused.value = false;
        renderLinked();
    }, 120);
};

/**
 * @returns {void}
 */
const save = () => {
    if (!canEdit.value) {
        return;
    }

    if (editorEl.value && isInstruction.value) {
        form.body = readPlainBody();
    }

    form.post('/ol-bot/templates');
};

watch(
    editorEl,
    async (el) => {
        if (el && isInstruction.value) {
            await nextTick();
            renderLinked();
        }
    },
);
</script>

<template>
    <form class="ui-panel space-y-3 p-4" @submit.prevent="save">
        <div class="grid gap-3 md:grid-cols-2">
            <div>
                <label class="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-ink-muted">{{ t('key') }}</label>
                <input v-model="form.template_key" class="ui-input" required readonly>
            </div>
            <div>
                <label class="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-ink-muted">{{ t('note') }}</label>
                <input v-model="form.note" class="ui-input" :placeholder="t('notePlaceholder')" :disabled="!canEdit">
            </div>
        </div>
        <div class="relative">
            <label class="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-ink-muted">
                {{ kind === 'tool' ? t('schemaJson') : t('instruction') }}
            </label>
            <p v-if="isInstruction && canEdit" class="mb-1.5 text-[11px] text-ink-muted">
                {{ t('refsMentionHint') }}
            </p>
            <textarea
                v-if="!isInstruction"
                v-model="form.body"
                rows="18"
                class="ui-input font-mono text-xs leading-5"
                required
                :readonly="!canEdit"
            />
            <div
                v-else
                ref="editorEl"
                class="ui-input min-h-[28rem] cursor-text whitespace-pre-wrap break-words font-mono text-xs leading-5 outline-none [&_a[data-ol-ref]]:cursor-pointer"
                :contenteditable="canEdit ? 'true' : 'false'"
                role="textbox"
                aria-multiline="true"
                @mousedown="onEditorMouseDown"
                @focus="onEditorFocus"
                @input="onEditorInput"
                @keydown="onEditorKeyDown"
                @blur="onEditorBlur"
            />
            <div
                v-if="mentionOpen && mentionItems.length"
                data-mention-menu
                class="fixed z-50 max-h-56 w-[min(22.5rem,calc(100vw-1.5rem))] overflow-auto rounded-xl border border-ink-muted/20 bg-white p-1 shadow-lg dark:border-ink-muted/30 dark:bg-zinc-900"
                :style="mentionStyle"
                @mousedown.prevent
            >
                <button
                    v-for="(item, idx) in mentionItems"
                    :key="item.id"
                    type="button"
                    class="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11px]"
                    :class="idx === mentionIndex ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300' : 'text-ink hover:bg-ink-muted/10'"
                    @mousedown.prevent="applyMention(item)"
                >
                    <span>{{ item.label }}</span>
                    <span class="text-[10px] uppercase tracking-wide text-ink-muted">{{ item.group }}</span>
                </button>
            </div>
        </div>
        <div v-if="canEdit" class="flex justify-end">
            <button type="submit" class="ui-btn ui-btn-primary !px-4 !py-2 !text-sm" :disabled="form.processing">
                {{ t('saveVersion') }}
            </button>
        </div>
    </form>
</template>
