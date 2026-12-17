/**
 * Per-dialog idle debounce: each new message resets the wait; after quiet period
 * all buffered texts are flushed as one packet.
 *
 * @param {{
 *   delayMs: number,
 *   onFlush: (dialogId: string, parts: Array<{ text: string, event: object }>) => Promise<void>|void,
 *   schedule?: typeof setTimeout,
 *   clearSchedule?: typeof clearTimeout,
 * }} opts
 */
export function createMessageDebouncer(opts) {
  const delayMs = Math.max(0, Number(opts.delayMs) || 0);
  const onFlush = opts.onFlush;
  const schedule = opts.schedule || setTimeout;
  const clearSchedule = opts.clearSchedule || clearTimeout;

  /** @type {Map<string, { parts: Array<{ text: string, event: object }>, timer: ReturnType<typeof setTimeout>|null, flushing: boolean }>} */
  const buffers = new Map();

  /**
   * @param {string} dialogId
   * @returns {{ parts: Array<{ text: string, event: object }>, timer: ReturnType<typeof setTimeout>|null, flushing: boolean }}
   */
  function bufFor(dialogId) {
    let buf = buffers.get(dialogId);
    if (!buf) {
      buf = { parts: [], timer: null, flushing: false };
      buffers.set(dialogId, buf);
    }
    return buf;
  }

  /**
   * @param {string} dialogId
   * @returns {Promise<void>}
   */
  async function flush(dialogId) {
    const buf = buffers.get(dialogId);
    if (!buf || buf.flushing) return;
    if (buf.timer) {
      clearSchedule(buf.timer);
      buf.timer = null;
    }
    if (!buf.parts.length) {
      buffers.delete(dialogId);
      return;
    }
    buf.flushing = true;
    const parts = buf.parts;
    buf.parts = [];
    try {
      await onFlush(dialogId, parts);
    } finally {
      buf.flushing = false;
      if (buf.parts.length) {
        if (delayMs <= 0) {
          await flush(dialogId);
        } else {
          buf.timer = schedule(() => {
            flush(dialogId).catch(() => {});
          }, delayMs);
        }
      } else {
        buffers.delete(dialogId);
      }
    }
  }

  /**
   * @param {string} dialogId
   * @param {{ text: string, event: object }} part
   * @returns {Promise<void>|void}
   */
  function enqueue(dialogId, part) {
    const id = String(dialogId || '');
    if (!id) return;
    if (delayMs <= 0) {
      return onFlush(id, [part]);
    }
    const buf = bufFor(id);
    buf.parts.push({
      text: String(part?.text || ''),
      event: part.event,
    });
    if (buf.timer) clearSchedule(buf.timer);
    if (buf.flushing) return;
    buf.timer = schedule(() => {
      flush(id).catch(() => {});
    }, delayMs);
  }

  /**
   * @param {string} dialogId
   */
  function clear(dialogId) {
    const buf = buffers.get(String(dialogId || ''));
    if (!buf) return;
    if (buf.timer) clearSchedule(buf.timer);
    buffers.delete(String(dialogId || ''));
  }

  /**
   * @param {string} dialogId
   * @returns {number}
   */
  function pendingCount(dialogId) {
    return buffers.get(String(dialogId || ''))?.parts.length || 0;
  }

  /**
   * @param {string} dialogId
   * @returns {{ pending: number, flushing: boolean, delayMs: number }}
   */
  function status(dialogId) {
    const buf = buffers.get(String(dialogId || ''));
    return {
      pending: buf?.parts.length || 0,
      flushing: Boolean(buf?.flushing),
      delayMs,
    };
  }

  return { enqueue, flush, clear, pendingCount, status, delayMs };
}

/**
 * Merge buffered user texts for one model turn.
 *
 * @param {Array<{ text: string }>} parts
 * @returns {string}
 */
export function mergeDebouncedTexts(parts) {
  return (Array.isArray(parts) ? parts : [])
    .map((p) => String(p?.text || '').trim())
    .filter(Boolean)
    .join('\n');
}
