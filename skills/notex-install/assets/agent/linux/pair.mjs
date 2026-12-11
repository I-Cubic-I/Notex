import {join} from 'node:path';
import {lstat,unlink} from 'node:fs/promises';
import {privateDirectory,writePrivateJson} from './files.mjs';
import {readSecret} from './prompt.mjs';
import {RelayClient,validateOrigin} from '../local.mjs';

export async function pair(root,siteUrl,{prompt=readSecret,clientFactory=options=>new RelayClient(options)}={}) {
  const origin=validateOrigin(siteUrl),state=join(root,'.agent-local');
  await privateDirectory(root,{create:true});await privateDirectory(state,{create:true});
  for(const name of ['config.json','secrets.json','journal.json','sessions.json','enrollment.json']) {
    try {await lstat(join(state,name));throw new Error('Existing pairing or partial enrollment found. Preserve it and inspect the Site before reconnecting.');}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  let code,siteAccessToken,result;
  try {
    code=(await prompt('One-time work-PC pairing code')).trim();
    if(!/^[a-f0-9]{64}$/.test(code))throw new Error('Invalid work-PC pairing code format.');
    siteAccessToken=await prompt('Existing Site service access token');
    if(!siteAccessToken||siteAccessToken.length>16384||/\s/.test(siteAccessToken))throw new Error('A Site service access token is required.');
    // Persist uncertainty before sending. A lost response must not silently
    // consume another pairing code or replace an existing device journal.
    await writePrivateJson(join(state,'enrollment.json'),{version:1,startedAt:new Date().toISOString()},{exclusive:true});
    try {result=await clientFactory({origin,siteAccessToken}).post('/api/relay/device/enroll',{code});}
    catch {throw new Error('Enrollment was not confirmed. Check the Site before retrying; the code may have been consumed. No credentials were printed.');}
    if(!/^[a-f0-9]{64}$/.test(result?.token??'')||!/^[a-zA-Z0-9-]{8,160}$/.test(result?.id??''))throw new Error('Invalid enrollment response. Check the Site before retrying.');
    await writePrivateJson(join(state,'secrets.json'),{version:1,deviceToken:result.token,siteAccessToken},{exclusive:true});
    await writePrivateJson(join(state,'journal.json'),{version:1,deviceId:result.id,jobs:{},watches:{}},{exclusive:true});
    await writePrivateJson(join(state,'sessions.json'),[],{exclusive:true});
    await writePrivateJson(join(state,'config.json'),{origin,deviceId:result.id},{exclusive:true});
    await unlink(join(state,'enrollment.json'));
    return {paired:true};
  } finally {code=null;siteAccessToken=null;result=null;}
}
