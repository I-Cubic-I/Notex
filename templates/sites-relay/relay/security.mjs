const encoder = new TextEncoder();
export async function sha256(value) { return hex(await crypto.subtle.digest('SHA-256', encoder.encode(value))); }
function hex(value) { return Array.from(new Uint8Array(value), x => x.toString(16).padStart(2, '0')).join(''); }
export function randomToken() { return hex(crypto.getRandomValues(new Uint8Array(32))); }
export function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
}
export async function signSlack(secret, timestamp, body) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `v0=${hex(await crypto.subtle.sign('HMAC', key, encoder.encode(`v0:${timestamp}:${body}`)))}`;
}
export async function verifySlack(request, body, secret, now) {
  const timestamp = request.headers.get('x-slack-request-timestamp');
  if (!secret || !/^\d{10,}$/.test(timestamp || '') || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  return equal(request.headers.get('x-slack-signature'), await signSlack(secret, timestamp, body));
}
export function isAdmin(request, env) {
  const id=request.headers.get('oai-authenticated-user-id');
  if(!id) return false;
  if(env.NOTEX_ADMIN_USER_ID) return equal(id,env.NOTEX_ADMIN_USER_ID);
  return Boolean(env.NOTEX_ADMIN_EMAIL && equal(request.headers.get('oai-authenticated-user-email')?.toLowerCase(),env.NOTEX_ADMIN_EMAIL.toLowerCase()));
}
export function sameOrigin(request) { return request.headers.get('origin') === new URL(request.url).origin; }
export async function boundedText(request, maximum = 512 * 1024) {
  if (Number(request.headers.get('content-length')) > maximum) throw new Error('body_too_large');
  if (!request.body) return '';
  const reader = request.body.getReader(); const chunks = []; let size = 0;
  while (true) {
    const { value, done } = await reader.read(); if (done) break;
    size += value.byteLength;
    if (size > maximum) { await reader.cancel(); throw new Error('body_too_large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
