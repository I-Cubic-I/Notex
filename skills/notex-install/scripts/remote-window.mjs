import {readFile,writeFile,mkdir,rename,unlink} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {patchSetting} from '../assets/agent/bridge/settings.mjs';
import {noLinks} from '../assets/agent/linux/files.mjs';

function userSettings() {
  if(process.platform==='win32')return join(process.env.APPDATA,'Code/User/settings.json');
  if(process.platform==='darwin')return join(homedir(),'Library/Application Support/Code/User/settings.json');
  return join(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),'Code/User/settings.json');
}

// For a desktop without a local Notex agent. A Windows bridge installation
// manages the same value itself, including migration of its verified old path.
export async function prepareRemoteWindow({settingsPath=userSettings()}={}) {
  await noLinks(settingsPath);
  await mkdir(dirname(settingsPath),{recursive:true,mode:0o700});
  async function read(){try{return await readFile(settingsPath,'utf8');}catch(e){if(e.code==='ENOENT')return '{}\n';throw e;}}
  const source=await read(),updated=patchSetting(source,'codex');
  if(updated!==source){
    const temporary=settingsPath+'.'+randomUUID()+'.tmp';
    await writeFile(temporary,updated,{flag:'wx',mode:0o600});
    try{
      if(await read()!==source)throw new Error('VS Code settings changed. Retry after saving.');
      await rename(temporary,settingsPath);
    }finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
  }
  return {changed:updated!==source,command:'codex'};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    if(process.argv.length!==3||process.argv[2]!=='--use-path')throw new Error('Use remote-window.mjs --use-path on your desktop, then connect with the normal Remote SSH command.');
    console.log(JSON.stringify(await prepareRemoteWindow()));
  }catch(error){console.error(error instanceof SyntaxError?'Invalid VS Code settings JSONC.':error.message);process.exitCode=1;}
}
