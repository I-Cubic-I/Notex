import {readFile,writeFile,lstat} from 'node:fs/promises';
import {join,resolve,isAbsolute} from 'node:path';
import {randomBytes} from 'node:crypto';
import {resolveCodex,remoteServerRoot} from '../bridge/environment.mjs';
import {privateDirectory,readPrivateJson,writePrivateJson,noLinks} from './files.mjs';

const shellQuote=value=>"'"+value.replaceAll("'","'\\''")+"'";
export async function setupBridge(root,{disable=false,serverRoot}={}) {
  root=resolve(root);const bridge=join(root,'.bridge-local'),configPath=join(bridge,'config.json');
  const launcher=join(bridge,'notex-codex'),entry=join(root,'agent/linux/bridge-launch.mjs');
  await privateDirectory(root,{create:true});await privateDirectory(bridge,{create:true});
  let config;
  try {config=await readPrivateJson(configPath);}catch(error){if(error.code!=='ENOENT')throw error;}
  const selectedRoot=serverRoot??config?.serverRoot??await remoteServerRoot();
  if(!isAbsolute(selectedRoot))throw new Error('The remote VS Code Server root must be an absolute path.');
  if(config?.serverRoot&&resolve(selectedRoot)!==resolve(config.serverRoot))throw new Error('The bridge belongs to another VS Code Server root. Review it before changing.');
  const remote=resolve(selectedRoot);
  // cliExecutable has application scope in the reviewed extension. Remote
  // Machine settings cannot override it. The desktop gets an isolated user
  // data directory; this helper only prepares the Linux launcher.
  if(!disable)await resolveCodex(join(remote,'extensions'));
  if(!disable) {
    const contents='#!/bin/sh\nexec '+shellQuote(process.execPath)+' '+shellQuote(entry)+' "$@"\n';
    await noLinks(launcher);
    try {
      const stat=await lstat(launcher);
      if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)||await readFile(launcher,'utf8')!==contents)throw new Error('Existing bridge launcher needs a reviewed update.');
    }catch(error){if(error.code!=='ENOENT')throw error;await writeFile(launcher,contents,{flag:'wx',mode:0o700});}
    if(!config)config={version:1,platform:'linux',token:randomBytes(32).toString('hex'),enabled:false,serverRoot:remote};
    if(config.platform!=='linux'||!/^[a-f0-9]{64}$/.test(config.token??''))throw new Error('Invalid Linux bridge configuration.');
    await writePrivateJson(configPath,config);
  }
  if(config)await writePrivateJson(configPath,{...config,enabled:!disable});
  return {enabled:!disable,launcher,desktopSetupRequired:!disable,reloadRequired:true};
}
