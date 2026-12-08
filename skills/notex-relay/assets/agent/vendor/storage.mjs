import { mkdir, readFile, open, rename, readdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
export const dataRoot = process.env.NOTEX_DATA_DIR || join(projectRoot, '.local');
export const validThreadId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(value) && !Object.hasOwn(Object.prototype, value);
export async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
export async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(value, null, 2));
      await handle.sync();
    } finally { await handle.close(); }
    await rename(temp, path);
  } finally { await unlink(temp).catch(() => {}); }
}
export async function enqueue(root, value) {
  const name = `${Date.now()}-${randomUUID()}.json`;
  await atomicJson(join(root, 'inbox', name), value);
  return name;
}

export const subscriptionToken = subscription => subscription.notificationToken || `legacy-${subscription.id}`;

function pausePath(root, id, token) {
  if (!validThreadId(id)) throw new Error('Invalid Codex thread ID');
  if (typeof token !== 'string' || !token || token.length > 512) throw new Error('Invalid notification token');
  const key = createHash('sha256').update(JSON.stringify([id, token])).digest('hex');
  return join(root, 'subscription-pauses', `${key}.json`);
}

// Never rewrite the subscription when consuming or muting an observed grant.
// A concurrent explicit registration gets a fresh token, so an old pause cannot
// disable it or restore permissions from a stale copy of the subscription.
export async function pauseSubscription(root, id, token) {
  await atomicJson(pausePath(root, id, token), { id, notificationToken: token });
}

async function effectiveSubscription(root, subscription) {
  if (!subscription) return undefined;
  const token = subscriptionToken(subscription);
  const paused = await readJson(pausePath(root, subscription.id, token));
  const repliesEnabled = subscription.repliesEnabled ?? Boolean(subscription.enabled || subscription.mode === 'once');
  return { ...subscription, mode: subscription.mode || 'continuous', repliesEnabled,
    ...(paused?.id === subscription.id && paused.notificationToken === token ? { enabled: false } : {}) };
}

export async function subscriptions(root) {
  const folder = join(root, 'subscriptions');
  await mkdir(folder, { recursive: true });
  const entries = await readdir(folder);
  const result = [];
  for (const entry of entries.filter(name => name.endsWith('.json'))) {
    const subscription = await readJson(join(folder, entry));
    if (validThreadId(subscription?.id)) result.push(await effectiveSubscription(root, subscription));
  }
  return result;
}
export async function subscriptionFor(root, id) {
  if (!validThreadId(id)) return undefined;
  return effectiveSubscription(root, await readJson(join(root, 'subscriptions', `${id}.json`)));
}
export async function setSubscription(root, subscription) {
  if (!validThreadId(subscription.id)) throw new Error('Invalid Codex thread ID');
  await atomicJson(join(root, 'subscriptions', `${subscription.id}.json`), subscription);
}
