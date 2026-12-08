const IDE_HEADER = '# Context from my IDE setup:';
const IDE_SECTION = /^(?:\r?\n)*## (?:Active file:|Active selection of the file:|Open tabs:)/;
const AUXILIARY_ENVELOPE = /^<(send_user_message_question_reply|environment_context|turn_aborted|recommended_plugins)>[\s\S]*?<\/\1>/;

function isAuxiliaryOnly(value) {
  let rest = value.trim();
  let matched = false;
  while (rest) {
    const envelope = AUXILIARY_ENVELOPE.exec(rest);
    if (!envelope) return false;
    matched = true;
    rest = rest.slice(envelope[0].length).trim();
  }
  return matched;
}

// The IDE prepends these sections to the user's text. Recognize that leading
// envelope, not arbitrary headings, paths, quoted examples, or fenced code in
// the request itself. Only the generated heading's newline is consumed.
export function cleanRequestText(value) {
  if (typeof value !== 'string' || isAuxiliaryOnly(value)) return undefined;
  if (!value.startsWith(`${IDE_HEADER}\n`) && !value.startsWith(`${IDE_HEADER}\r\n`)) return value;
  const metadata = value.slice(IDE_HEADER.length);
  if (!IDE_SECTION.test(metadata)) return value;

  const lines = /[^\r\n]*(?:\r?\n|$)/g;
  let fence;
  let line;
  while ((line = lines.exec(metadata)) && line[0]) {
    const content = line[0].replace(/\r?\n$/, '');
    const fenceMarker = /^ {0,3}(`{3,}|~{3,})/.exec(content)?.[1];
    if (fenceMarker) {
      if (!fence) fence = fenceMarker;
      else if (fenceMarker[0] === fence[0] && fenceMarker.length >= fence.length
        && content.slice(content.indexOf(fenceMarker) + fenceMarker.length).trim() === '') fence = undefined;
    }
    if (!fence && /^## My request(?: for Codex)?:[\t ]*$/.test(content)) {
      const request = metadata.slice(line.index + line[0].length);
      return isAuxiliaryOnly(request) ? undefined : request;
    }
  }
  // A recognized context envelope without a request contains no human task.
  return undefined;
}

// Some Codex clients supply cumulative inputs without turn boundaries. Select
// ONLY the final entry; malformed or auxiliary latest input must never cause
// an older request to be forwarded. Empty user text remains an empty string.
export function latestRequestMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const latest = cleanRequestText(messages.at(-1));
  return latest === undefined ? [] : [latest];
}
