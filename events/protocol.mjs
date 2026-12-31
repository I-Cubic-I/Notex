import {randomUUID} from 'node:crypto';

export class CliError extends Error {
  constructor(code, hint=code) {
    super(hint);
    this.code=code;
  }
}

export function check(ok, hint) {
  if(!ok)throw new CliError('invalid_input',hint);
}

export const mentions=['milestones','result','failure','none'];
const kinds=['info','start','step','warning','done','failed'];
const fields=['target','title','kind','run','key','progress','detail','dryRun'];

export function validId(value) {
  return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
}

export function checkTarget(target) {
  check(typeof target==='string'&&/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u.test(target),
    'Use a target alias of up to 64 letters, numbers, dots, underscores or hyphens, starting with a letter or number.');
}

const textWithin=(value,n)=>typeof value==='string'&&value.isWellFormed()&&[...value].length<=n;

// A new CLI invocation is a new event unless the producer supplies stable
// identities. The worker reuses the persisted payload, never this factory.
export function eventFor(input) {
  check(input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).every(k=>fields.includes(k)),
    'Expected one event object with supported fields.');
  const {target,title,kind='info',run=randomUUID(),key,progress,detail,dryRun=false}=input;
  checkTarget(target);
  check(typeof dryRun==='boolean','dryRun must be a boolean.');
  check(textWithin(title,100)&&title.trim()&&!/[\p{Cc}\u2028\u2029]/u.test(title),
    'Use a nonblank single-line title up to 100 characters.');
  check(kinds.includes(kind),'Use info, start, step, warning, done or failed.');
  check(validId(run),'Invalid run ID.');
  const fixed=kind==='start'?'start':(kind==='done'||kind==='failed')?'finish':null;
  check(key===undefined||(!fixed&&validId(key)&&key!=='start'&&key!=='finish'),
    'Set a non-reserved key only for info, step or warning.');
  const event={runId:run,key:fixed??key??randomUUID(),kind,title};
  if(progress!==undefined) {
    check(Array.isArray(progress)&&progress.length===2&&progress.every(Number.isInteger)
      &&progress[0]>=1&&progress[0]<=progress[1]&&progress[1]<=2147483647,
    'Use positive integer progress CURRENT/TOTAL with CURRENT no larger than TOTAL.');
    event.progress=progress;
  }
  if(detail!==undefined) {
    check(textWithin(detail,800)&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]|\r(?!\n)/u.test(detail),
      'Use up to 800 characters of detail with tabs and line breaks only.');
    if(detail)event.detail=detail.replaceAll('\r\n','\n');
  }
  return {target,dryRun,event};
}

export async function post(client, body) {
  try {
    const result=await client.post('/api/relay/device/events',body);
    if(result?.ok!==true)throw new Error();
    return result;
  } catch(error) {
    // Never surface upstream text, URL, token, stack trace or untrusted JSON.
    if(Number.isInteger(error.status)&&error.status>=400&&error.status<500&&![408,425,429].includes(error.status)){
      const code=safeCode(error.code)??'relay_rejected';
      throw new CliError(code,'Relay rejected the request ('+code+').');
    }
    throw new CliError('relay_unavailable','Could not confirm Relay response. Check connectivity and Site deployment.');
  }
}

export function safeCode(value) {
  return typeof value==='string'&&/^[a-z_]{1,64}$/.test(value)?value:null;
}
