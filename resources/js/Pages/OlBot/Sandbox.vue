<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import OlBotLayout from './OlBotLayout.vue';
import BotSwitcher from './components/BotSwitcher.vue';
import ResponseAnalysisDrawer from './components/ResponseAnalysisDrawer.vue';
import { useOlBotI18n } from './composables/useOlBotI18n';
import { buildAnalysisSteps, hasAnalysis } from './utils/analysis';
import { formatSandboxBodyHtml } from './utils/formatSandboxBody';

const props = defineProps({
    currentBot: { type: Object, default: null },
    bots: { type: Array, default: () => [] },
    sessions: { type: Array, default: () => [] },
});

const { t } = useOlBotI18n();

const sessionId = ref(`s-${Date.now().toString(36)}`);
const selectedSessionId = ref('');
const input = ref('');
const busy = ref(false);
const waitingPause = ref(false);
const flushing = ref(false);
const pendingCount = ref(0);
const debounceMs = ref(30000);
const pauseLeftSec = ref(0);
const error = ref('');
/** @type {import('vue').Ref<Array<{ id: string, role: string, body: string, meta?: object|null, response_sec?: number|null }>>} */
const messages = ref([]);
/** @type {import('vue').Ref<Array<{ session_id: string, chat_id: string, started_at: string|null, messages_count: number, preview: string }>>} */
const sessionsList = ref([...(props.sessions || [])]);

const analysisOpen = ref(false);
const analysisSteps = ref([]);
const analysisTotalSec = ref(null);
const inputRef = ref(null);
/** @type {ReturnType<typeof setInterval>|null} */
let pullTimer = null;
/** @type {ReturnType<typeof setInterval>|null} */
let countdownTimer = null;
/** @type {number} */
let pauseDeadlineAt = 0;

const canSend = computed(() => Boolean(input.value.trim()) && Boolean(props.currentBot?.slug) && !busy.value);
const timerClock = computed(() => {
    const total = Math.max(0, Number(pauseLeftSec.value) || 0);
    const mm = String(Math.floor(total / 60)).padStart(2, '0');
    const ss = String(total % 60).padStart(2, '0');
    return `${mm}:${ss}`;
});
const timerCaption = computed(() => {
    if (!waitingPause.value) return '';
    if (flushing.value || pauseLeftSec.value <= 0) return t('sandboxThinking');
    if (pendingCount.value > 1) {
        return t('sandboxTimerPending').replace('{n}', String(pendingCount.value));
    }
    return t('sandboxTimerCaption');
});

const csrf = computed(() => {
    const el = document.querySelector('meta[name="csrf-token"]');
    return el ? String(el.getAttribute('content') || '') : '';
});

watch(
    () => props.sessions,
    (value) => {
        sessionsList.value = Array.isArray(value) ? [...value] : [];
    },
);

/**
 * @param {object} msg
 */
function openAnalysis(msg) {
    analysisSteps.value = buildAnalysisSteps(msg.meta, msg.body, msg.response_sec);
    analysisTotalSec.value = msg.response_sec == null ? null : Number(msg.response_sec);
    analysisOpen.value = true;
}

/**
 * @param {{ session_id: string, started_at: string|null, preview: string }} session
 * @returns {string}
 */
function sessionLabel(session) {
    const when = session.started_at
        ? new Date(session.started_at).toLocaleString()
        : session.session_id;
    const preview = String(session.preview || '').trim();
    return preview ? `${when} — ${preview}` : when;
}

/**
 * Refresh sandbox session list for the current bot.
 *
 * @returns {Promise<void>}
 */
async function refreshSessions() {
    try {
        const res = await fetch('/ol-bot/sandbox/sessions', {
            headers: {
                Accept: 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
            },
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.ok === false) {
            throw new Error(String(body.error || `HTTP ${res.status}`));
        }
        sessionsList.value = Array.isArray(body.sessions) ? body.sessions : [];
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
}

/**
 * Load a saved sandbox session into the chat panel.
 *
 * @returns {Promise<void>}
 */
async function loadSelectedSession() {
    const id = String(selectedSessionId.value || '').trim();
    if (!id) {
        return;
    }
    busy.value = true;
    error.value = '';
    try {
        const res = await fetch(`/ol-bot/sandbox/sessions/${encodeURIComponent(id)}`, {
            headers: {
                Accept: 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
            },
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.ok === false) {
            throw new Error(String(body.message || body.error || `HTTP ${res.status}`));
        }
        sessionId.value = String(body.session_id || id);
        messages.value = Array.isArray(body.messages) ? body.messages : [];
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        busy.value = false;
        focusComposer();
    }
}

/**
 * Stop debounce pull loop and countdown.
 */
function stopPull() {
    if (pullTimer) {
        clearInterval(pullTimer);
        pullTimer = null;
    }
    if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
    }
    pauseDeadlineAt = 0;
    pauseLeftSec.value = 0;
    flushing.value = false;
}

/**
 * Reset visible pause countdown from now (each new client message).
 *
 * @param {number} [ms]
 */
function resetPauseCountdown(ms) {
    const wait = Math.max(1000, Number(ms != null ? ms : debounceMs.value) || 30000);
    pauseDeadlineAt = Date.now() + wait;
    pauseLeftSec.value = Math.ceil(wait / 1000);
    flushing.value = false;
    if (!countdownTimer) {
        countdownTimer = setInterval(() => {
            if (!pauseDeadlineAt) {
                pauseLeftSec.value = 0;
                return;
            }
            const left = Math.max(0, Math.ceil((pauseDeadlineAt - Date.now()) / 1000));
            pauseLeftSec.value = left;
            if (left <= 0) {
                flushing.value = true;
            }
        }, 250);
    }
}

/**
 * Append assistant turns from sandbox pull queue.
 *
 * @param {Array<object>} turns
 */
function appendAssistantTurns(turns) {
    for (const turn of turns) {
        messages.value.push({
            id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            role: 'assistant',
            body: String(turn?.reply || ''),
            meta: turn?.meta || null,
            response_sec: turn?.response_sec ?? null,
        });
    }
}

/**
 * Poll completed debounce flushes while input stays free for more messages.
 *
 * @returns {Promise<void>}
 */
async function pullOnce() {
    if (!props.currentBot?.slug) return;
    try {
        const res = await fetch('/ol-bot/sandbox/pull', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-CSRF-TOKEN': csrf.value,
                'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({
                sessionId: sessionId.value,
                bot: props.currentBot.slug,
            }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.ok === false) return;
        pendingCount.value = Number(body.pending || 0);
        flushing.value = Boolean(body.flushing) || (pendingCount.value <= 0 && pauseLeftSec.value <= 0);
        if (body.debounce_ms != null) debounceMs.value = Number(body.debounce_ms) || debounceMs.value;
        const turns = Array.isArray(body.turns) ? body.turns : [];
        if (turns.length) {
            appendAssistantTurns(turns);
            selectedSessionId.value = sessionId.value;
            await refreshSessions();
        }
        if (!body.flushing && pendingCount.value <= 0) {
            waitingPause.value = false;
            stopPull();
        } else {
            waitingPause.value = true;
            if (pendingCount.value > 0 && pauseLeftSec.value <= 0 && !body.flushing) {
                resetPauseCountdown(debounceMs.value);
            }
        }
    } catch {
        // keep polling; transient errors are fine during pause
    }
}

/**
 * Start pull loop after a queued sandbox turn.
 */
function ensurePullLoop() {
    waitingPause.value = true;
    resetPauseCountdown(debounceMs.value);
    if (pullTimer) return;
    pullTimer = setInterval(() => {
        pullOnce();
    }, 1000);
    pullOnce();
}

/**
 * Skip remaining debounce wait and force the bot reply now.
 *
 * @returns {Promise<void>}
 */
async function flushNow() {
    if (!props.currentBot?.slug || !waitingPause.value || flushing.value) return;
    flushing.value = true;
    pauseLeftSec.value = 0;
    error.value = '';
    try {
        const res = await fetch('/ol-bot/sandbox/flush', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-CSRF-TOKEN': csrf.value,
                'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({
                sessionId: sessionId.value,
                bot: props.currentBot.slug,
            }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.ok === false) {
            error.value = String(body.message || body.error || `HTTP ${res.status}`);
            flushing.value = false;
            return;
        }
        ensurePullLoop();
        await pullOnce();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
        flushing.value = false;
    }
}

/**
 * Send user text to sandbox proxy (debounce on; multiple messages allowed).
 */
async function sendTurn() {
    const text = String(input.value || '').trim();
    if (!text || !props.currentBot?.slug) return;
    error.value = '';
    const userMsg = {
        id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        role: 'user',
        body: text,
        meta: null,
        response_sec: null,
    };
    messages.value.push(userMsg);
    input.value = '';
    focusComposer();
    try {
        const res = await fetch('/ol-bot/sandbox/turn', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-CSRF-TOKEN': csrf.value,
                'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({
                sessionId: sessionId.value,
                text,
                bot: props.currentBot.slug,
                debounce: true,
            }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.ok === false) {
            error.value = String(body.message || body.error || `HTTP ${res.status}`);
            const isGatewayTimeout = res.status === 504
                || /HTTP\s*504|gateway timeout|timed?\s*out/i.test(error.value);
            if (!isGatewayTimeout) {
                messages.value.push({
                    id: `e-${Date.now()}`,
                    role: 'system',
                    body: error.value,
                    meta: null,
                    response_sec: null,
                });
            }
            return;
        }
        if (body.queued) {
            pendingCount.value = Number(body.pending || pendingCount.value || 1);
            if (body.debounce_ms != null) debounceMs.value = Number(body.debounce_ms) || debounceMs.value;
            ensurePullLoop();
            resetPauseCountdown(debounceMs.value);
            return;
        }
        messages.value.push({
            id: `a-${Date.now()}`,
            role: 'assistant',
            body: String(body.reply || ''),
            meta: body.meta || null,
            response_sec: body.response_sec ?? null,
        });
        selectedSessionId.value = sessionId.value;
        await refreshSessions();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
}

/**
 * Start a new sandbox dialog (previous sessions stay in history).
 */
async function resetSession() {
    stopPull();
    waitingPause.value = false;
    pendingCount.value = 0;
    busy.value = true;
    error.value = '';
    try {
        const res = await fetch('/ol-bot/sandbox/reset', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-CSRF-TOKEN': csrf.value,
                'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({
                sessionId: sessionId.value,
                bot: props.currentBot?.slug,
            }),
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(String(body.message || body.error || `HTTP ${res.status}`));
        }
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
        busy.value = false;
        return;
    }
    sessionId.value = `s-${Date.now().toString(36)}`;
    selectedSessionId.value = '';
    messages.value = [];
    busy.value = false;
    focusComposer();
    await refreshSessions();
}

/**
 * Focus the composer so a test message can be typed immediately.
 *
 * @returns {void}
 */
function focusComposer() {
    nextTick(() => {
        inputRef.value?.focus?.();
    });
}

/**
 * @param {KeyboardEvent} event
 */
function onKeydown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendTurn();
    }
}

onMounted(() => {
    focusComposer();
});

onBeforeUnmount(() => {
    stopPull();
});

onBeforeUnmount(() => {
    stopPull();
});

/**
 * @param {string} role
 * @returns {string}
 */
function rowAlignClass(role) {
    if (role === 'user') {
        return 'justify-end';
    }
    if (role === 'system') {
        return 'justify-center';
    }
    return 'justify-start';
}

/**
 * @param {string} role
 * @returns {string}
 */
function columnAlignClass(role) {
    if (role === 'user') {
        return 'items-end';
    }
    if (role === 'system') {
        return 'items-center';
    }
    return 'items-start';
}

/**
 * @param {string} role
 * @returns {string}
 */
function bubbleClass(role) {
    if (role === 'user') {
        return 'rounded-2xl rounded-br-md bg-brand text-white';
    }
    if (role === 'assistant') {
        return 'rounded-2xl rounded-bl-md bg-white text-ink shadow-sm ring-1 ring-line dark:bg-surface dark:ring-line';
    }
    return 'rounded-full bg-black/[0.06] px-3 py-1 text-xs text-ink-muted dark:bg-white/[0.08]';
}
</script>

<template>
    <OlBotLayout
        :title="t('sandboxTitle')"
        active-key="ol-bot-sandbox"
        fill
    >
        <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
            <div class="flex shrink-0 flex-wrap items-center justify-between gap-3">
                <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <BotSwitcher
                        :bots="bots"
                        :current-bot="currentBot"
                        redirect="/ol-bot/sandbox"
                    />
                    <select
                        v-model="selectedSessionId"
                        class="ui-input max-w-full min-w-[14rem] flex-1 py-1.5 sm:max-w-md"
                        :disabled="busy"
                        @change="loadSelectedSession"
                    >
                        <option value="">{{ t('sandboxHistoryCurrent') }}</option>
                        <option
                            v-for="session in sessionsList"
                            :key="session.session_id"
                            :value="session.session_id"
                        >
                            {{ sessionLabel(session) }}
                        </option>
                    </select>
                </div>
                <button type="button" class="ui-btn ui-btn-secondary" :disabled="busy" @click="resetSession">
                    {{ t('sandboxReset') }}
                </button>
            </div>

            <div class="ui-panel flex min-h-0 flex-1 flex-col overflow-hidden p-0">
                <div class="ui-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto bg-canvas/70 px-3 py-4 dark:bg-canvas/40 sm:px-4">
                    <div v-if="!messages.length" class="ui-empty text-sm">{{ t('sandboxEmpty') }}</div>
                    <div
                        v-for="msg in messages"
                        :key="msg.id"
                        class="flex"
                        :class="rowAlignClass(msg.role)"
                    >
                        <div
                            class="flex max-w-[88%] flex-col gap-1 sm:max-w-[72%]"
                            :class="columnAlignClass(msg.role)"
                        >
                            <div
                                class="px-3.5 py-2 text-[13px] leading-relaxed sm:text-sm"
                                :class="bubbleClass(msg.role)"
                            >
                                <pre
                                    class="whitespace-pre-wrap font-sans"
                                    v-html="formatSandboxBodyHtml(msg.body)"
                                />
                            </div>
                            <div
                                v-if="msg.role !== 'system' && (msg.response_sec != null || (msg.role === 'assistant' && hasAnalysis(msg.meta)))"
                                class="flex items-center gap-2 px-1 text-[11px] text-ink-muted"
                            >
                                <span v-if="msg.response_sec != null">{{ msg.response_sec }}s</span>
                                <button
                                    v-if="msg.role === 'assistant' && hasAnalysis(msg.meta)"
                                    type="button"
                                    class="ui-link text-[11px]"
                                    @click="openAnalysis(msg)"
                                >{{ t('responseAnalysis') }}</button>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="shrink-0 border-t border-line bg-surface p-3">
                    <div
                        v-if="waitingPause"
                        class="mb-3 flex flex-wrap items-center gap-3 rounded-2xl border border-brand/25 bg-brand/10 px-4 py-3"
                    >
                        <div
                            class="min-w-[5.5rem] text-center font-mono text-3xl font-bold tabular-nums tracking-wider text-brand"
                        >
                            {{ flushing || pauseLeftSec <= 0 ? '…' : timerClock }}
                        </div>
                        <div class="min-w-0 flex-1 text-sm">
                            <div class="font-semibold text-ink">{{ timerCaption }}</div>
                            <div class="text-xs text-ink-muted">{{ t('sandboxTimerHint') }}</div>
                        </div>
                        <button
                            v-if="!flushing && pauseLeftSec > 0"
                            type="button"
                            class="ui-btn ui-btn-primary shrink-0 !px-3 !py-1.5 !text-sm"
                            @click="flushNow"
                        >{{ t('sandboxFlushNow') }}</button>
                    </div>
                    <p v-if="error" class="mb-2 text-xs text-red-600">{{ error }}</p>
                    <div class="relative">
                        <textarea
                            ref="inputRef"
                            v-model="input"
                            rows="2"
                            class="ui-input w-full !pr-14"
                            :placeholder="t('sandboxPlaceholder')"
                            :disabled="busy"
                            @keydown="onKeydown"
                        />
                        <button
                            type="button"
                            class="ui-btn ui-btn-primary absolute right-2 bottom-2 !px-2.5 !py-2"
                            :disabled="!canSend"
                            :aria-label="t('sandboxSend')"
                            @click="sendTurn"
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="h-4 w-4" fill="currentColor" aria-hidden="true">
                                <path d="M3.4 20.6 21 12 3.4 3.4l-.1 6.7L15 12 3.3 13.9l.1 6.7Z" />
                            </svg>
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <ResponseAnalysisDrawer
            :open="analysisOpen"
            :title="t('responseAnalysis')"
            :steps="analysisSteps"
            :total-sec="analysisTotalSec"
            @close="analysisOpen = false"
        />
    </OlBotLayout>
</template>

<style scoped>
:deep(.ol-sandbox-link) {
    color: #2563eb;
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 2px;
    word-break: break-all;
}
:deep(.ol-sandbox-link:hover) {
    color: #1d4ed8;
}
.dark :deep(.ol-sandbox-link) {
    color: #60a5fa;
}
.dark :deep(.ol-sandbox-link:hover) {
    color: #93c5fd;
}
</style>
