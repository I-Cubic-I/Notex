import {join,dirname,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {privateDirectory,privateFile} from '../linux/files.mjs';

export const bridgeRoot=fileURLToPath(new URL('../../.bridge-local/',import.meta.url));
export const pipePattern=/^\\\\\.\\pipe\\notex-codex-[a-f0-9-]{36}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function socketDirectory(root=bridgeRoot) {
  return join('/tmp','notex-'+process.getuid()+'-'+createHash('sha256').update(resolve(root)).digest('hex').slice(0,16));
}
export function endpointFor(id,root=bridgeRoot) {
  if(!uuid.test(id))throw new Error('Invalid bridge instance ID.');
  if(process.platform==='win32')return '\\\\.\\pipe\\notex-codex-'+id;
  if(process.platform!=='linux')throw new Error('This bridge supports Windows and Linux.');
  return join(socketDirectory(root),id+'.sock');
}
export function validEndpoint(value,id,root=bridgeRoot) {
  if(typeof value!=='string'||!uuid.test(id??''))return false;
  return value===endpointFor(id,root);
}
export async function checkEndpoint(value,id,root=bridgeRoot) {
  if(!validEndpoint(value,id,root))throw new Error('Invalid bridge endpoint.');
  if(process.platform==='linux')await privateFile(value,{socket:true});
}
export async function prepareEndpoint(value,id,root=bridgeRoot) {
  if(!validEndpoint(value,id,root))throw new Error('Invalid bridge endpoint.');
  if(process.platform==='linux')await privateDirectory(dirname(value),{create:true});
}
