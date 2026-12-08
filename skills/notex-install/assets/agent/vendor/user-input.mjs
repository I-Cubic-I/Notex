import { createHash } from 'node:crypto';

export const NUMBER_REACTIONS = Object.freeze(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'keycap_ten']);
const other = /^(?:other|something else|custom(?: answer)?|기타|직접\s*입력)(?:\s*\([^)]*\)|\s*[:：].*)?$/i;
const text = (value, max = 4000) => typeof value === 'string' && value.trim() && value.length <= max;
const requestId = value => (typeof value === 'string' && text(value, 512)) || (Number.isSafeInteger(value) && value >= 0);

// Only public, structured user questions are copied. Approval requests, tool
// arguments, transcripts and secret input fields never enter the Slack bridge.
export function pendingUserInputs(state, conversationId) {
  if (!state || (state.id !== undefined && state.id !== conversationId) || !Array.isArray(state.requests) || state.requests.length > 10000) return null;
  const result = [];
  for (const request of state.requests) {
    if (request?.method !== 'item/tool/requestUserInput' || request.completed === true) continue;
    const p = request.params;
    if (!requestId(request.id) || !p || p.threadId !== conversationId || !text(p.turnId, 512) ||
        !Array.isArray(p.questions) || !p.questions.length || p.questions.length > 20) continue;
    const questions = [];
    for (const q of p.questions) {
      if (!q || q.isSecret === true || q.isMultiSelect === true || !text(q.id, 512) || !text(q.question) ||
          (q.options != null && !Array.isArray(q.options))) break;
      const options = q.options ?? [];
      if (options.length > 20 || options.some(o => !o || !text(o.label, 500) ||
          (o.description != null && (typeof o.description !== 'string' || o.description.length > 2000)))) break;
      const choices = options.filter(o => !other.test(o.label.trim())).map(o => ({ label: o.label, description: o.description || '' }));
      if (choices.length > NUMBER_REACTIONS.length || new Set(choices.map(o => o.label)).size !== choices.length) break;
      questions.push({ id: q.id, question: q.question, options: choices,
        allowFreeform: q.isOther === true || !options.length || choices.length !== options.length });
    }
    if (questions.length !== p.questions.length || new Set(questions.map(q => q.id)).size !== questions.length) continue;
    result.push({ requestId: request.id, turnId: p.turnId, questions });
  }
  return result;
}

export const inputFingerprint = request => createHash('sha256').update(JSON.stringify(request)).digest('hex');

// Nested request patches cause a fresh owner snapshot. This keeps the retained
// schema small and never applies arbitrary request/tool payloads locally.
export class UserInputState {
  constructor(id) { this.id = id; this.requests = null; this.revision = -1; this.needsSnapshot = false; }
  accept(change) {
    if (!change || !Number.isSafeInteger(change.revision) || change.revision < 0 || change.revision < this.revision) return;
    if (change.revision === this.revision && this.requests !== null) return;
    const previous = this.revision;
    this.revision = change.revision;
    if (change.type === 'snapshot') {
      this.requests = pendingUserInputs(change.conversationState, this.id);
      this.needsSnapshot = false;
      return;
    }
    if (change.type !== 'patches' || this.requests === null || change.baseRevision !== previous ||
        change.revision !== previous + 1 || !Array.isArray(change.patches) ||
        change.patches.some(p => !Array.isArray(p?.path) || !p.path.length || p.path[0] === 'requests')) {
      this.requests = null;
      this.needsSnapshot = true;
    }
  }
  get current() { return { known: this.requests !== null, requests: this.requests === null ? [] : structuredClone(this.requests) }; }
}

export function renderInputQuestion(record, ownerUserId, botUserId, { mention = true } = {}) {
  const q = record.request.questions[record.index];
  const lines = [`선택이 필요합니다 (${record.index + 1}/${record.request.questions.length})`, q.question];
  q.options.forEach((option, index) => lines.push(`${index + 1}. ${option.label}${option.description ? ` — ${option.description}` : ''}`));
  if (q.options.length) lines.push('해당 번호 이모지를 눌러 답하세요.');
  if (q.allowFreeform) lines.push('기타·직접 입력: 이 스레드에서 @Notex를 멘션해 답을 적어 주세요.');
  const body = lines.join('\n');
  const elements = [...(mention ? [{ type: 'user', user_id: ownerUserId }, { type: 'text', text: '\n' }] : [])];
  const sections = [];
  const chars = [...body];
  for (let i = 0; i < chars.length; i += 2500) sections.push({ type: 'rich_text_section', elements: [
    ...(i === 0 ? elements : []), { type: 'text', text: chars.slice(i, i + 2500).join('') },
  ] });
  return { text: `${mention ? `<@${ownerUserId}>\n` : ''}${body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}`,
    blocks: [{ type: 'rich_text', elements: sections }],
    mrkdwn: false, parse: 'none', unfurl_links: false, unfurl_media: false };
}
