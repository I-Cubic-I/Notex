const TEXT_BUDGET = 2800;
// Slack also receives this as loading_messages[0], whose limit is 50 characters.
// Count UTF-16 units conservatively so astral emoji stay within that limit too.
const STATUS_BUDGET = 50;
const MAX_SECTIONS = 20;
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const textElement = (text, bold = false) => ({ type: 'text', text, ...(bold ? { style: { bold: true } } : {}) });
const section = (text, bold = false) => ({ type: 'rich_text_section', elements: [textElement(text, bold)] });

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
  if (text.length <= STATUS_BUDGET) return text;
  let limited = '', count = 0;
  for (const { segment } of graphemes.segment(text)) {
    const size = segment.length;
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

function* textUnits(text) {
  for (const { segment } of graphemes.segment(text)) {
    // Keep normal emoji sequences intact; oversized combining runs still progress.
    if (escape(segment).length > TEXT_BUDGET) yield* segment;
    else yield segment;
  }
}

function pack(sections) {
  const messages = [];
  let current = [], chars = 0;
  const flush = () => {
    if (current.length) messages.push({
      text: current.map(item => escape(item.elements[0].text)).join('\n'),
      blocks: [{ type: 'rich_text', elements: current }],
      mrkdwn: false, parse: 'none', unfurl_links: false, unfurl_media: false,
    });
    current = [];
    chars = 0;
  };
  for (const source of sections) {
    let active;
    for (const unit of textUnits(source.elements[0].text)) {
      let separator = !active && current.length ? 1 : 0;
      const cost = escape(unit).length;
      if ((!active && current.length >= MAX_SECTIONS) || chars + separator + cost > TEXT_BUDGET) {
        flush();
        active = undefined;
        separator = 0;
      }
      if (!active) {
        active = { type: source.type, elements: [{ ...source.elements[0], text: '' }] };
        current.push(active);
        chars += separator;
      }
      active.elements[0].text += unit;
      chars += cost;
    }
  }
  flush();
  return messages;
}

export function renderProgressReport(progress, { now = Date.now() } = {}) {
  const time = duration(elapsed(progress, now));
  const sections = [section('공개 진행 기록', true),
    section([progress?.complete === true ? '작업 완료' : '진행 중', time ? `소요 시간 ${time}` : undefined]
      .filter(Boolean).join(' · '))];
  const entries = publicEntries(progress);
  const start = timestamp(progress?.startedAt);
  for (const entry of entries) {
    const at = timestamp(entry.at);
    if (start !== undefined && at !== undefined) sections.push(section(`+${duration(Math.max(0, at - start))}`));
    sections.push({ type: 'rich_text_preformatted', elements: [textElement(entry.text)] });
  }
  if (!entries.length) sections.push(section('공개된 진행 메시지가 없습니다.'));
  if (progress?.truncated === true) sections.push(section('기록 한도를 넘어 일부 진행 메시지가 생략되었습니다.'));
  return pack(sections);
}
