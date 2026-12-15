import { diagramSource } from './diagram-source.mjs';
import { latestRequestMessages } from './requests.mjs';
import { readTable } from './report-table.mjs';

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

const listMarker = /^([ \t]*)(?:[-+*•]|([1-9]\d{0,8})[.)])[ \t]+(?=\S)/;
const thematicBreak = /^[ \t]*(?:-(?:[ \t]*-){2,}|\*(?:[ \t]*\*){2,})[ \t]*(?:\r?\n)?$/;
const indentWidth = spaces => spaces.replaceAll('\t', '    ').length;

function reportSections(text) {
  const sections = [];
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const quoteMarker = /^ {0,3}>[ \t]?/;
  const levels = [];
  let prose = '', diagramCount = 0;
  const flush = () => { if (prose) sections.push(section(inline(prose))); prose = ''; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = listMarker.exec(line);
    const indent = marker && indentWidth(marker[1]);
    if (marker && (indent < 4 || levels.length) && !thematicBreak.test(line)) {
      flush();
      while (levels.length && levels.at(-1).indent > indent) levels.pop();
      if (levels.at(-1)?.indent !== indent) levels.push({ indent });
      // The first marker sets the starting number, even when every Markdown item is "1.".
      const level = levels.at(-1);
      const number = marker[2] ? (level.next ?? Number(marker[2])) : undefined;
      level.next = number === undefined ? undefined : number + 1;
      let body = line.slice(marker[0].length);
      const column = indentWidth(marker[0]);
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        const leading = /^[ \t]+(?=\S)/.exec(next)?.[0];
        if (!leading || indentWidth(leading) < column || listMarker.test(next) ||
            /^[ \t]*(?:`{3,}|~{3,}|>|#{1,6}[ \t])/.test(next)) break;
        body += next.slice(leading.length);
        i++;
      }
      sections.push({ ...section(inline(body.replace(/\r?\n$/, ''))), list: { indent: levels.length - 1, number } });
      continue;
    }
    levels.length = 0;
    const fence = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n)?$/.exec(line);
    if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
      let code = '';
      const endFence = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*(?:\\r?\\n)?$`);
      for (i++; i < lines.length && !endFence.test(lines[i]); i++) code += lines[i];
      // A diagram must stay whole for both rendering and its literal fallback.
      if (i < lines.length && diagramCount < 3 && /^mermaid$/i.test(fence[2].trim()) &&
          code.length <= 2400 && escape(code).length <= TEXT_BUDGET && diagramSource(code)) {
        if (!prose.trim()) prose = '';
        flush();
        sections.push({ type: 'mermaid', text: escape(code), block: { type: 'notex_mermaid', code } });
        diagramCount++;
        while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
      } else {
        flush();
        if (code) sections.push({ type: 'rich_text_preformatted', elements: [textElement(code)] });
      }
      continue;
    }
    if (quoteMarker.test(line)) {
      flush();
      // Slack draws the quote border. Only the explicitly marked lines belong inside it.
      let quote = line.replace(quoteMarker, '');
      while (i + 1 < lines.length && quoteMarker.test(lines[i + 1])) {
        quote += lines[++i].replace(quoteMarker, '');
      }
      const body = quote.replace(/\r?\n$/, '');
      if (body.trim()) sections.push({ type: 'rich_text_quote', elements: inline(body) });
      continue;
    }
    const heading = /^ {0,3}#{1,6}[ \t]+([^\r\n]*)(\r?\n)?$/.exec(line);
    if (heading) {
      flush();
      const title = heading[1].replace(/[ \t]+#+[ \t]*$/, '');
      if (title || heading[2]) sections.push(section(inline(title + (heading[2] || ''), { bold: true })));
      continue;
    }
    const table = readTable(lines, i);
    if (table) {
      // The table is a separate block; a blank separator must not become a
      // standalone whitespace-only rich_text block before or after it.
      if (!prose.trim()) prose = '';
      flush();
      sections.push(...tableSections(table));
      i = table.end - 1;
      while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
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

const cellSeparator = ' · ';
const cellElements = cell => cell.type === 'raw_text' ? [textElement(cell.text)] : cell.elements[0].elements;
const rowText = row => row.map(cell => cellElements(cell).map(fallbackElement).join('')).join(cellSeparator);

function tableCell(value, header) {
  const elements = inline(value, header ? { bold: true } : {});
  if (!elements.length) return { type: 'raw_text', text: ' ' };
  if (elements.length === 1 && elements[0].type === 'text' && !elements[0].style) {
    return { type: 'raw_text', text: elements[0].text };
  }
  return { type: 'rich_text', elements: [section(elements)] };
}

// Split on row boundaries, repeating the column labels on each Slack page.
// The escaped fallback budget is stricter than Slack's 10,000 table characters.
function tableSections({ rows, settings }) {
  const asLines = () => rows.map((row, i) => section(inline(row.join(cellSeparator), i ? {} : { bold: true })));
  if (settings.length > 20) return asLines();
  const header = rows[0].map(value => tableCell(value, true));
  const title = rowText(header);
  if (title.length > TEXT_BUDGET / 2 || header.some(c => cellElements(c).length > MAX_SECTION_ELEMENTS)) return asLines();
  const pages = [];
  let page = [header], text = title;
  const save = () => pages.push({ type: 'table', text,
    block: { type: 'table', column_settings: settings, rows: page } });
  for (let index = 1; index < rows.length; index++) {
    const row = rows[index].map(value => tableCell(value, false));
    const line = '\n' + rowText(row);
    if (title.length + line.length > TEXT_BUDGET || row.some(c => cellElements(c).length > MAX_SECTION_ELEMENTS)) {
      return asLines();
    }
    if (page.length === 100 || text.length + line.length > TEXT_BUDGET) {
      save();
      page = [header];
      text = title;
    }
    page.push(row);
    text += line;
  }
  save();
  return pages;
}

// Use only after Slack has explicitly rejected a native table. Keep links and
// literal text in rich-text elements so user-supplied mention syntax stays inert.
export function withoutTables(blocks) {
  return blocks.map(block => block.type !== 'table' ? block : {
    type: 'rich_text',
    elements: block.rows.map(row => section(row.flatMap((cell, index) =>
      index ? [textElement(cellSeparator), ...cellElements(cell)] : cellElements(cell)))),
  });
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

// Keep room for a full link and grapheme in the plain-text fallback even at extreme depth.
const listPrefix = list => !list ? '' : '  '.repeat(Math.min(list.indent, 8)) +
  (list.number === undefined ? '• ' : list.number + '. ');

// Pack individual items first. Each change of indentation starts a sibling Slack list.
function richSections(items) {
  const result = [];
  for (const item of items) {
    if (!item.list) { result.push(item); continue; }
    const { indent, number } = item.list;
    const style = number === undefined ? 'bullet' : 'ordered';
    const last = result.at(-1);
    if (last?.type !== 'rich_text_list' || last.indent !== indent || last.style !== style ||
        (style === 'ordered' && last.offset + last.elements.length + 1 !== number)) {
      result.push({ type: 'rich_text_list', style, indent, elements: [],
        ...(style === 'ordered' ? { offset: number - 1 } : {}) });
    }
    result.at(-1).elements.push(section(item.elements));
  }
  return result;
}

// Standalone blocks divide the surrounding rich text without changing order.
function messageBlocks(items) {
  const blocks = [];
  let group = [];
  function flush() {
    if (group.length) blocks.push({ type: 'rich_text', elements: richSections(group) });
    group = [];
  }
  for (const item of items) {
    if (item.block) { flush(); blocks.push(item.block); }
    else group.push(item);
  }
  flush();
  return blocks;
}

// Split the already parsed text, retaining styles and code blocks across messages.
// The fallback budget includes entity expansion, URLs and line separators.
function pack(sections) {
  const messages = [];
  let current = [], chars = 0, fallbackChars = 0, nodes = 0, active;
  const flush = () => {
    if (current.length) messages.push({
      text: current.map(item => item.block ? item.text :
        listPrefix(item.list) + item.elements.map(fallbackElement).join('')).join('\n'),
      blocks: messageBlocks(current),
      mrkdwn: true, parse: 'none', unfurl_links: false, unfurl_media: false,
    });
    current = []; chars = fallbackChars = nodes = 0; active = undefined;
  };
  for (const source of sections) {
    active = undefined;
    if (source.block) {
      if ((source.type === 'table' && current.some(item => item.type === 'table')) || current.length >= MAX_SECTIONS ||
          fallbackChars + 1 + source.text.length > TEXT_BUDGET) flush();
      const size = source.text.length + (current.length ? 1 : 0);
      current.push(source);
      chars += size;
      fallbackChars += size;
      continue;
    }
    let list = source.list;
    if (list && current.length) {
      // Move a whole item to the next message if the current one lacks room.
      const cost = source.elements.reduce((n, e) => n + fallbackElement(e).length, listPrefix(list).length);
      if ((cost <= TEXT_BUDGET && fallbackChars + 1 + cost > TEXT_BUDGET) ||
          nodes + 1 + source.elements.length > MAX_ELEMENTS) flush();
    }
    for (const element of source.elements) {
      const content = element.type === 'user' ? [`<@${element.user_id}>`]
        : element.type === 'message_mention' ? [element.text] : textUnits(element.text);
      let offset = 0;
      while (offset < content.length) {
        const separator = active || !current.length ? 0 : 1;
        const markerCost = listPrefix(list).length;
        const linkCost = element.type === 'link' ? escape(element.url).length + 3 : 0;
        if ((!active && current.length >= MAX_SECTIONS) || nodes + (list ? 1 : 0) >= MAX_ELEMENTS ||
            (active && active.elements.length >= MAX_SECTION_ELEMENTS) ||
            chars + separator + content[offset].length > TEXT_BUDGET ||
            fallbackChars + separator + markerCost + linkCost + (element.type === 'user'
              ? content[offset].length : escape(content[offset]).length) > TEXT_BUDGET) {
          flush(); continue;
        }
        if (!active) {
          active = { type: source.type, elements: [] };
          if (list) {
            active.list = list;
            nodes++; // The list item itself wraps the inline elements.
            fallbackChars += markerCost;
            list = undefined; // Continuations of oversized items must not gain a new marker.
          }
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
        // Quote the request verbatim. Only the answer goes through Markdown parsing.
        sections.push(prompt.length
          ? { type: 'rich_text_quote', elements: [textElement(prompt)] }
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
