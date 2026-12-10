// Project only public model and usage metadata; exclude account identities and credentials.
const identifier = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/i.test(value) ? value : undefined;
const label = value => typeof value === 'string' && /^[\p{L}\p{N} ._()+/-]{1,120}$/u.test(value) ? value : undefined;
const plan = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,39}$/i.test(value) ? value : undefined;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function window(value) {
  if (!object(value) || !Number.isFinite(value.usedPercent) || value.usedPercent < 0) return null;
  const result = { usedPercent: value.usedPercent };
  if (Number.isSafeInteger(value.windowDurationMins) && value.windowDurationMins > 0) result.windowDurationMins = value.windowDurationMins;
  if (Number.isSafeInteger(value.resetsAt) && value.resetsAt >= 0) result.resetsAt = value.resetsAt;
  return result;
}

export function sanitizeAccountLimits(result) {
  if (!object(result)) return [];
  const limits = [], seen = new Set();
  const add = (value, mapId) => {
    if (!object(value) || limits.length >= 32) return;
    const primary = window(value.primary), secondary = window(value.secondary);
    if (!primary && !secondary) return;
    const limitId = identifier(value.limitId) || identifier(mapId);
    const limitName = label(value.limitName), planType = plan(value.planType);
    const key = limitId || JSON.stringify([primary, secondary]);
    if (seen.has(key)) return;
    seen.add(key);
    limits.push({ ...(limitId ? { limitId } : {}), ...(limitName ? { limitName } : {}),
      ...(planType ? { planType } : {}), primary, secondary });
  };
  if (object(result.rateLimitsByLimitId)) {
    for (const [id, value] of Object.entries(result.rateLimitsByLimitId)) add(value, id);
  }
  add(result.rateLimits);
  return limits;
}

export function sanitizeModels(result) {
  if (!Array.isArray(result?.data) || result.nextCursor) return [];
  return result.data.filter(m => !m.hidden && identifier(m.model)).map(m => ({
    model: m.model, defaultEffort: identifier(m.defaultReasoningEffort),
    efforts: (m.supportedReasoningEfforts || []).map(e => identifier(e.reasoningEffort)).filter(Boolean),
  }));
}

