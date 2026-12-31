import { open, readFile, writeFile, mkdir, realpath, readdir, unlink } from 'node:fs/promises';
import { resolve, isAbsolute, basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {atomicJson,readJson} from './local.mjs';
import {jobMatchesConnection} from './session-sync.mjs';
import {MAX_FILE,MAX_FILES} from './attachment-protocol.mjs';
const validThreadId=s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$/.test(s);

const hash = value => createHash('sha256').update(value).digest('hex');
export const folderFor = (root, id, turnId) => join(root, 'attachments', hash(`${id}:${turnId}`));

export function localLinks(text) {
  // Mask examples without changing offsets in the final answer.
  let fence;
  const masked = String(text).split(/(?<=\n)/).map(line => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = undefined; return ' '.repeat(line.length); }
    if (marker) { fence = marker; return ' '.repeat(line.length); }
    return line.replace(/(`+)[\s\S]*?\1/g, match => ' '.repeat(match.length));
  }).join('');
  const found = [];
  for (const match of masked.matchAll(/!?\[([^\]\n]+)\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)/g)) {
    let path = match[2].trim();
    if (path.startsWith('<') && path.endsWith('>')) path = path.slice(1, -1);
    else path = path.replace(/\s+"[^"\n]*"$/, '');
    const probe = path.replace(/:\d+(?::\d+)?$/, '');
    if(probe.startsWith('#'))continue;
    if (/^[a-z][a-z\d+.-]*:/i.test(probe) && !/^[a-z]:[\\/]/i.test(probe) && !probe.startsWith('file:')) continue;
    found.push({ start: match.index, end: match.index + match[0].length, label: match[1], path });
  }
  return found;
}

export async function snapshotFile(root, folder, path, cwd) {
  if (path.startsWith('file:')) path = fileURLToPath(path);
  else { try { path = decodeURIComponent(path); } catch { /* Literal filename. */ } }
  // VS Code Markdown links can use /D:/... for an absolute Windows path.
  // Strip only this drive prefix, never UNC or ordinary rooted paths.
  if (process.platform === 'win32' && /^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1);
  path = path.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, '');
  if(/:/.test(path.replace(/^[a-z]:/i,'')))throw Error('unsupported_path');
  if (/^(?:\\\\|\/\/)/.test(path) || /[\0\r\n]/.test(path)) throw Error('unsupported_path');
  if (!isAbsolute(path) && !cwd) throw Error('missing_working_directory');
  path = await realpath(isAbsolute(path) ? path : resolve(cwd, path));
  if(path.split(/[\\/]/).some(p=>['.agent-local','.receiver-local','.bridge-local','.codex','.local'].includes(p.toLowerCase()))||/^(?:\.env(?:\..*)?|secrets\.xml)$/i.test(basename(path)))throw Error('private_bridge_file');
  if (/^(?:\\\\|\/\/)/.test(path)) throw Error('unsupported_path');
  const insideData = relative(await realpath(root), path);
  if (!insideData.startsWith('..') && !isAbsolute(insideData)) throw Error('private_bridge_file');
  const file = await open(path, 'r');
  let bytes;
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size || info.size > MAX_FILE) throw Error('file_size_or_type');
    const buffer = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw Error('file_changed');
    const after=await file.stat();if(after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ctimeMs!==info.ctimeMs)throw Error('file_changed');
    bytes = buffer.subarray(0, offset);
  } finally { await file.close(); }
  await mkdir(folder, { recursive: true });
  const digest = hash(bytes);
  const blob = join(folder, `${digest}.bin`);
  await writeFile(blob, bytes);
  return { path, name: basename(path), blob, digest, size: bytes.length, status: 'pending' };
}

export async function registerAttachment(root, { id, turnId, path, cwd = process.cwd() }) {
  if (!validThreadId(id) || !validThreadId(turnId)) throw Error('Exact session and turn IDs are required.');
  const folder = folderFor(root, id, turnId);
  if(await readJson(join(folder,'bundle.json'),null))throw Error('attachment_bundle_frozen');
  const entry = await snapshotFile(root, folder, path, cwd);
  await atomicJson(join(folder, `registered-${hash(entry.path)}.json`), { id, turnId, ...entry });
  return entry.name;
}

export async function attachToConversation(root,{conversationId,path,turnId,readStatus,origin,cwd=process.cwd()}){
  if(!validThreadId(conversationId))throw Error('Exact parent conversation ID is required.');
  const registration=(await readJson(join(root,'sessions.json'),[])).find(s=>s.conversationId===conversationId&&s.mode!=='off'&&!s.pendingGrant);
  if(!registration)throw Error('Connect this conversation before registering an attachment.');
  if(turnId===undefined){const status=await readStatus({id:conversationId});if(!status?.available||!status.activity?.working)throw Error('No active turn was verified. Supply its exact turn ID.');turnId=status.activity.turnId;}
  if(!validThreadId(turnId))throw Error('An exact turn ID is required.');
  const journal=await readJson(join(root,'journal.json'));
  if(!journal||journal.version!==1||!journal.jobs||!journal.watches)throw Error('Agent journal is missing or invalid.');
  const jobs=Object.values(journal.jobs).filter(j=>j.sessionId===registration.id&&j.turnId===turnId);
  if(origin&&jobs.some(j=>!jobMatchesConnection(j,registration)))
    throw Error('This turn belongs to a disconnected session.');
  const watch=journal.watches[registration.id+':'+turnId];
  // Earlier versions marked suppressed automatic watches done even while
  // the Slack job was running. Its own completion is authoritative.
  if(jobs.some(j=>j.phase==='completed')||
     (watch?.done&&!watch.discarded&&!jobs.some(j=>j.phase==='running')))throw Error('This turn has already been notified.');
  if(origin&&!['self','editor'].includes(await origin(conversationId,turnId)))throw Error('This turn is not eligible for Notex attachments.');
  return registerAttachment(root,{id:conversationId,turnId,path,cwd});
}

export async function prepareAttachments(root, event) {
  const folder = folderFor(root, event.id, event.turnId || 'legacy');
  const links = localLinks(event.text || '');
  const files = [], errors = [], seen = new Map();
  let registered = [];
  try {
    for (const name of (await readdir(folder)).sort()) if (/^registered-[a-f0-9]{64}\.json$/.test(name)) {
      const entry = await readJson(join(folder, name));
      if (entry.id === event.id && entry.turnId === event.turnId&&/^[a-f0-9]{64}$/.test(entry.digest??'')&&entry.blob===join(folder,entry.digest+'.bin')&&typeof entry.path==='string'&&typeof entry.name==='string'&&entry.name.length<=255&&Number.isInteger(entry.size)&&entry.size>0&&entry.size<=MAX_FILE) registered.push({...entry,status:'pending'});
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if(registered.length>MAX_FILES)errors.push('등록된 첨부 중 최대 10개만 전송합니다 (too_many_files).');
  for (const candidate of [...registered.slice(0,10).map(file => ({ file })), ...links.slice(0,100).map(link => ({ link }))]) {
    try {
      if (files.length >= MAX_FILES) throw Error('too_many_files');
      const entry = candidate.file || await snapshotFile(root, folder, candidate.link.path, event.cwd);
      const key = process.platform === 'win32' ? entry.path.toLowerCase() : entry.path;
      let index = seen.get(key);
      if (index === undefined) { index = files.length; seen.set(key, index); files.push(entry); }
      if (candidate.link) candidate.link.fileIndex = index;
    } catch (error) {
      const reason=error.code||error.message;
      if(errors.length<10)errors.push(`${String(candidate.link?.label || candidate.file?.name || '파일').slice(0,120)}: 파일을 첨부할 수 없습니다 (${ /^[A-Za-z_]{1,80}$/.test(reason)?reason:'file_unavailable'}).`);
    }
  }
  return { originalText: String(event.text || ''), links, files, errors };
}
