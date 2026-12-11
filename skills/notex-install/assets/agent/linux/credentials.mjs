import {join} from 'node:path';
import {readPrivateJson} from './files.mjs';

export async function readCredentials(root) {
  const secrets=await readPrivateJson(join(root,'secrets.json'));
  if(secrets.version!==1||!/^[a-f0-9]{64}$/.test(secrets.deviceToken??'')||typeof secrets.siteAccessToken!=='string'||!secrets.siteAccessToken||secrets.siteAccessToken.length>16384||/\s/.test(secrets.siteAccessToken))throw new Error('Invalid Notex credentials. Inspect the existing registration before reconnecting.');
  return secrets;
}
