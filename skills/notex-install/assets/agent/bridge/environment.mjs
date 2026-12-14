import {readFile,readdir,access,lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,dirname,isAbsolute,win32} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {bridgeRoot,validEndpoint,checkEndpoint} from './endpoint.mjs';
import {readPrivateJson,noLinks} from '../linux/files.mjs';

export {bridgeRoot,pipePattern} from './endpoint.mjs';
export const configFile=join(bridgeRoot,'config.json');
export async function bridgeConfig(){return process.platform==='linux'?readPrivateJson(configFile):JSON.parse(await readFile(configFile,'utf8'));}
export async function configured(){try{return (await bridgeConfig()).enabled===true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
export async function readBridgeToken(root=bridgeRoot) {
  if(process.platform==='linux') {
    const config=await readPrivateJson(join(root,'config.json'));
    if(!/^[a-f0-9]{64}$/.test(config.token??''))throw new Error('Invalid local bridge credential.');
    return config.token;
  }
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
      const entry=process.platform==='linux'?await readPrivateJson(join(directory,name)):JSON.parse(await readFile(join(directory,name),'utf8'));
      if(entry.protocol===1&&entry.id+'.json'===name&&validEndpoint(entry.pipe,entry.id,root)&&Number.isSafeInteger(entry.pid)&&entry.pid>0) {
        await checkEndpoint(entry.pipe,entry.id,root);
        process.kill(entry.pid,0); // Ignore stale registrations left by a crashed editor.
        result.push(entry);if(result.length>=100)break;
      }
    }catch{/* A process may exit while its registration is read. */}
  }
  return result;
}
export async function remoteServerRoot() {
  let config;try{config=await bridgeConfig();}catch(e){if(e.code!=='ENOENT')throw e;}
  const root=config?.serverRoot??process.env.VSCODE_AGENT_FOLDER??join(homedir(),'.vscode-server');
  if(!isAbsolute(root))throw new Error('VS Code Server root must be an absolute path.');
  return root;
}
// VS Code appends its own bin directory to the child's PATH. Use it only to
// select one of the two known registries, never as an executable to trust.
export function windowsRegistry(home,path) {
  const local=win32.join(home,'.vscode','extensions'),remote=win32.join(home,'.vscode-server','extensions');
  const tail=win32.normalize((path??'').split(';').at(-1));
  const root=win32.dirname(win32.dirname(win32.dirname(tail)));
  return root.toLowerCase()===remote.toLowerCase()?remote:local;
}
export async function resolveCodex(extensionsDir, {platform=process.platform,arch=process.arch}={}) {
  if(!['win32','linux'].includes(platform)||!['x64','arm64'].includes(arch))throw new Error('Only x64 and arm64 Windows/Linux Codex installations are supported.');
  if(!extensionsDir&&platform==='win32'){
    extensionsDir=windowsRegistry(homedir(),process.env.PATH);
    try{await access(join(extensionsDir,'extensions.json'));}
    catch(error){if(error.code!=='ENOENT')throw error;extensionsDir=join(homedir(),'.vscode-server/extensions');}
  }
  extensionsDir??=join(await remoteServerRoot(),'extensions');
  const registry=JSON.parse(await readFile(join(extensionsDir,'extensions.json'),'utf8'));
  if(!Array.isArray(registry))throw new Error('Invalid Codex extension registry.');
  const matches=registry.filter(x=>x.identifier?.id?.toLowerCase()==='openai.chatgpt');
  const location=platform==='linux'?/^openai\.chatgpt-[0-9.]+-linux-(x64|arm64)$/:/^openai\.chatgpt-[0-9.]+-win32-(x64|arm64)$/;
  if(matches.length!==1||!location.test(matches[0].relativeLocation??''))throw new Error('Cannot identify the active '+platform+' Codex extension.');
  const entry=matches[0],root=join(extensionsDir,entry.relativeLocation);
  if(platform==='win32'&&entry.relativeLocation!=='openai.chatgpt-'+entry.version+'-win32-'+arch)throw new Error('Codex extension architecture or version mismatch.');
  if(platform==='linux'&&(!entry.relativeLocation.endsWith('-'+arch)||entry.relativeLocation!==`openai.chatgpt-${entry.version}-linux-${arch}`))throw new Error('Codex extension architecture or version mismatch.');
  const manifest=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
  if(manifest.name!=='chatgpt'||manifest.publisher!=='openai'||manifest.version!==entry.version)throw new Error('Codex installation metadata mismatch.');
  const architecture=(platform==='linux'?'linux-':'windows-')+(entry.relativeLocation.endsWith('-arm64')?'aarch64':'x86_64');
  const executable=join(root,'bin',architecture,platform==='linux'?'codex':'codex.exe');
  if(platform==='win32'&&!(await lstat(executable)).isFile())throw new Error('The Windows Codex executable is missing.');
  if(platform==='linux') {
    await noLinks(executable);
    if(!(await lstat(executable)).isFile())throw new Error('The remote Codex executable is missing.');
    await access(executable,constants.X_OK);
  }
  return {version:manifest.version,executable};
}
export const registrationFile=join(dirname(bridgeRoot),'.agent-local','sessions.json');
