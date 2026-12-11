import {readFile,writeFile,mkdir,rename,unlink} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {patchSetting} from '../assets/agent/bridge/settings.mjs';
import {noLinks} from '../assets/agent/linux/files.mjs';

export async function prepareRemoteWindow({sshHost,remoteFolder,launcher,base=join(homedir(),'.notex-remote-ssh')}) {
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(sshHost??''))throw new Error('Use an existing concrete SSH host alias.');
  if([remoteFolder,launcher].some(value=>typeof value!=='string'||!value.startsWith('/')||/[\r\n\0]/.test(value)))throw new Error('Use absolute Linux folder and launcher paths.');
  const id=createHash('sha256').update(sshHost).digest('hex').slice(0,20),data=join(resolve(base),id),settings=join(data,'User/settings.json');
  await noLinks(settings);await mkdir(join(data,'User'),{recursive:true,mode:0o700});
  let source;try{source=await readFile(settings,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;source='{}\n';}
  const updated=patchSetting(source,launcher);
  if(updated!==source) {
    const temporary=settings+'.'+randomUUID()+'.tmp';
    try{await writeFile(temporary,updated,{flag:'wx',mode:0o600});await rename(temporary,settings);}
    finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
  }
  const uri='vscode-remote://ssh-remote+'+sshHost+remoteFolder.split('/').map(encodeURIComponent).join('/');
  return {userDataDir:data,codeArgs:['--user-data-dir',data,'--new-window','--folder-uri',uri],extensionArgs:['--user-data-dir',data,'--install-extension','ms-vscode-remote.remote-ssh']};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const args=process.argv.slice(2),options={};
    for(let i=0;i<args.length;i+=2) {
      const key={'--ssh-host':'sshHost','--remote-folder':'remoteFolder','--bridge-launcher':'launcher'}[args[i]],value=args[i+1];
      if(!key||!value||Object.hasOwn(options,key))throw new Error('Usage: remote-window.mjs --ssh-host <alias> --remote-folder <path> --bridge-launcher <path>');
      options[key]=value;
    }
    console.log(JSON.stringify(await prepareRemoteWindow(options),null,2));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
