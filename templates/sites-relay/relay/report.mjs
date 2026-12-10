import { latestRequestMessages } from './requests.mjs';

// Rich text uses explicit styles, so ordinary text can never become a Slack mention.
// This intentionally supports a small Markdown subset, not all of CommonMark.
const TEXT_BUDGET = 2800;
const MAX_SECTIONS = 20;
const MAX_ELEMENTS = 80;
const MAX_SECTION_ELEMENTS = 40;
const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
const textElement = (text, style = {}) => ({ type: 'text', text,
  ...(Object.keys(style).length ? { style } : {}) });
const section = elements => ({ type: 'rich_text_section', elements });
const label = text => section([textElement(text, { bold: true })]);

function closingTicks(text, start, marker) {
  let found = text.indexOf(marker, start);
  while (found !== -1 && (text[found - 1] === '`' || text[found + marker.length] === '`')) {
    found = text.indexOf(marker, found + marker.length);
  }
  return found;
}

function closingBold(text, start, marker) {
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '`') {
      const ticks = /^`+/.exec(text.slice(i))[0];
      const end = closingTicks(text, i + ticks.length, ticks);
      if (end !== -1) { i = end + ticks.length - 1; continue; }
    }
    if (text.startsWith(marker, i)) return i;
  }
  return -1;
}

function safeLink(url) {
  if (escape(url).length > 1024 || /[\s<>|"\\]/.test(url)) return false;
  try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; }
}

function inline(text, style = {}, depth = 0) {
  if (depth > 8) return [textElement(text, style)];
  const elements = [];
  let literal = '';
  const flush = () => { if (literal) elements.push(textElement(literal, style)); literal = ''; };
  for (let i = 0; i < text.length;) {
    if (text[i] === '\\' && /[\\`*_\[\]]/.test(text[i + 1] || '')) {
      literal += text[i + 1]; i += 2; continue;
    }
    if (text[i] === '`') {
      const ticks = /^`+/.exec(text.slice(i))[0];
      const end = closingTicks(text, i + ticks.length, ticks);
      if (end !== -1) {
        flush();
        const code = text.slice(i + ticks.length, end);
        if (code) elements.push(textElement(code, { ...style, code: true }));
        i = end + ticks.length; continue;
      }
      literal += ticks; i += ticks.length; continue;
    }
    const marker = text.startsWith('**', i) ? '**' : text.startsWith('__', i) ? '__' : null;
    if (marker) {
      const end = closingBold(text, i + 2, marker);
      if (end > i + 2) {
        flush();
        elements.push(...inline(text.slice(i + 2, end), { ...style, bold: true }, depth + 1));
        i = end + 2; continue;
      }
    }
    if (text[i] === '[') {
      const link = /^\[([^\]\r\n]+)\]\((https?:\/\/[^\s()]+)\)/i.exec(text.slice(i));
      if (link && safeLink(link[2])) {
        flush();
        elements.push({ type: 'link', url: link[2], text: link[1],
          ...(Object.keys(style).length ? { style } : {}) });
        i += link[0].length; continue;
      }
    }
    literal += text[i++];
  }
  flush();
  return elements;
}

function reportSections(text) {
  const sections = [];
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) || [];
  let prose = '';
  const flush = () => { if (prose) sections.push(section(inline(prose))); prose = ''; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n)?$/.exec(line);
    if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
      flush();
      let code = '';
      const endFence = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*(?:\\r?\\n)?$`);
      for (i++; i < lines.length && !endFence.test(lines[i]); i++) code += lines[i];
      if (code) sections.push({ type: 'rich_text_preformatted', elements: [textElement(code)] });
      continue;
    }
    const heading = /^ {0,3}#{1,6}[ \t]+([^\r\n]*)(\r?\n)?$/.exec(line);
    if (heading) {
      flush();
      const title = heading[1].replace(/[ \t]+#+[ \t]*$/, '');
      if (title || heading[2]) sections.push(section(inline(title + (heading[2] || ''), { bold: true })));
      continue;
    }
    prose += line;
  }
  flush();
  return sections;
}

function fallbackElement(element) {
  if (element.type === 'user') return `<@${element.user_id}>`;
  if (element.type === 'message_mention') return escape(element.text);
  if (element.type === 'link') return `${escape(element.text)} (${escape(element.url)})`;
  return escape(element.text);
}

function textUnits(text) {
  const units = [];
  for (const { segment } of graphemes.segment(text)) {
    // A pathological combining-character run can exceed a whole message budget.
    // Ordinary emoji sequences remain together; oversized runs use code points.
    if (escape(segment).length > TEXT_BUDGET - 1100) units.push(...segment);
    else units.push(segment);
  }
  return units;
}

function preferredEnd(content, start, end) {
  // Prefer a nearby line/paragraph boundary, keeping newline characters intact.
  // A single oversized line still splits on grapheme boundaries.
  const minimum = start + Math.ceil((end - start) / 2);
  for (let i = end - 1; i >= minimum; i--) if (/\n$/.test(content[i])) return i + 1;
  return end;
}

// Split the already parsed text, retaining styles and code blocks across messages.
// The fallback budget includes entity expansion, URLs and line separators.
function pack(sections) {
  const messages = [];
  let current = [], chars = 0, fallbackChars = 0, nodes = 0, active;
  const flush = () => {
    if (current.length) messages.push({
      text: current.map(item => item.elements.map(fallbackElement).join('')).join('\n'),
      blocks: [{ type: 'rich_text', elements: current }],
      mrkdwn: true, parse: 'none', unfurl_links: false, unfurl_media: false,
    });
    current = []; chars = fallbackChars = nodes = 0; active = undefined;
  };
  for (const source of sections) {
    active = undefined;
    for (const element of source.elements) {
      const content = element.type === 'user' ? [`<@${element.user_id}>`]
        : element.type === 'message_mention' ? [element.text] : textUnits(element.text);
      let offset = 0;
      while (offset < content.length) {
        const separator = active || !current.length ? 0 : 1;
        const linkCost = element.type === 'link' ? escape(element.url).length + 3 : 0;
        if ((!active && current.length >= MAX_SECTIONS) || nodes >= MAX_ELEMENTS ||
            (active && active.elements.length >= MAX_SECTION_ELEMENTS) ||
            chars + separator + content[offset].length > TEXT_BUDGET ||
            fallbackChars + separator + linkCost + (element.type === 'user'
              ? content[offset].length : escape(content[offset]).length) > TEXT_BUDGET) {
          flush(); continue;
        }
        if (!active) {
          active = { type: source.type, elements: [] };
          current.push(active); chars += separator; fallbackChars += separator;
        }
        let end = offset, rawCost = 0, escapedCost = linkCost;
        while (end < content.length) {
          const nextRaw = content[end].length;
          const nextEscaped = element.type === 'user' ? nextRaw : escape(content[end]).length;
          if (chars + rawCost + nextRaw > TEXT_BUDGET || fallbackChars + escapedCost + nextEscaped > TEXT_BUDGET) break;
          rawCost += nextRaw; escapedCost += nextEscaped; end++;
        }
        if (end < content.length) {
          const boundary = preferredEnd(content, offset, end);
          while (end > boundary) {
            const removed = content[--end];
            rawCost -= removed.length;
            escapedCost -= element.type === 'user' ? removed.length : escape(removed).length;
          }
        }
        const piece = content.slice(offset, end).join('');
        active.elements.push(element.type === 'user' ? { ...element } : { ...element, text: piece });
        chars += rawCost; fallbackChars += escapedCost; nodes++;
        offset = end;
        if (offset < content.length) flush();
      }
    }
  }
  flush();
  return messages;
}

export function renderCompletion(event, ownerUserId, { includeRequest = true, requestReferences = [] } = {}) {
  if (!/^[UW][A-Z0-9]{1,80}$/.test(ownerUserId || '')) throw new Error('Invalid Slack owner user ID');
  const sections = [section([{ type: 'user', user_id: ownerUserId }, textElement(' '),
    textElement('작업 응답 완료', { bold: true })])];
  if (includeRequest) {
    // Apply this at delivery too: older queued events may still contain history.
    const inputs = latestRequestMessages(event.inputMessages);
    if (inputs.length) {
      inputs.forEach(prompt => {
        sections.push(label('사용자 요청'));
        requestReferences.forEach((reference, index) => {
          sections.push(section([{ type: 'message_mention', channel_id: reference.channel,
            message_ts: reference.ts, thread_ts: reference.threadTs, text: `참고 메시지 ${index + 1}` }]));
        });
        sections.push(prompt.length
          ? { type: 'rich_text_preformatted', elements: [textElement(prompt)] }
          : section([textElement('(빈 메시지)')]));
      });
    } else {
      sections.push(label('사용자 요청'), section([textElement('(이 알림에는 사용자 요청 원문이 없습니다.)')]));
    }
  }
  sections.push(label('Codex 보고서'));
  sections.push(...reportSections(String(event.text || '(최종 답변이 없습니다.)')));
  return pack(sections);
}
