const KNOWN_TOOLS = [
    'search_apartments',
    'get_min_price',
    'get_apartment_by_unit_number',
    'classify_budget_target',
    'qualify_lead',
    'leave_chat',
    'set_wikibot_in_chat_status',
    'set_move_in_date',
    'activate_scenario',
    'make_answer',
    'redirect_to_operator',
];

const KNOWN_SCENARIOS = [
    'ejari',
    'non_target',
    'out_of_budget',
    'postponed',
    'sharing',
    'short_term',
    'urgent_move_in',
    'private_apartment',
    'corporate_accommodation',
];

const KNOWN_SKILLS = [
    'client_notices',
    'runtime_gates',
    'robot_message',
    'operator_summary',
];

const CLIENT_NOTICE_SECTIONS = [
    'greeting',
    'handoff',
    'tenant',
    'short_term',
    'postponed',
    'goodbye',
    'fallback',
    'attachment',
    'ask_move_in',
    'ask_period',
    'ask_type',
    'ask_budget',
    'ask_offer_feedback',
    'ask_residents',
    'continue_known',
    'unit_fit',
    'unit_period',
    'unit_quote',
    'unit_next',
];

/**
 * Catalog for @-mention autocomplete in instruction editor.
 *
 * @returns {Array<{ id: string, group: string, insert: string, label: string }>}
 */
export function templateMentionItems() {
    /** @type {Array<{ id: string, group: string, insert: string, label: string }>} */
    const items = [
        { id: 'main', group: 'main', insert: 'Main', label: 'Main' },
    ];

    for (const skill of KNOWN_SKILLS) {
        items.push({
            id: `skill:${skill}`,
            group: 'skill',
            insert: `skill:${skill}`,
            label: `skill:${skill}`,
        });
    }

    for (const section of CLIENT_NOTICE_SECTIONS) {
        items.push({
            id: `skill:client_notices#${section}`,
            group: 'notice',
            insert: `skill:client_notices#${section}`,
            label: `skill:client_notices#${section}`,
        });
    }

    for (const name of KNOWN_SCENARIOS) {
        items.push({
            id: `scenario:${name}`,
            group: 'scenario',
            insert: `scenario:${name}`,
            label: `scenario:${name}`,
        });
    }

    for (const tool of KNOWN_TOOLS) {
        items.push({
            id: `tool:${tool}`,
            group: 'tool',
            insert: tool,
            label: tool,
        });
    }

    return items;
}

/**
 * @param {string} query
 * @returns {Array<{ id: string, group: string, insert: string, label: string }>}
 */
export function filterTemplateMentions(query) {
    const q = String(query || '').trim().toLowerCase();
    const items = templateMentionItems();
    if (!q) {
        return items.slice(0, 12);
    }
    return items
        .filter((item) => item.label.toLowerCase().includes(q) || item.insert.toLowerCase().includes(q))
        .slice(0, 12);
}

/**
 * @param {string} skill
 * @returns {string}
 */
function skillHref(skill) {
    if (skill === 'runtime_gates') {
        return '/ol-bot/templates/gates';
    }

    return `/ol-bot/templates/skills/${skill}`;
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * @param {string} token
 * @returns {string|null}
 */
export function hrefForTemplateToken(token) {
    const raw = String(token || '').trim();
    if (!raw) {
        return null;
    }

    const skillMatch = /^skill:([a-z0-9_]+)(?:#([a-z0-9_]+))?$/i.exec(raw);
    if (skillMatch) {
        return skillHref(String(skillMatch[1]).toLowerCase());
    }

    const noticesMatch = /^client_notices#([a-z0-9_]+)$/i.exec(raw);
    if (noticesMatch) {
        return '/ol-bot/templates/skills/client_notices';
    }

    const scenarioMatch = /^scenario:([a-z0-9_]+)$/i.exec(raw);
    if (scenarioMatch) {
        return `/ol-bot/templates/scenarios/${String(scenarioMatch[1]).toLowerCase()}`;
    }

    if (raw === 'Main') {
        return '/ol-bot/templates/main';
    }

    const tool = raw.toLowerCase();
    if (KNOWN_TOOLS.includes(tool)) {
        if (tool === 'activate_scenario' || tool === 'make_answer' || tool === 'redirect_to_operator') {
            return '/ol-bot/templates/tools';
        }

        return `/ol-bot/templates/tools/${tool}`;
    }

    return null;
}

/**
 * Escape instruction text and wrap known refs in anchor tags.
 *
 * @param {string} body
 * @returns {string}
 */
export function linkifyInstructionHtml(body) {
    const text = String(body || '');
    if (!text) {
        return '';
    }

    const toolsAlt = KNOWN_TOOLS.map((tool) => tool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const re = new RegExp(
        `\\bskill:[a-z0-9_]+(?:#[a-z0-9_]+)?\\b|\\bclient_notices#[a-z0-9_]+\\b|\\bscenario:[a-z0-9_]+\\b|\\b(?:${toolsAlt})\\b|(?<![\\p{L}\\p{N}])Main(?![\\p{L}\\p{N}])`,
        'giu',
    );

    let out = '';
    let last = 0;
    for (const match of text.matchAll(re)) {
        const token = match[0];
        const index = match.index ?? 0;
        out += escapeHtml(text.slice(last, index));
        const href = hrefForTemplateToken(token);
        if (href) {
            out += `<a href="${escapeHtml(href)}" data-ol-ref="1" style="cursor:pointer" class="!cursor-pointer text-blue-600 underline decoration-blue-600/40 underline-offset-2 hover:text-blue-700 hover:decoration-blue-700 dark:text-blue-400 dark:decoration-blue-400/50 dark:hover:text-blue-300">${escapeHtml(token)}</a>`;
        } else {
            out += escapeHtml(token);
        }
        last = index + token.length;
    }
    out += escapeHtml(text.slice(last));
    return out;
}

/**
 * Collect clickable admin links mentioned in instruction body.
 *
 * @param {string} body
 * @returns {Array<{ id: string, type: string, href: string, label: string }>}
 */
export function extractTemplateRefs(body) {
    const text = String(body || '');
    /** @type {Map<string, { id: string, type: string, href: string, label: string }>} */
    const map = new Map();

    /**
     * @param {string} type
     * @param {string} id
     * @param {string} href
     * @param {string} label
     */
    const add = (type, id, href, label) => {
        if (!id || map.has(id)) {
            return;
        }
        map.set(id, { id, type, href, label });
    };

    for (const match of text.matchAll(/\bskill:([a-z0-9_]+)(?:#([a-z0-9_]+))?/gi)) {
        const skill = String(match[1] || '').toLowerCase();
        const section = match[2] ? String(match[2]).toLowerCase() : '';
        const label = section ? `skill:${skill}#${section}` : `skill:${skill}`;
        add('skill', `skill:${skill}${section ? `#${section}` : ''}`, skillHref(skill), label);
    }

    for (const match of text.matchAll(/\bclient_notices#([a-z0-9_]+)\b/gi)) {
        const section = String(match[1] || '').toLowerCase();
        add(
            'skill',
            `skill:client_notices#${section}`,
            '/ol-bot/templates/skills/client_notices',
            `skill:client_notices#${section}`,
        );
    }

    for (const match of text.matchAll(/\bscenario:([a-z0-9_]+)\b/gi)) {
        const name = String(match[1] || '').toLowerCase();
        add('scenario', `scenario:${name}`, `/ol-bot/templates/scenarios/${name}`, `scenario:${name}`);
    }

    for (const name of KNOWN_SCENARIOS) {
        const re = new RegExp(
            `(?:агента\\s+с\\s+именем|activate_scenario|сценари\\p{L}*)[^\\n]{0,24}["'\`]?${name}["'\`]?`,
            'iu',
        );
        if (re.test(text)) {
            add('scenario', `scenario:${name}`, `/ol-bot/templates/scenarios/${name}`, `scenario:${name}`);
        }
    }

    for (const tool of KNOWN_TOOLS) {
        if (tool === 'activate_scenario' || tool === 'make_answer' || tool === 'redirect_to_operator') {
            if (new RegExp(`\\b${tool}\\b`, 'i').test(text)) {
                add('tool', `tool:${tool}`, `/ol-bot/templates/tools`, tool);
            }
            continue;
        }
        if (new RegExp(`\\b${tool}\\b`, 'i').test(text)) {
            add('tool', `tool:${tool}`, `/ol-bot/templates/tools/${tool}`, tool);
        }
    }

    if (/(?:^|[^\p{L}\p{N}])Main(?:[^\p{L}\p{N}]|$)|выход в Main|activate_scenario\s*\(\s*main/iu.test(text)) {
        add('main', 'main', '/ol-bot/templates/main', 'Main');
    }

    return [...map.values()];
}
