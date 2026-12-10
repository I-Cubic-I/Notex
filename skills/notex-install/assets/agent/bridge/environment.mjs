import {readFile,readdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

export const bridgeRoot=fileURLToPath(new URL('../../.bridge-local/',import.meta.url));
export const configFile=join(bridgeRoot,'config.json');
export const pipePattern=/^\\\\\.\\pipe\\notex-codex-[a-f0-9-]{36}$/;
export async function configured(){try{return JSON.parse(await readFile(configFile,'utf8')).enabled===true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
export async function readBridgeToken(root=bridgeRoot) {
  const executable=join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const env={SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,PATH:process.env.PATH};
  const {stdout}=await promisify(execFile)(executable,['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',fileURLToPath(new URL('./read-token.ps1',import.meta.url)),'-Root',root],{env,windowsHide:true,timeout:10000,maxBuffer:4096});
  const token=stdout.trim();if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Invalid local bridge credential.');return token;
}
export async function discoverInstances(root=bridgeRoot) {
  const directory=join(root,'instances');let names;
  try{names=await readdir(directory);}catch(e){if(e.code==='ENOENT')return [];throw e;}
  const result=[];
  for(const name of names.filter(n=>/^[a-f0-9-]{36}\.json$/.test(n))) {
    try {
      const text=await readFile(join(directory,name),'utf8');if(text.length>4096)continue;
      const entry=JSON.parse(text);
      if(entry.protocol===1&&entry.id+'.json'===name&&pipePattern.test(entry.pipe)&&entry.pipe.endsWith(entry.id)&&Number.isSafeInteger(entry.pid)&&entry.pid>0) {
        process.kill(entry.pid,0); // Ignore stale registrations left by a crashed editor.
        result.push(entry);if(result.length>=100)break;
      }
    }catch{/* A process may exit while its registration is read. */}
  }
  return result;
}
export async function resolveCodex(extensionsDir=join(homedir(),'.vscode/extensions')) {
  const registry=JSON.parse(await readFile(join(extensionsDir,'extensions.json'),'utf8'));
  const matches=registry.filter(x=>x.identifier?.id?.toLowerCase()==='openai.chatgpt');
  if(matches.length!==1||!/^openai\.chatgpt-[0-9.]+-win32-(x64|arm64)$/.test(matches[0].relativeLocation??''))throw new Error('Cannot identify the active Windows Codex extension.');
  const entry=matches[0],root=join(extensionsDir,entry.relativeLocation);
  const manifest=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
  if(manifest.name!=='chatgpt'||manifest.publisher!=='openai'||manifest.version!==entry.version)throw new Error('Codex installation metadata mismatch.');
  const architecture=entry.relativeLocation.endsWith('-arm64')?'windows-aarch64':'windows-x86_64';
  return {version:manifest.version,executable:join(root,'bin',architecture,'codex.exe')};
}
export const registrationFile=join(dirname(bridgeRoot),'.agent-local','sessions.json');
