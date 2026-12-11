import { readFile, mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import {readCredentials} from './linux/credentials.mjs';
import {readPrivateJson} from './linux/files.mjs';

export const dataDir = fileURLToPath(new URL('../.agent-local/', import.meta.url));
export async function readJson(path, fallback) {
  try { return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
export async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temp, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(value, null, 2)); await file.sync(); }
    finally { await file.close(); }
    await rename(temp, path);
  } finally { await unlink(temp).catch(() => {}); }
}
export function validateOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('An HTTPS Site origin is required.');
  return url.origin;
}
export class RelayClient {
  constructor({ origin, token, siteAccessToken, fetch = globalThis.fetch }) {
    this.origin = validateOrigin(origin); this.token=token; this.siteAccessToken=siteAccessToken; this.fetch=fetch;
  }
  async post(path, body) {
    if (!/^\/api\/relay\/device\/[a-z]+$/.test(path)) throw new Error('Invalid relay route.');
    const r=await this.fetch(this.origin+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(25_000),
      headers:{'content-type':'application/json',...(this.token?{authorization:`Bearer ${this.token}`} : {}),
        ...(this.siteAccessToken?{'OAI-Sites-Authorization':`Bearer ${this.siteAccessToken}`} : {})},body:JSON.stringify(body)});
    let data; try { data=await r.json(); } catch { throw new Error('Relay did not return JSON; check the Site access settings.'); }
    if (!r.ok) { const error=new Error(`Relay request rejected (${r.status}).`); error.status=r.status; error.code=/^[a-z_]+$/.test(data.error||'')?data.error:'relay_error'; throw error; }
    return data;
  }
}
export async function loadRuntime() {
  const config=process.platform==='linux'?await readPrivateJson(join(dataDir,'config.json')):await readJson(join(dataDir,'config.json'));
  if(process.platform==='linux') {
    const secrets=await readCredentials(dataDir);
    if(!config?.deviceId)throw new Error('Pair this work PC first.');
    return {config,client:new RelayClient({origin:config.origin,token:secrets.deviceToken,siteAccessToken:secrets.siteAccessToken})};
  }
  if(!config || !process.env.NOTEX_RELAY_DEVICE_TOKEN) throw new Error('Run agent/scripts/Start.ps1 after pairing this PC.');
  const client=new RelayClient({origin:config.origin,token:process.env.NOTEX_RELAY_DEVICE_TOKEN,siteAccessToken:process.env.NOTEX_RELAY_SITE_ACCESS_TOKEN});
  return {config,client};
}
