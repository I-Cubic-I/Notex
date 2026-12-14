import {readFile,writeFile,lstat,mkdir,unlink,access} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,resolve,isAbsolute,dirname} from 'node:path';
import {homedir} from 'node:os';
import {randomBytes,createHash} from 'node:crypto';
import {resolveCodex,remoteServerRoot} from '../bridge/environment.mjs';
import {privateDirectory,readPrivateJson,writePrivateJson,noLinks} from './files.mjs';

const shellQuote=value=>"'"+value.replaceAll("'","'\\''")+"'";
const digest=text=>createHash('sha256').update(text).digest('hex');

async function checkCommandDirectory(directory) {
  await noLinks(directory);
  await mkdir(directory,{recursive:true,mode:0o700});
  for(let path=directory;;path=dirname(path)) {
    const info=await lstat(path);
    const stickyRoot=info.uid===0&&Boolean(info.mode&0o1000);
    if(!info.isDirectory()||(info.uid!==process.getuid()&&(path===directory||info.uid!==0))||((info.mode&0o022)&&!stickyRoot))
      throw new Error('Untrusted command directory. Check its owner and permissions.');
    if(dirname(path)===path)break;
  }
}
async function ownedLauncher(path,hash) {
  await noLinks(path);
  try {
    const stat=await lstat(path);
    if(!stat.isFile()||stat.uid!==process.getuid()||stat.nlink!==1||(stat.mode&0o777)!==0o700||!hash||digest(await readFile(path))!==hash)
      throw new Error('A different codex command exists. Nothing was overwritten.');
    return true;
  } catch(error){if(error.code==='ENOENT')return false;throw error;}
}

export async function setupBridge(root,{disable=false,serverRoot,commandDir=join(homedir(),'.local/bin'),searchPath=process.env.PATH??''}={}) {
  root=resolve(root);const bridge=join(root,'.bridge-local'),configPath=join(bridge,'config.json');
  const directory=resolve(commandDir),launcher=join(directory,'codex'),entry=join(root,'agent/linux/bridge-launch.mjs');
  await privateDirectory(root,{create:true});await privateDirectory(bridge,{create:true});
  let config;
  try {config=await readPrivateJson(configPath);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(config&&(config.platform!=='linux'||!/^[a-f0-9]{64}$/.test(config.token??'')))throw new Error('Invalid Linux bridge configuration.');
  if(disable){
    if(config){
      await writePrivateJson(configPath,{...config,enabled:false});
      if(config.commandPath===launcher&&await ownedLauncher(launcher,config.commandHash))await unlink(launcher);
    }
    return {enabled:false,reloadRequired:true};
  }
  const selectedRoot=serverRoot??config?.serverRoot??await remoteServerRoot();
  if(!isAbsolute(selectedRoot))throw new Error('The remote VS Code Server root must be an absolute path.');
  if(config?.serverRoot&&resolve(selectedRoot)!==resolve(config.serverRoot))throw new Error('The bridge belongs to another VS Code Server root. Review it before changing.');
  const remote=resolve(selectedRoot);
  const {executable}=await resolveCodex(join(remote,'extensions'));
  if(!isAbsolute(commandDir)||directory.includes(':'))throw new Error('Invalid command directory.');
  const dirs=searchPath.split(':').filter(isAbsolute).map(p=>resolve(p));
  // The Codex extension appends its own bin to PATH only for its subprocess.
  // Never replace or silently shadow an existing terminal CLI.
  for(const dir of new Set(dirs)) {
    const file=join(dir,'codex');
    if(file===launcher||file===executable)continue;
    try{await access(file,constants.X_OK);}catch(error){if(['ENOENT','ENOTDIR','EACCES'].includes(error.code))continue;throw error;}
    throw new Error('A different codex command exists on PATH. Review it before enabling Notex.');
  }
  await checkCommandDirectory(directory);
  const contents='#!/bin/sh\nexec '+shellQuote(process.execPath)+' '+shellQuote(entry)+' "$@"\n';
  const exists=await ownedLauncher(launcher,config?.commandPath===launcher?config.commandHash:null);
  if(exists&&config.commandHash!==digest(contents))throw new Error('The launcher needs a reviewed update.');
  if(!config)config={version:1,platform:'linux',token:randomBytes(32).toString('hex'),enabled:false,serverRoot:remote};
  if(!exists)await writeFile(launcher,contents,{flag:'wx',mode:0o700});
  try{await writePrivateJson(configPath,{...config,enabled:true,commandPath:launcher,commandHash:digest(contents)});}
  catch(error){if(!exists&&await ownedLauncher(launcher,digest(contents)))await unlink(launcher);throw error;}
  return {enabled:true,launcher,command:'codex',pathReady:dirs.includes(directory),desktopSetupRequired:true,reloadRequired:true};
}
