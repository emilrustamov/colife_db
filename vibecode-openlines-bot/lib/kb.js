/**
 * @param {string} knowledgeBase
 * @param {string} question
 * @param {number} [maxChars]
 * @returns {string}
 */
export function pickRelevantContext(knowledgeBase, question, maxChars = 5000) {
  const text = String(knowledgeBase || '');
  if (!text) return '';
  if (text.length <= maxChars) return text;
  const q = String(question || '').toLowerCase();
  const tokens = q.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 2);
  const lines = text.split(/\n+/);
  const scored = lines.map((line, idx) => {
    const lower = line.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (lower.includes(token)) score += 1;
    }
    return { idx, score, line };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const picked = [];
  let size = 0;
  for (const row of scored) {
    if (row.score === 0 && picked.length > 12) continue;
    if (size + row.line.length + 1 > maxChars) break;
    picked.push(row);
    size += row.line.length + 1;
  }
  picked.sort((a, b) => a.idx - b.idx);
  const out = picked.map((p) => p.line).join('\n').trim();
  return out || text.slice(0, maxChars);
}
