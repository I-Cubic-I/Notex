import { open, readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { validThreadId } from './storage.mjs';
import { cleanRequestText } from './requests.mjs';

const within = (root, path) => {
  const suffix = relative(root, path);
  return suffix !== '' && !suffix.startsWith('..') && !isAbsolute(suffix);
};
const bounded = (value, fallback, maximum) => Number.isSafeInteger(value) && value > 0
  ? Math.min(value, maximum) : fallback;
const maxProgressEntries = 512;
const maxProgressBytes = 512 * 1024;
const isoTimestamp = value => {
  const time = typeof value === 'string' ? Date.parse(value) : value;
  return Number.isFinite(time) && Math.abs(time) <= 8640000000000000 ? new Date(time).toISOString() : undefined;
};
const eventTimestamp = (record, seconds, preferSeconds = false) => {
  const explicit = Number.isFinite(seconds) ? isoTimestamp(seconds * 1000) : undefined;
  const envelope = isoTimestamp(record.timestamp);
  return preferSeconds ? explicit ?? envelope : envelope ?? explicit;
};
const progressView = (id, turnId, progress) => {
  if (!progress) return;
  const result = { id, turnId, complete: progress.complete, entries: structuredClone(progress.entries), truncated: progress.truncated };
  if (progress.startedAt) result.startedAt = progress.startedAt;
  if (progress.completedAt) result.completedAt = progress.completedAt;
  if (progress.startedAt && progress.completedAt) {
    const duration = Date.parse(progress.completedAt) - Date.parse(progress.startedAt);
    if (duration >= 0) result.durationMs = duration;
  }
  return result;
};

// Completion hooks use argv on Windows, which can exceed its command-line limit.
// Read only an explicitly identified turn as a recovery/public progress source.
// Reasoning, tools, unknown message phases, and other turns never supply progress.
export class CompletionReader {
  constructor({ sessionsRoot = join(homedir(), '.codex', 'sessions'),
    maxReadBytes = 64 * 1024 * 1024, maxLineBytes = 4 * 1024 * 1024,
    pathRetryMs = 10000, maxEntries = 50000, now = Date.now } = {}) {
    this.sessionsRoot = resolve(sessionsRoot);
    this.maxReadBytes = bounded(maxReadBytes, 64 * 1024 * 1024, 64 * 1024 * 1024);
    this.maxLineBytes = bounded(maxLineBytes, 4 * 1024 * 1024, 4 * 1024 * 1024);
    this.pathRetryMs = bounded(pathRetryMs, 10000, 60000);
    this.maxEntries = bounded(maxEntries, 50000, 100000);
    this.now = now;
    this.paths = new Map();
    this.reads = new Map();
  }

  async locateCandidates(id) {
    const cached = this.paths.get(id);
    if (cached && this.now() < cached.retryAt) return cached.paths;
    const root = await realpath(this.sessionsRoot);
    const pending = [{ path: root, depth: 0 }];
    let seen = 0;
    const found = [];
    while (pending.length && seen < this.maxEntries) {
      const current = pending.pop();
      const entries = await readdir(current.path, { withFileTypes: true });
      // Date folders sort newest first. Never follow directory or file symlinks.
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (++seen > this.maxEntries) break;
        const path = join(current.path, entry.name);
        if (entry.isDirectory() && current.depth < 3 && /^\d{2,4}$/.test(entry.name)) {
          pending.push({ path, depth: current.depth + 1 });
        } else if (entry.isFile() && entry.name.startsWith('rollout-') &&
          new RegExp(`-${id}(?:_[a-zA-Z0-9][a-zA-Z0-9_-]{7,159})?\\.jsonl$`).test(entry.name)) {
          const canonical = await realpath(path);
          if (!within(root, canonical)) continue;
          if (!found.includes(canonical)) found.push(canonical);
          if (found.length > 16) return;
        }
      }
    }
    if (pending.length || seen > this.maxEntries) return;
    this.paths.set(id, { paths: found, retryAt: this.now() + this.pathRetryMs });
    return found;
  }

  async locate(id) {
    if (!validThreadId(id)) return;
    const paths = await this.locateCandidates(id);
    return paths?.length === 1 ? paths[0] : undefined;
  }

  async read({ id, turnId } = {}) {
    const snapshot = await this.scan({ id, turnId });
    return snapshot?.result && structuredClone(snapshot.result);
  }

  async readProgress({ id, turnId } = {}) {
    const snapshot = await this.scan({ id, turnId });
    return progressView(id, turnId, snapshot?.progress);
  }

  async scan({ id, turnId } = {}) {
    if (!validThreadId(id) || !validThreadId(turnId)) return;
    let paths;
    try { paths = await this.locateCandidates(id); }
    catch { return; }
    if (!paths) return;
    const snapshots = [];
    for (const path of paths) {
      const snapshot = await this.scanPath({ id, turnId, path });
      if (snapshot) snapshots.push(snapshot);
    }
    // Select by an explicit completed turn, never by filename date or mtime.
    // Conflicting/duplicate completion sources remain unavailable.
    const completed = snapshots.filter(snapshot => snapshot.result);
    if (completed.length) return completed.length === 1 ? completed[0] : undefined;
    const progress = snapshots.filter(snapshot => snapshot.progress);
    return progress.length === 1 ? progress[0] : undefined;
  }

  async scanPath({ id, turnId, path }) {
    let handle;
    try {
      const root = await realpath(this.sessionsRoot);
      if (!within(root, await realpath(path))) return;
      const metadata = await stat(path);
      if (!metadata.isFile()) return;
      const key = `${id}:${turnId}:${path}`;
      const prior = this.reads.get(key);
      const signature = `${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeMs}:${metadata.ctimeMs}`;
      if (prior?.path === path && prior.signature === signature) return prior;
      handle = await open(path, 'r');
      if (!await this.identified(handle, id, metadata.size)) return;
      const append = prior?.path === path && prior.dev === metadata.dev && prior.ino === metadata.ino &&
        metadata.size > prior.size && metadata.mtimeMs >= prior.mtimeMs &&
        prior.boundary.equals(await this.boundary(handle, prior.offset));
      let start = append ? prior.offset : Math.max(0, metadata.size - this.maxReadBytes);
      let context = append ? { ...prior.context } : {};
      let progress = append && prior.progress ? { ...prior.progress, entries: [...prior.progress.entries],
        seenIds: new Set(prior.progress.seenIds) } : undefined;
      let incompletePrefix = append ? prior.incompletePrefix : start > 0;
      let sessionMismatch = append ? prior.sessionMismatch : false;
      if (metadata.size - start > this.maxReadBytes) {
        start = metadata.size - this.maxReadBytes;
        context = {};
        progress = undefined;
        incompletePrefix = true;
      }
      let result = append ? prior.result : undefined;
      const invalidate = () => {
        context = {};
        if (!progress?.complete) progress = undefined;
        incompletePrefix = true;
      };
      const apply = line => {
        let record;
        try { record = JSON.parse(line); }
        catch { invalidate(); return; }
        const payload = record?.payload;
        if (!payload || typeof payload !== 'object') return;
        if (record.type === 'session_meta' && (payload.id !== id ||
          (payload.session_id !== undefined && payload.session_id !== id))) {
          sessionMismatch = true;
          context = {}; progress = undefined; result = undefined;
        }
        if (sessionMismatch) return;
        if (record.type === 'turn_context' || (record.type === 'event_msg' && payload.type === 'task_started')) {
          const next = payload.turn_id;
          const started = record.type === 'event_msg';
          if (next !== context.turnId) {
            context = { turnId: next };
            if (!progress?.complete) progress = undefined;
          }
          if (record.type === 'turn_context' && typeof payload.cwd === 'string') context.cwd = payload.cwd;
          if (next === turnId && !progress) {
            progress = { complete: false, entries: [], truncated: !started && incompletePrefix,
              bytes: 0, seenIds: new Set(), capped: false };
          }
          if (next === turnId && started && progress && !progress.complete && !progress.startedAt) {
            progress.startedAt = eventTimestamp(record, payload.started_at, true);
          }
          return;
        }
        if (record.type === 'event_msg' && payload.type === 'task_complete') {
          if (payload.turn_id === turnId && typeof payload.last_agent_message === 'string' && payload.last_agent_message.length > 0) {
            let timestamp = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
            if (!Number.isFinite(timestamp) && Number.isFinite(payload.completed_at)) timestamp = payload.completed_at * 1000;
            if (Number.isFinite(timestamp) && Math.abs(timestamp) <= 8640000000000000) {
              result = { id, turnId, text: payload.last_agent_message, ...(context.cwd ? { cwd: context.cwd } : {}),
                inputMessages: context.turnId === turnId && typeof context.input === 'string' ? [context.input] : [],
                receivedAt: new Date(timestamp).toISOString() };
            }
          }
          if (payload.turn_id === turnId && context.turnId === turnId && progress && !progress.complete) {
            progress.complete = true;
            progress.completedAt = eventTimestamp(record, payload.completed_at);
          }
          if (payload.turn_id === context.turnId) context = {};
          return;
        }
        if (context.turnId !== turnId) return;
        if (record.type === 'response_item' && payload.type === 'message' && payload.role === 'assistant') {
          if (!progress || progress.complete || progress.capped ||
            (payload.turn_id !== undefined && payload.turn_id !== turnId)) return;
          // A message must explicitly identify the public commentary channel.
          // Conflicting or unknown phases are not treated as public messages.
          const commentary = (payload.phase === 'commentary' &&
              (payload.channel === undefined || payload.channel === 'commentary')) ||
            (payload.channel === 'commentary' && payload.phase === undefined);
          if (!commentary || !Array.isArray(payload.content)) return;
          const text = payload.content.filter(item => item?.type === 'output_text' && typeof item.text === 'string')
            .map(item => item.text).join('');
          if (!text.length) return;
          const sourceId = typeof payload.id === 'string' ? payload.id : typeof record.id === 'string' ? record.id : undefined;
          const recordId = sourceId === undefined ? undefined : createHash('sha256').update(sourceId).digest('hex');
          if (recordId && progress.seenIds.has(recordId)) return;
          const bytes = Buffer.byteLength(text, 'utf8');
          if (progress.entries.length >= maxProgressEntries || progress.bytes + bytes > maxProgressBytes) {
            progress.truncated = true;
            progress.capped = true;
            return;
          }
          const entry = { text };
          const at = isoTimestamp(record.timestamp);
          if (at) entry.at = at;
          progress.entries.push(entry);
          progress.bytes += bytes;
          if (recordId) progress.seenIds.add(recordId);
          return;
        }
        // Native clients can append tool-question replies and steering messages
        // to the same turn. Keep the first actual request, not those additions.
        if (context.inputCaptured) return;
        if (record.type === 'event_msg' && payload.type === 'user_message') {
          if (payload.turn_id !== undefined && payload.turn_id !== turnId) return;
          if (typeof payload.message !== 'string') {
            context.inputCaptured = true;
            return;
          }
          const input = cleanRequestText(payload.message);
          if (typeof input === 'string') {
            context.input = input;
            context.inputCaptured = true;
          }
        } else if (record.type === 'response_item' && payload.type === 'message' && payload.role === 'user') {
          if (payload.turn_id !== undefined && payload.turn_id !== turnId) return;
          // Preserve original text after removing the IDE envelope. An invalid
          // original cannot safely fall back to a later, unrelated user input.
          const content = payload.content;
          if (!Array.isArray(content) || content.length === 0 ||
            !content.every(item => item?.type !== 'input_text' || typeof item.text === 'string')) {
            context.inputCaptured = true;
            return;
          }
          const input = cleanRequestText(content.filter(item => item?.type === 'input_text').map(item => item.text).join(''));
          if (typeof input === 'string') {
            context.input = input;
            context.inputCaptured = true;
          }
        }
      };
      const offset = await this.lines(handle, start, metadata.size, apply, invalidate);
      const snapshot = { path, signature, dev: metadata.dev, ino: metadata.ino, size: metadata.size,
        mtimeMs: metadata.mtimeMs, offset, boundary: await this.boundary(handle, offset), context, result, progress,
        incompletePrefix, sessionMismatch };
      this.reads.set(key, snapshot);
      // Only a small number of session/turn pairs are polled by the bridge.
      if (this.reads.size > 128) this.reads.delete(this.reads.keys().next().value);
      return snapshot;
    } catch {
      // Missing, rotating, malformed, or inaccessible rollouts are unavailable.
      this.paths.delete(id);
      return;
    } finally { await handle?.close().catch(() => {}); }
  }

  async boundary(handle, offset) {
    const buffer = Buffer.alloc(Math.min(offset, 512));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset - buffer.length);
    return buffer.subarray(0, bytesRead);
  }

  async identified(handle, id, size) {
    const buffer = Buffer.alloc(Math.min(size, this.maxLineBytes + 1));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const newline = buffer.subarray(0, bytesRead).indexOf(10);
    if (newline < 0 || newline > this.maxLineBytes) return false;
    let record;
    try { record = JSON.parse(buffer.subarray(0, newline).toString('utf8').replace(/^\uFEFF/, '')); }
    catch { return false; }
    return record?.type === 'session_meta' && record.payload?.id === id &&
      (record.payload.session_id === undefined || record.payload.session_id === id);
  }

  async lines(handle, start, end, apply, invalid) {
    const buffer = Buffer.alloc(Math.min(64 * 1024, this.maxReadBytes));
    let position = start;
    let offset = start;
    let parts = [];
    let length = 0;
    let dropping = false;
    if (start > 0) {
      const previous = Buffer.alloc(1);
      await handle.read(previous, 0, 1, start - 1);
      dropping = previous[0] !== 10;
      if (dropping) invalid();
    }
    while (position < end) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, end - position), position);
      if (!bytesRead) break;
      let segment = 0;
      for (let cursor = 0; cursor < bytesRead; cursor++) {
        if (buffer[cursor] !== 10) continue;
        const chunk = buffer.subarray(segment, cursor);
        if (!dropping && length + chunk.length <= this.maxLineBytes) {
          parts.push(chunk);
          apply(Buffer.concat(parts, length + chunk.length).toString('utf8'));
        } else invalid();
        offset = position + cursor + 1;
        parts = []; length = 0; dropping = false;
        segment = cursor + 1;
      }
      const remainder = buffer.subarray(segment, bytesRead);
      if (!dropping && length + remainder.length <= this.maxLineBytes) {
        parts.push(Buffer.from(remainder));
        length += remainder.length;
      } else { parts = []; length = 0; dropping = true; }
      position += bytesRead;
    }
    // A partial final JSON line is not a completion. Re-read it after append.
    return offset;
  }
}
