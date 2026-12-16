const HANDOFF_RE =
  /(^|[^\p{L}\p{N}_])(оператор|менеджер|человек|живой|сотрудник|operator|human|agent|manager|specialist)(?=[^\p{L}\p{N}_]|$)/iu;
const HANDOFF_CMD_RE = /^\s*\/+operator\s*$/i;
const HANDOFF_INTENT_RE =
  /(позов|нужен|хочу|call|need|speak|talk|connect|свяж|перевед|please|пожалуйста|направи)/i;
const HANDOFF_PUSH_RE =
  /скоро\s+направи|направите\s*\??\s*$|переведите\s+(на|к)|connect me|transfer me|send me to (a )?(human|manager|specialist|agent)|when will you (connect|transfer|send)/i;

const ROBOT_TEMPLATE_RE =
  /отправлено роботом|sent by a robot|we have received your apartment request|заявк[аи].*актуальн|подтвердите актуальность|please confirm us if we should keep your request|Colife\s+[\w-]+(?:\s+[\w-]+)?\s+manager[\s\S]{0,200}(unit|request|заявк)/i;

/**
 * Strip robot-template wrapper so «manager»+«please» in the template is not a handoff ask.
 *
 * @param {string} text
 * @returns {string}
 */
function freeTextForOperatorAsk(text) {
  const raw = String(text || '');
  if (!ROBOT_TEMPLATE_RE.test(raw)) return raw.trim();
  return raw
    .replace(/\[B\]Отправлено роботом\[\/B\]/gi, '')
    .replace(/Отправлено роботом/gi, '')
    .replace(/Sent by a robot/gi, '')
    .replace(/\|?\s*\[(?:Yes|No(?:,\s*thanks)?|Да|Нет)\]\s*/gi, ' ')
    .replace(/Hello,[\s\S]*?continue processing it\.?/gi, ' ')
    .replace(/Здравствуйте![\s\S]*?статус\.?/gi, ' ')
    .replace(
      /(?:Hello,\s*)?(?:I am\s+)?Colife\s+[\w-]+(?:\s+[\w-]+)?\s+manager[\s\S]{0,500}?(?:keep your request|request|заявк)[\s\S]{0,80}?(?:\bunit\b\s*)?[\d./-]+[a-zA-Z]?\s*\.?/gi,
      ' ',
    )
    .replace(/please confirm us if we should keep your request[^.!?\n]*[.!?]?/gi, ' ')
    .replace(/we have received your apartment request[^.!?\n]*[.!?]?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Client asks for a human. Robot-template boilerplate is ignored.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function wantsOperator(text) {
  const t = freeTextForOperatorAsk(text);
  if (!t) return false;
  if (HANDOFF_CMD_RE.test(t)) return true;
  if (HANDOFF_PUSH_RE.test(t)) return true;
  return HANDOFF_RE.test(t) && HANDOFF_INTENT_RE.test(t);
}

/**
 * Client confirmed viewing/booking for the unit in focus (handoff allowed).
 *
 * @param {string} text
 * @returns {boolean}
 */
export function wantsBookingHandoff(text) {
  const t = freeTextForOperatorAsk(text);
  if (!t) return false;
  return (
    /(?:^|[^\p{L}\p{N}])(?:хочу\s+)?(?:забронировать|записаться\s+на\s+просмотр|просмотр)(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /\b(book\s+(this|it|the\s+unit)|i('?d| would) like to (book|view)|schedule\s+(a\s+)?viewing|ready to (book|view))\b/i.test(t)
    || /(?:^|[^\p{L}\p{N}])(?:да[,!]?\s+)?(?:бронь|бронируем|берём|берем)(?=[^\p{L}\p{N}]|$)/iu.test(t)
  );
}

/**
 * @param {object} event
 * @returns {boolean}
 */
export function shouldHandleMessageEvent(event) {
  if (!event || event.type !== 'ONIMBOTV2MESSAGEADD') return false;
  const data = event.data || {};
  const message = data.message || {};
  const botId = data.bot?.id;
  if (message.isSystem) return false;
  if (botId != null && Number(message.authorId) === Number(botId)) return false;
  if (!String(message.text || '').trim() && !(message.params?.FILE_ID || []).length) return false;
  return true;
}

/**
 * @param {string} content
 * @returns {{ answer: string, handoff: boolean, scenario: string|null }}
 */
export function parseModelReply(content) {
  const raw = String(content || '').trim();
  if (!raw) return { answer: '', handoff: true, scenario: null };
  try {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      const answer = String(parsed.answer || parsed.message || '').trim();
      const handoff = Boolean(parsed.handoff ?? parsed.escalate ?? parsed.needOperator);
      const scenario = parsed.scenario != null ? String(parsed.scenario) : null;
      if (answer || handoff || scenario) return { answer, handoff, scenario };
    }
  } catch {
    // plain text
  }
  if (/^HANDOFF\b/i.test(raw) || raw === 'HANDOFF') {
    return { answer: '', handoff: true, scenario: null };
  }
  return { answer: raw, handoff: false, scenario: null };
}

/**
 * @param {string} text
 * @returns {'en'|'ru'}
 */
export function detectLang(text) {
  return /[а-яё]/i.test(String(text || '')) ? 'ru' : 'en';
}

const CATALOG_TYPE_RU = [
  [/ensuite\s*room/i, 'комната с санузлом'],
  [/single\s*room/i, 'личная комната'],
  [/master[-\s]?room/i, 'мастер-комната'],
  [/\bstudio\b/i, 'студия'],
  [/\b1\s*br\b|1[-\s]?bedroom|1\s*bedroom/i, '1-спальная'],
  [/\b2\s*br\b|2[-\s]?bedroom|2\s*bedroom/i, '2-спальная'],
  [/\b3\s*br\b|3[-\s]?bedroom|3\s*bedroom/i, '3-спальная'],
  [/private\s*apartment/i, 'отдельная квартира'],
];

/**
 * Localize catalog type label for client-facing replies (building names stay as-is).
 *
 * @param {string|null|undefined} type
 * @param {string|null|undefined} lang
 * @returns {string}
 */
export function localizeCatalogType(type, lang) {
  const raw = String(type || '').trim();
  if (!raw || lang !== 'ru') return raw;
  for (const [re, label] of CATALOG_TYPE_RU) {
    if (re.test(raw)) return label;
  }
  return raw;
}

/**
 * Replace English catalog type phrases inside a full client reply (RU). Skip URL path tokens.
 *
 * @param {string} text
 * @param {string|null|undefined} lang
 * @returns {string}
 */
export function localizeReplyTypeLabels(text, lang) {
  let out = String(text || '');
  if (lang !== 'ru' || !out) return out;
  for (const [re, label] of CATALOG_TYPE_RU) {
    out = out.replace(re, (match, ...args) => {
      const offset = args[args.length - 2];
      const before = offset > 0 ? out[offset - 1] : '';
      if (before === '/' || before === '-' || /[a-z0-9]/i.test(before)) return match;
      if (/studio/i.test(match) && match !== 'Studio' && match !== 'studio') return match;
      return label;
    });
  }
  return out;
}
