// Recognize only complete Markdown tables, never a lone pipe or a shell pipeline.
// Keep escapes for the inline formatter except for table-specific escaped pipes.
function splitRow(line) {
  const source = line.trim();
  const cells = [];
  let value = '', ticks = 0, separators = 0;
  for (let i = 0; i < source.length;) {
    const char = source[i++];
    if (char === '\\' && i < source.length && (!ticks || source[i] === '|')) {
      value += source[i] === '|' ? '|' : char + source[i];
      i++;
    } else if (char === '`') {
      const start = i - 1;
      while (source[i] === '`') i++;
      const size = i - start;
      if (!ticks) ticks = size;
      else if (ticks === size) ticks = 0;
      value += source.slice(start, i);
    } else if (char === '|' && !ticks) {
      if (i > 1) cells.push(value.trim());
      separators++;
      value = '';
    } else {
      value += char;
    }
  }
  if (value) cells.push(value.trim());
  return separators && !ticks ? cells : [];
}

export function readTable(lines, start) {
  const header = lines[start], divider = lines[start + 1];
  if (!divider || !header.includes('|') || !divider.includes('|') ||
      !/^[ \t:|\r\n-]+$/.test(divider) || /^(?: {4}|\t)/.test(header)) return;
  const labels = splitRow(header), markers = splitRow(divider);
  if (!labels.length || labels.length !== markers.length || !labels.some(Boolean) ||
      !markers.every(s => /^:?-+:?$/.test(s))) return;
  const settings = markers.map(s => ({
    align: s.endsWith(':') ? (s.startsWith(':') ? 'center' : 'right') : 'left',
    is_wrapped: true,
  }));
  const rows = [labels];
  let end = start + 2;
  while (end < lines.length && lines[end].includes('|')) {
    const line = lines[end];
    if (/^ {0,3}(?:>|`{3,}|~{3,}|#{1,6}\s|(?:[-*+•]|\d+[.)])\s)/.test(line)) break;
    const row = splitRow(line);
    if (row.length !== labels.length) break;
    rows.push(row);
    end++;
  }
  // Matching header and delimiter rows already identify a table. Data rows are optional.
  return { rows, settings, end };
}
