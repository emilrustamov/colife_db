/**
 * @param {string} url
 * @returns {string}
 */
function cleanHttpUrl(url) {
    return String(url || '').replace(/[.,;:!?）】\]]+$/g, '');
}

/**
 * Escape HTML, then turn Bitrix BBCode / bare URLs into clickable anchors for sandbox UI.
 *
 * @param {string|null|undefined} raw
 * @returns {string}
 */
export function formatSandboxBodyHtml(raw) {
    let text = String(raw || '');
    if (!text) return '—';

    /** @type {string[]} */
    const kept = [];
    /**
     * @param {string} href
     * @param {string} [label]
     * @returns {string}
     */
    const keep = (href, label) => {
        const clean = cleanHttpUrl(href);
        let lab = String(label || '')
            .replace(/\[\/?url[^\]]*\]/gi, '')
            .trim();
        if (!lab || /^https?:\/\//i.test(lab)) lab = clean;
        const token = `\u0000BBURL${kept.length}\u0000`;
        kept.push({ href: clean, label: lab });
        return token;
    };

    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, href) => keep(href, label));
    text = text.replace(/\[url=(https?:\/\/[^\s\]]+)\]([\s\S]*?)\[\/url\]/gi, (full, href, label) => {
        if (/\[url=/i.test(label) || /\[\/url/i.test(label)) return full;
        return keep(href, label);
    });

    text = text.replace(/\[url=[^\]]*\]/gi, ' ');
    text = text.replace(/\[\/url\]/gi, ' ');
    text = text.replace(/\[\/?url[^\]]*\]/gi, ' ');
    text = text.replace(/(?:(?:https?:\/\/[^\s\]<>"']+)\s*)+/g, (run) => {
        const urls = [...run.matchAll(/https?:\/\/[^\s\]<>"']+/g)].map((m) => cleanHttpUrl(m[0]));
        /** @type {string[]} */
        const unique = [];
        for (const u of urls) {
            if (u && !unique.includes(u)) unique.push(u);
        }
        return `${unique.map((u) => keep(u, u)).join(' ')} `;
    });
    text = text.replace(/[^\S\n]{2,}/g, ' ').trim();

    let html = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    kept.forEach((item, i) => {
        const safeHref = String(item.href).replace(/"/g, '');
        const safeLabel = String(item.label)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        const anchor = `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="ol-sandbox-link break-all">${safeLabel}</a>`;
        html = html.split(`\u0000BBURL${i}\u0000`).join(anchor);
    });

    return html || '—';
}
