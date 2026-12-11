<script setup>
import { Link, router } from '@inertiajs/vue3';
import { computed, ref, watch } from 'vue';
import OlBotLayout from './OlBotLayout.vue';
import BotSwitcher from './components/BotSwitcher.vue';
import { useOlBotI18n } from './composables/useOlBotI18n';
import { formatCredits } from './utils/credits';


const props = defineProps({
    tab: { type: String, default: 'chats' },
    q: { type: String, default: null },
    page: { type: Number, default: 1 },
    period: { type: String, default: 'day' },
    chats: { type: Array, default: () => [] },
    total: { type: Number, default: 0 },
    weekly: { type: Array, default: () => [] },
    apartments: { type: Array, default: () => [] },
    apartmentsTotal: { type: Number, default: 0 },
    catalogSyncedAt: { type: String, default: null },
    catalogCount: { type: Number, default: 0 },
    quotaReport: { type: Object, default: null },
    localUsage: { type: Object, default: null },
    currentBot: { type: Object, default: null },
    bots: { type: Array, default: () => [] },
});

const { t, formatDateTime } = useOlBotI18n();
const search = ref(props.q || '');
const activeKey = computed(() => {
    if (props.tab === 'catalog') {
        return 'ol-bot-catalog';
    }
    if (props.tab === 'weekly') {
        return 'ol-bot-weekly';
    }
    if (props.tab === 'quota') {
        return 'ol-bot-quota';
    }
    return 'ol-bot-analytics';
});

watch(() => props.q, (value) => {
    search.value = value || '';
});

const pageTitle = computed(() => {
    if (props.tab === 'catalog') {
        return t('catalogTab');
    }
    if (props.tab === 'weekly') {
        return t('weeklySummary');
    }
    if (props.tab === 'quota') {
        return t('quotaTab');
    }
    return t('analyticsTitle');
});

const subtitle = computed(() => {
    if (props.tab === 'quota') {
        return t('quotaSubtitle');
    }
    if (props.tab === 'catalog') {
        const base = `${t('catalogSnapshot')}: ${props.catalogCount}`;
        if (props.catalogSyncedAt) {
            return `${base} · ${t('catalogSynced')} ${formatDateTime(props.catalogSyncedAt)}`;
        }
        return base;
    }
    return '';
});

const switcherRedirect = computed(() => {
    if (props.tab === 'chats') {
        return '/ol-bot/analytics';
    }
    if (props.tab === 'quota') {
        return `/ol-bot/analytics?tab=quota&period=${props.period || 'day'}`;
    }
    return `/ol-bot/analytics?tab=${props.tab}`;
});

/**
 * @param {string} period
 * @returns {void}
 */
const goPeriod = (period) => {
    router.get('/ol-bot/analytics', {
        tab: 'quota',
        period,
    }, { preserveState: true });
};

const submitSearch = () => {
    router.get('/ol-bot/analytics', {
        tab: props.tab === 'catalog' ? 'catalog' : 'chats',
        q: search.value || undefined,
    }, { preserveState: true });
};

/**
 * @param {number} delta
 * @returns {void}
 */
const nextPage = (delta) => {
    const page = Math.max(1, props.page + delta);
    router.get('/ol-bot/analytics', {
        tab: props.tab,
        q: search.value || undefined,
        page,
    }, { preserveState: true });
};

/**
 * @param {number|null|undefined} value
 * @returns {string}
 */
const fmtSec = (value) => (value == null ? '—' : `${value}s`);

/**
 * @returns {string}
 */
const catalogCurrency = () => {
    const code = String(props.currentBot?.portal_code || '').toLowerCase();
    if (code === 'hk') {
        return 'HKD';
    }
    return 'AED';
};

/**
 * @param {{ price?: number|null, price_unit?: string|null, price_variants_json?: Array<{period?: string, price?: string|number}>|null }} row
 * @returns {string}
 */
const fmtPrice = (row) => {
    const currency = catalogCurrency();
    const variants = Array.isArray(row.price_variants_json) ? row.price_variants_json : [];
    if (variants.length) {
        return variants
            .map((v) => {
                const price = Number(v.price);
                const period = String(v.period || '').trim();
                if (!Number.isFinite(price)) {
                    return null;
                }
                return period
                    ? `${price.toLocaleString()} ${currency} / ${period}`
                    : `${price.toLocaleString()} ${currency}`;
            })
            .filter(Boolean)
            .join(' · ') || '—';
    }
    if (row.price == null) {
        return '—';
    }
    const unit = row.price_unit ? ` / ${row.price_unit}` : '';
    return `${Number(row.price).toLocaleString()} ${currency}${unit}`;
};

const listTotal = computed(() => (props.tab === 'catalog' ? props.apartmentsTotal : props.total));

/**
 * @param {number|null|undefined} value
 * @returns {string}
 */
const fmtNum = (value) => {
    if (value == null || !Number.isFinite(Number(value))) {
        return '—';
    }
    return Number(value).toLocaleString();
};

/**
 * @param {number|null|undefined} value
 * @returns {string}
 */
const fmtUsd = (value) => {
    if (value == null || !Number.isFinite(Number(value))) {
        return '—';
    }
    return `$${Number(value).toFixed(2)}`;
};

const usage = computed(() => props.quotaReport?.usage || null);
const quota = computed(() => props.quotaReport?.quota || null);
</script>

<template>
    <OlBotLayout
        :title="pageTitle"
        :subtitle="subtitle"
        :active-key="activeKey"
    >
        <div v-if="tab === 'chats'" class="space-y-3">
            <div class="flex flex-wrap items-center gap-2">
                <BotSwitcher :bots="bots" :current-bot="currentBot" :redirect="switcherRedirect" />
                <form class="flex min-w-0 flex-1 flex-wrap items-center gap-2" @submit.prevent="submitSearch">
                    <div class="relative min-w-[12rem] flex-1">
                        <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.75"
                            class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
                            aria-hidden="true"
                        >
                            <circle cx="11" cy="11" r="7" />
                            <path stroke-linecap="round" d="m20 20-3-3" />
                        </svg>
                        <input
                            v-model="search"
                            class="ui-input !pl-9"
                            placeholder="chat / dialog / deal / tag / reason"
                        >
                    </div>
                    <button type="submit" class="ui-btn ui-btn-primary">{{ t('search') }}</button>
                </form>
            </div>

            <div class="ui-panel ui-scroll overflow-x-auto">
                <table class="min-w-full text-left text-sm">
                    <thead class="bg-surface-muted text-xs uppercase tracking-wide text-ink-muted">
                        <tr>
                            <th class="px-3 py-2.5">Chat</th>
                            <th class="px-3 py-2.5">Msgs</th>
                            <th class="px-3 py-2.5">Duration</th>
                            <th class="px-3 py-2.5">1st</th>
                            <th class="px-3 py-2.5">Avg</th>
                            <th class="px-3 py-2.5">Max</th>
                            <th class="px-3 py-2.5">Esc</th>
                            <th class="px-3 py-2.5">Reason</th>
                            <th class="px-3 py-2.5">Credits</th>
                            <th class="px-3 py-2.5">Tags</th>
                            <th class="px-3 py-2.5">Analysis</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr
                            v-for="chat in chats"
                            :key="chat.id"
                            class="border-t border-line transition hover:bg-surface-muted/60"
                        >
                            <td class="px-3 py-2.5">
                                <Link :href="`/ol-bot/analytics/chats/${chat.chat_id}`" class="ui-link">{{ chat.chat_id }}</Link>
                                <div class="text-[11px] text-ink-muted">{{ formatDateTime(chat.started_at) }}</div>
                                <div class="mt-1 flex flex-wrap gap-2 text-[11px]">
                                    <a
                                        v-if="chat.open_line_url"
                                        :href="chat.open_line_url"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="ui-link"
                                        @click.stop
                                    >OL</a>
                                    <a
                                        v-if="chat.deal_url"
                                        :href="chat.deal_url"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="ui-link"
                                        @click.stop
                                    >Deal {{ chat.deal_id }}</a>
                                </div>
                            </td>
                            <td class="px-3 py-2.5 text-ink">{{ chat.messages_count }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ fmtSec(chat.duration_sec) }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ fmtSec(chat.first_response_sec) }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ fmtSec(chat.avg_response_sec) }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ fmtSec(chat.max_response_sec) }}</td>
                            <td class="px-3 py-2.5">
                                <span
                                    v-if="chat.escalated"
                                    class="ui-chip bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300"
                                >yes</span>
                                <span v-else class="text-ink-muted">—</span>
                            </td>
                            <td class="px-3 py-2.5">
                                <div class="text-ink">{{ chat.escalate_reason || '—' }}</div>
                                <div class="text-[11px] text-ink-muted">{{ chat.escalate_bucket || '' }}</div>
                            </td>
                            <td class="px-3 py-2.5 text-ink whitespace-nowrap">{{ formatCredits(chat.credits) }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ chat.tags || chat.category || '—' }}</td>
                            <td class="px-3 py-2.5">
                                <Link
                                    :href="`/ol-bot/analytics/chats/${chat.chat_id}?analysis=1`"
                                    class="ui-link text-xs"
                                    @click.stop
                                >{{ t('responseAnalysis') }}</Link>
                            </td>
                        </tr>
                        <tr v-if="chats.length === 0">
                            <td colspan="11" class="px-3 py-10 text-center text-sm text-ink-muted">No chats</td>
                        </tr>
                    </tbody>
                </table>
            </div>
            <div class="flex items-center gap-3 text-sm text-ink-muted">
                <button type="button" class="ui-btn ui-btn-secondary" :disabled="page <= 1" @click="nextPage(-1)">{{ t('prev') }}</button>
                <span>{{ t('pageLabel') }} {{ page }} · {{ total }}</span>
                <button type="button" class="ui-btn ui-btn-secondary" :disabled="page * 50 >= total" @click="nextPage(1)">{{ t('next') }}</button>
            </div>
        </div>

        <div v-else-if="tab === 'weekly'" class="space-y-3">
            <div class="flex flex-wrap items-center gap-2">
                <BotSwitcher :bots="bots" :current-bot="currentBot" :redirect="switcherRedirect" />
            </div>
            <div class="ui-panel ui-scroll overflow-x-auto">
                <table class="min-w-full text-left text-sm">
                    <thead class="bg-surface-muted text-xs uppercase tracking-wide text-ink-muted">
                        <tr>
                            <th class="px-3 py-2.5">Week</th>
                            <th class="px-3 py-2.5">Chats</th>
                            <th class="px-3 py-2.5">Msgs</th>
                            <th class="px-3 py-2.5">Avg dur</th>
                            <th class="px-3 py-2.5">Avg 1st</th>
                            <th class="px-3 py-2.5">Esc %</th>
                            <th class="px-3 py-2.5">Unknown</th>
                            <th class="px-3 py-2.5">User req</th>
                            <th class="px-3 py-2.5">Rule</th>
                            <th class="px-3 py-2.5">Credits</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr
                            v-for="row in weekly"
                            :key="row.week_start"
                            class="border-t border-line transition hover:bg-surface-muted/60"
                        >
                            <td class="px-3 py-2.5 text-ink">{{ formatDateTime(row.week_start) }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ row.chats }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ row.messages }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ fmtSec(row.avg_duration_sec) }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ fmtSec(row.avg_first_response_sec) }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ row.escalated_pct }}%</td>
                            <td class="px-3 py-2.5 text-ink">{{ row.escalate_unknown }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ row.escalate_user_requested }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ row.escalate_rule }}</td>
                            <td class="px-3 py-2.5 text-ink whitespace-nowrap">{{ formatCredits(row.credits) }}</td>
                        </tr>
                        <tr v-if="weekly.length === 0">
                            <td colspan="10" class="px-3 py-10 text-center text-sm text-ink-muted">No weekly data</td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>

        <div v-else-if="tab === 'catalog'" class="space-y-3">
            <div class="flex flex-wrap items-center gap-2">
                <BotSwitcher :bots="bots" :current-bot="currentBot" :redirect="switcherRedirect" />
                <form class="flex min-w-0 flex-1 flex-wrap items-center gap-2" @submit.prevent="submitSearch">
                    <div class="relative min-w-[12rem] flex-1">
                        <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.75"
                            class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
                            aria-hidden="true"
                        >
                            <circle cx="11" cy="11" r="7" />
                            <path stroke-linecap="round" d="m20 20-3-3" />
                        </svg>
                        <input
                            v-model="search"
                            class="ui-input !pl-9"
                            :placeholder="t('catalogSearchPlaceholder')"
                        >
                    </div>
                    <button type="submit" class="ui-btn ui-btn-primary">{{ t('search') }}</button>
                </form>
            </div>

            <div class="ui-panel ui-scroll overflow-x-auto">
                <table class="min-w-full text-left text-sm">
                    <thead class="bg-surface-muted text-xs uppercase tracking-wide text-ink-muted">
                        <tr>
                            <th class="px-3 py-2.5">{{ t('colTitle') }}</th>
                            <th class="px-3 py-2.5">{{ t('colArea') }}</th>
                            <th class="px-3 py-2.5">{{ t('colType') }}</th>
                            <th class="px-3 py-2.5">{{ t('colPrice') }}</th>
                            <th class="px-3 py-2.5">{{ t('colAvailable') }}</th>
                            <th class="px-3 py-2.5">{{ t('colCategory') }}</th>
                            <th class="px-3 py-2.5">{{ t('colRent') }}</th>
                            <th class="px-3 py-2.5">{{ t('colUnit') }}</th>
                            <th class="px-3 py-2.5">{{ t('colLink') }}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr
                            v-for="item in apartments"
                            :key="item.id"
                            class="border-t border-line transition hover:bg-surface-muted/60"
                        >
                            <td class="px-3 py-2.5">
                                <div class="font-medium text-ink">{{ item.title || '—' }}</div>
                                <div class="text-[11px] text-ink-muted">{{ item.uid }}</div>
                            </td>
                            <td class="px-3 py-2.5 text-ink">{{ item.area || '—' }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ item.type || '—' }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ fmtPrice(item) }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ item.available_from || '—' }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ item.category || '—' }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ item.rent_type || '—' }}</td>
                            <td class="px-3 py-2.5 text-ink">{{ item.unit_number || item.sku || '—' }}</td>
                            <td class="px-3 py-2.5">
                                <a
                                    v-if="item.link"
                                    :href="item.link"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    class="ui-link"
                                >{{ String(currentBot?.portal_code || 'link').toUpperCase() }}</a>
                                <span v-else class="text-ink-muted">—</span>
                            </td>
                        </tr>
                        <tr v-if="apartments.length === 0">
                            <td colspan="9" class="px-3 py-10 text-center text-sm text-ink-muted">{{ t('catalogEmpty') }}</td>
                        </tr>
                    </tbody>
                </table>
            </div>
            <div class="flex items-center gap-3 text-sm text-ink-muted">
                <button type="button" class="ui-btn ui-btn-secondary" :disabled="page <= 1" @click="nextPage(-1)">{{ t('prev') }}</button>
                <span>{{ t('pageLabel') }} {{ page }} · {{ listTotal }}</span>
                <button type="button" class="ui-btn ui-btn-secondary" :disabled="page * 50 >= listTotal" @click="nextPage(1)">{{ t('next') }}</button>
            </div>
        </div>

        <div v-else-if="tab === 'quota'" class="space-y-4">
            <div class="flex flex-wrap items-center gap-2">
                <BotSwitcher :bots="bots" :current-bot="currentBot" :redirect="switcherRedirect" />
                <div class="flex flex-wrap gap-1.5">
                    <button
                        type="button"
                        class="ui-btn"
                        :class="period === 'day' ? 'ui-btn-primary' : 'ui-btn-secondary'"
                        @click="goPeriod('day')"
                    >
                        {{ t('periodDay') }}
                    </button>
                    <button
                        type="button"
                        class="ui-btn"
                        :class="period === 'week' ? 'ui-btn-primary' : 'ui-btn-secondary'"
                        @click="goPeriod('week')"
                    >
                        {{ t('periodWeek') }}
                    </button>
                    <button
                        type="button"
                        class="ui-btn"
                        :class="period === 'month' ? 'ui-btn-primary' : 'ui-btn-secondary'"
                        @click="goPeriod('month')"
                    >
                        {{ t('periodMonth') }}
                    </button>
                </div>
            </div>

            <div v-if="!quotaReport?.ok" class="ui-panel p-4 text-sm text-ink-muted">
                {{ t('quotaLoadError') }}: {{ quotaReport?.error || 'unknown' }}
            </div>

            <template v-else>
                <div class="ui-panel flex flex-wrap items-center justify-between gap-3 p-4">
                    <div>
                        <div class="text-xs uppercase tracking-wide text-ink-muted">{{ t('quotaActiveModel') }}</div>
                        <div class="mt-1 text-base font-semibold text-ink">{{ quotaReport?.model || '—' }}</div>
                    </div>
                    <Link href="/ol-bot/templates/main" class="ui-btn ui-btn-secondary text-xs">
                        {{ t('aiModel') }}
                    </Link>
                </div>

                <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <div class="ui-panel p-4">
                        <div class="text-xs uppercase tracking-wide text-ink-muted">{{ t('quotaLeftMonth') }}</div>
                        <div class="mt-1 text-2xl font-semibold text-ink">{{ quota?.pctLeft ?? '—' }}%</div>
                        <div class="mt-1 text-xs text-ink-muted">
                            {{ t('quotaUsed') }} {{ quota?.pctUsed ?? '—' }}%
                            <span v-if="quota?.exhausted" class="text-rose-600"> · exhausted</span>
                        </div>
                        <div class="mt-1 text-[11px] text-ink-muted">
                            reset {{ formatDateTime(quota?.resetAt) }}
                        </div>
                    </div>
                    <div class="ui-panel p-4">
                        <div class="text-xs uppercase tracking-wide text-ink-muted">{{ t('quotaSpentPeriod') }}</div>
                        <div class="mt-1 text-2xl font-semibold text-ink">{{ fmtNum(usage?.totalTokens) }}</div>
                        <div class="mt-1 text-xs text-ink-muted">
                            {{ fmtNum(usage?.calls) }} {{ t('quotaCalls') }} · {{ formatCredits(usage?.credits, { model: quotaReport?.model, free: usage?.free }) }}
                        </div>
                        <div class="mt-1 text-[11px] text-ink-muted">
                            {{ usage?.free ? t('quotaFree') : t('quotaPaid') }} · {{ t('quotaFact') }} {{ fmtUsd(usage?.costUsd) }}
                            · {{ t('quotaIfPaid') }} {{ fmtUsd(usage?.paidEstimateUsd) }}
                        </div>
                    </div>
                    <div class="ui-panel p-4">
                        <div class="text-xs uppercase tracking-wide text-ink-muted">{{ t('quotaDayWindow') }}</div>
                        <div class="mt-1 text-2xl font-semibold text-ink">{{ quota?.dayPctLeft ?? '—' }}%</div>
                        <div class="mt-1 text-xs text-ink-muted">{{ t('quotaUsed') }} {{ quota?.dayPctUsed ?? '—' }}%</div>
                        <div class="mt-1 text-[11px] text-ink-muted">reset {{ formatDateTime(quota?.dayResetAt) }}</div>
                    </div>
                    <div class="ui-panel p-4">
                        <div class="text-xs uppercase tracking-wide text-ink-muted">{{ t('quotaWeekWindow') }}</div>
                        <div class="mt-1 text-2xl font-semibold text-ink">{{ quota?.weekPctLeft ?? '—' }}%</div>
                        <div class="mt-1 text-xs text-ink-muted">{{ t('quotaUsed') }} {{ quota?.weekPctUsed ?? '—' }}%</div>
                        <div class="mt-1 text-[11px] text-ink-muted">reset {{ formatDateTime(quota?.weekResetAt) }}</div>
                    </div>
                </div>

                <div class="ui-panel p-4 text-sm">
                    <div class="font-medium text-ink">{{ t('quotaLocalTitle') }}</div>
                    <div class="mt-2 text-ink-muted">
                        {{ t('chats') }}: {{ fmtNum(localUsage?.chats) }}
                        · msgs: {{ fmtNum(localUsage?.messages) }}
                        · {{ formatCredits(localUsage?.credits) }}
                    </div>
                    <div class="mt-1 text-[11px] text-ink-muted">
                        {{ formatDateTime(localUsage?.from) }} → {{ formatDateTime(localUsage?.to) }}
                    </div>
                </div>

                <div class="ui-panel ui-scroll overflow-x-auto">
                    <table class="min-w-full text-left text-sm">
                        <thead class="bg-surface-muted text-xs uppercase tracking-wide text-ink-muted">
                            <tr>
                                <th class="px-3 py-2.5">Model</th>
                                <th class="px-3 py-2.5">{{ t('quotaCalls') }}</th>
                                <th class="px-3 py-2.5">{{ t('quotaCredits') }}</th>
                                <th class="px-3 py-2.5">Prompt</th>
                                <th class="px-3 py-2.5">Completion</th>
                                <th class="px-3 py-2.5">Total</th>
                                <th class="px-3 py-2.5">{{ t('quotaFact') }}</th>
                                <th class="px-3 py-2.5">{{ t('quotaIfPaid') }}</th>
                                <th class="px-3 py-2.5">{{ t('quotaModelLimit') }}</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr
                                v-for="row in (quotaReport?.byModel || [])"
                                :key="row.modelId"
                                class="border-t border-line"
                                :class="row.active ? 'bg-brand-soft/30' : ''"
                            >
                                <td class="px-3 py-2.5 text-ink">
                                    <div class="font-medium">{{ row.name || row.modelId }}</div>
                                    <div class="text-[11px] text-ink-muted">
                                        {{ row.modelId }}
                                        <span v-if="row.active" class="ml-1 text-brand">· active</span>
                                        <span class="ml-1">{{ row.free ? '· free' : '· paid' }}</span>
                                    </div>
                                </td>
                                <td class="px-3 py-2.5 text-ink">{{ fmtNum(row.calls) }}</td>
                                <td class="px-3 py-2.5 text-ink whitespace-nowrap">{{ formatCredits(row.credits, { model: row.modelId, free: row.free }) }}</td>
                                <td class="px-3 py-2.5 text-ink">{{ fmtNum(row.promptTokens) }}</td>
                                <td class="px-3 py-2.5 text-ink">{{ fmtNum(row.completionTokens) }}</td>
                                <td class="px-3 py-2.5 text-ink">{{ fmtNum(row.totalTokens) }}</td>
                                <td class="px-3 py-2.5 text-ink">{{ fmtUsd(row.cost) }}</td>
                                <td class="px-3 py-2.5 text-ink">{{ fmtUsd(row.paidEstimateUsd) }}</td>
                                <td class="px-3 py-2.5 text-ink">
                                    <span v-if="row.pctOfLimit != null">{{ row.pctOfLimit }}%</span>
                                    <span v-else class="text-ink-muted">—</span>
                                </td>
                            </tr>
                            <tr v-if="!(quotaReport?.byModel || []).length">
                                <td colspan="9" class="px-3 py-8 text-center text-ink-muted">{{ t('quotaEmpty') }}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </template>
        </div>
    </OlBotLayout>
</template>
