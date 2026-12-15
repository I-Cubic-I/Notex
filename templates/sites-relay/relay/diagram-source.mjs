// Only render closed Mermaid fences in the answer. Neither source code nor
// presentation state belongs on an external diagram service.
const HEADER = /^(?:(?:flowchart|graph)\s+(?:TD|TB|LR|RL|BT)|stateDiagram(?:-v2)?|sequenceDiagram|classDiagram|erDiagram|xychart(?:-beta)?(?:\s+(?:horizontal|vertical))?)\s*(?:;|\n)/i;
const flow = /^(?:flowchart|graph)\s/i;

export function diagramSource(code) {
  if (code.length > 2400 || /%%\s*\{|[\0-\x08\x0b\x0c\x0e-\x1f]|(?:url\s*\(|@import|<\s*(?:img|image|script|foreignObject|svg)\b)/i.test(code)) return null;
  let body = code.replace(/^\s*%%[^\n]*/gm, '').trim().normalize('NFC');
  if (!HEADER.test(body) || /(?:^|[\n;])\s*(?:click|link|href|callback)\s/i.test(body)) return null;

  // The layout library treats the dashes in A-->B as part of the identifier.
  // Leave quoted strings, bracketed labels and edge captions alone.
  if (flow.test(body)) {
    let out = '', depth = 0, quoted = false, caption = false;
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (c === '"' && body[i-1] !== '\\') quoted = !quoted;
      if (!depth && !quoted && c === '|') caption = !caption;
      if (!quoted && !caption) {
        if ('[({'.includes(c)) depth++;
        if ('])}'.includes(c) && --depth < 0) return null;
        if (!depth && c === ';') { out += '\n'; continue; }
        if (!depth && '-=<'.includes(c)) {
          const arrow = /^<?(?:--+>|==+>|-\.+->|---+|===+)(?:[ \t]*(?=\|))?/.exec(body.slice(i));
          if (arrow) {
            i += arrow[0].length - 1;
            out += ' ' + arrow[0].trim() + (body[i+1] === '|' ? '' : ' ');
            continue;
          }
        }
      }
      out += c;
    }
    if (depth || quoted || caption) return null;
    body = out;
  }
  if (body.split('\n').length > 65 || (body.match(/(?:->|=>|\.>|---|===|&|--|<:)/g) ?? []).length > 90) return null;
  return body;
}
