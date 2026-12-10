import { setTimeout as delay } from 'node:timers/promises';

export const ACTIVE_POLL_MS = 10_000;
export const MAX_POLL_MS = 60_000;

// Elapsed idle time is process-local and monotonic. Restarting starts fast.
export class AdaptivePolling {
  constructor({ now = () => performance.now() } = {}) {
    this.now = now;
    this.lastActivity = now();
  }
  touch() { this.lastActivity = this.now(); }
  interval({ active = false, serverMinimumMs = ACTIVE_POLL_MS } = {}) {
    if (active) this.touch();
    const idleMs = Math.max(0, this.now() - this.lastActivity);
    const idleInterval = idleMs >= 30 * 60_000 ? MAX_POLL_MS : idleMs >= 5 * 60_000 ? 30_000 : ACTIVE_POLL_MS;
    const minimum = Number.isFinite(serverMinimumMs) ? Math.max(ACTIVE_POLL_MS, serverMinimumMs) : ACTIVE_POLL_MS;
    return Math.min(MAX_POLL_MS, Math.max(idleInterval, minimum));
  }
}

// This only samples local state. It does not add HTTP requests during idle waits.
// Registration changes and new/working turns wake the next cloud poll early.
export function localActivity(registrations, current) {
  const sessions = registrations.filter(s => s.mode !== 'off').map(s => {
    const activity = current(s.conversationId);
    return { id: s.id, conversationId: s.conversationId, mode: s.mode, pinnedTurnId: s.pinnedTurnId,
      turnId: activity.known ? activity.turnId : undefined, working: Boolean(activity.known && activity.working) };
  }).sort((a,b) => a.id.localeCompare(b.id));
  return { working: sessions.some(s => s.working), signature: JSON.stringify(sessions) };
}

export async function waitForNextPoll({ milliseconds, signal, readActivity,
  now = () => performance.now(), sleep = (ms, signal) => delay(ms, undefined, { signal }) }) {
  const deadline = now() + milliseconds;
  while (!signal?.aborted) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    try { await sleep(Math.min(ACTIVE_POLL_MS, remaining), signal); }
    catch (error) { if (signal?.aborted) return false; throw error; }
    if (signal?.aborted) return false;
    if (readActivity && await readActivity()) return true;
  }
  return false;
}
