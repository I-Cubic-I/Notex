import {createHash} from 'node:crypto';
import {existsSync,lstatSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createNotexAdapter} from './vendor/prodexy-adapter.mjs';
import {dataDir} from './local.mjs';
import {jobMatchesConnection} from './session-sync.mjs';

export const handover={protocol:'prodexy/1',capabilities:[
  'owner','status','start','outcome','turnOrigin','follow','preview','controls-v1','questions-v1','diagnose'
]};
export const scopes=['observe','start','inspect','selectModel','inputs','answer'];
const hash=data=>createHash('sha256').update(data).digest('hex');
function requireValid(ok) {
  if(!ok)throw Object.assign(Error('Check the Prodexy installation and Notex enrollment.'),{code:'IPC_EXTENSION_MISMATCH'});
}

// Only the local installer selects the runtime. Never accept a path, product
// identity, credential or grant list from the relay or an incoming message.
export async function openProdexy(root) {
  if(process.platform!=='win32')return null;
  if(!root){
    root=join(process.env.LOCALAPPDATA,'Prodexy');
    if(!existsSync(root))return null;
    requireValid(resolve(dataDir).toLowerCase()===join(process.env.LOCALAPPDATA,'NotexRelay','.agent-local').toLowerCase());
  }
  if(!existsSync(root))return null;
  const file=(...parts)=>{
    let path=root;
    for(const part of ['',...parts]){
      path=join(path,part);
      if(existsSync(path))requireValid(!lstatSync(path).isSymbolicLink());
    }
    return path;
  };
  requireValid(!existsSync(file('pending.json')));
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(file('state.sqlite'),{readOnly:true,timeout:1500});
  let installed;
  try{
    const row=db.prepare('SELECT value FROM windows_setup WHERE id=1').get();
    installed=row&&JSON.parse(row.value);
  }finally{db.close();}
  const active=file('active.json');
  if(!installed){requireValid(!existsSync(active));return null;}
  const clientId=installed.products?.notex, {build,launcherHash}=installed.release;
  requireValid(clientId&&/^[a-f0-9]{64}$/.test(build));
  const config=JSON.parse(readFileSync(active));
  requireValid(config.build===build&&config.launcherHash===launcherHash&&hash(readFileSync(file('bin','codex.exe')))===launcherHash);
  const versionFile=(path)=>file('versions',build,...path.split('/'));
  const bytes=readFileSync(versionFile('manifest.json'));
  requireValid(hash(bytes)===build);
  const manifest=JSON.parse(bytes);
  requireValid(manifest.protocol===handover.protocol&&handover.capabilities.every(c=>manifest.capabilities.includes(c)));
  for(const [name,digest] of Object.entries(manifest.files)){
    requireValid(/^src\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.mjs$/.test(name)&&hash(readFileSync(versionFile(name)))===digest);
  }
  const load=path=>{
    requireValid(Object.hasOwn(manifest.files,path));
    return import(pathToFileURL(versionFile(path)));
  };
  const common=await load('src/protocol/common.mjs');
  const {connect}=await load('src/client/index.mjs');
  const {openInstallation}=await load('src/local.mjs');
  const {NotexClient,registerNotex}=createNotexAdapter({...common,connect});
  const local=openInstallation(root);
  try{
    const auth=local.credentials(clientId);
    const clientFactory=()=>new NotexClient(auth,{open:async credentials=>{
      const peer=await connect(credentials);
      if(peer.info.build!==build||peer.info.brokerVersion!==manifest.version||
          !handover.capabilities.every(c=>peer.info.capabilities.includes(c))){
        peer.close();
        requireValid(false);
      }
      return peer;
    }});
    const ipc=clientFactory();
    return {clientFactory,clientId,build,ipc,
      register:(conversationId,mode,save)=>registerNotex(local,{clientId,conversationId,mode},save),
      revoke:conversationId=>local.revoke(clientId,conversationId),
      close(){ipc.close();local.close();}
    };
  }catch(error){local.close();throw error;}
}

// Return only a policy decision. Unknown origins stay in the journal as IDs.
export function deliveryPolicy(ipc,registrations,readState){
  return async (registration,turnId,kind='auto')=>{
    const {conversationId}=registration;
    let origin;
    try{origin=await ipc.turnOrigin({conversationId,turnId});}
    catch(error){return error.code==='IPC_FORBIDDEN'?'drop':'hold';}
    if(origin==='other')return 'drop';
    if(!['self','editor'].includes(origin))return 'hold';
    const fresh=(await registrations()).find(s=>s.id===registration.id);
    if(!fresh||fresh.conversationId!==conversationId||fresh.mode==='off'||fresh.pendingGrant||
       (fresh.registrationKey??'')!==(registration.registrationKey??''))return 'drop';
    // The broker identifies the product, not the lifetime of a Notex
    // connection. A self turn from before off may still be running.
    if(origin==='self'&&readState){
      const jobs=Object.values((await readState()).jobs);
      if(!jobs.some(j=>j.turnId===turnId&&jobMatchesConnection(j,fresh)))
        return 'drop';
    }
    if(kind==='auto'&&(!['once','watch'].includes(fresh.mode)||fresh.mode!==registration.mode))return 'drop';
    return kind==='job'&&origin!=='self'?'drop':'allow';
  };
}
