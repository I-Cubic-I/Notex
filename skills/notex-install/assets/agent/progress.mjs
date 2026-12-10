// Slack also receives this as loading_messages[0], whose limit is 50 characters.
// Count escaped UTF-16 units so Slack receives at most that many characters.
const STATUS_BUDGET = 50;
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function timestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function elapsed(progress, now, fallbackStartedAt) {
  const complete = progress?.complete === true;
  if (complete && Number.isFinite(progress.durationMs) && progress.durationMs >= 0) return progress.durationMs;
  const start = timestamp(progress?.startedAt) ?? timestamp(fallbackStartedAt);
  const end = complete ? timestamp(progress?.completedAt) : now;
  if (start === undefined || !Number.isFinite(end)) return undefined;
  return Math.max(0, end - start);
}

function duration(milliseconds, coarse = false) {
  if (!Number.isFinite(milliseconds)) return undefined;
  let seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  if (coarse) seconds = Math.floor(seconds / 10) * 10;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  seconds %= 60;
  return [hours ? `${hours}시간` : '', minutes ? `${minutes}분` : '', `${seconds}초`].filter(Boolean).join(' ');
}

function publicEntries(progress) {
  return Array.isArray(progress?.entries)
    ? progress.entries.filter(entry => typeof entry?.text === 'string' && entry.text.trim())
    : [];
}

function concise(text) {
  return text
    .replace(/^\s*(`{3,}|~{3,})[^\r\n]*$/gm, '')
    .replace(/`+([^`]+)`+/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/\[([^\]\r\n]+)\]\([^\r\n)]+\)/g, '$1')
    .replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
    .trim();
}

function limitStatus(text) {
  if (escape(text).length <= STATUS_BUDGET) return text;
  let limited = '', count = 0;
  for (const { segment } of graphemes.segment(text)) {
    const size = escape(segment).length;
    if (count + size > STATUS_BUDGET - 1) break;
    limited += segment;
    count += size;
  }
  return limited + '…';
}

// The caller supplies public commentary only. Never inspect request, final-answer,
// tool-output or reasoning fields, even when they exist on the progress object.
export function formatProgressStatus(progress, { now = Date.now(), waiting = false, fallbackStartedAt } = {}) {
  const time = duration(elapsed(progress, now, fallbackStartedAt), progress?.complete !== true);
  if (waiting) return limitStatus(['입력 또는 승인 대기', time].filter(Boolean).join(' · '));
  const latest = publicEntries(progress).at(-1);
  const summary = latest && concise(latest.text);
  if (summary) return limitStatus([time, summary].filter(Boolean).join(' · '));
  return limitStatus([progress?.complete === true ? '작업 완료' : '작업 중', time].filter(Boolean).join(' · '));
}
