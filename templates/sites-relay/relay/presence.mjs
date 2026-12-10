// Two maximum (60-second) polling intervals, shared by the dashboard and Slack.
export const DEVICE_ONLINE_WINDOW_MS = 120_000;

/** @param {number|null} lastSeen @param {number} now */
export function hasRecentHeartbeat(lastSeen, now) {
  return lastSeen !== null && Number.isFinite(lastSeen) && now - lastSeen < DEVICE_ONLINE_WINDOW_MS;
}
