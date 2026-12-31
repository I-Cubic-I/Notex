#!/usr/bin/env node
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {homedir,hostname} from 'node:os';
import {isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {setTimeout as sleep} from 'node:timers/promises';
import {CliError,check,checkTarget,eventFor,mentions,post,validId} from './protocol.mjs';
import {drain,enqueue,getTarget,openQueue,saveTarget,status} from './queue.mjs';

const version='notex-sdk 0.1.0';
const usage=[
  version,
  'notex targets',
  'notex bind TARGET (--current | --conversation ID) [--mention milestones|result|failure|none]',
  'notex send TARGET TITLE [--kind info|start|step|warning|done|failed] [--run ID]',
  '                        [--key KEY] [--progress CURRENT/TOTAL] [--detail TEXT] [--dry-run]',
  'notex send --json    Read one event from standard input.',
  'notex status TARGET --run ID [--key KEY]',
  'notex unbind TARGET',
  'notex worker [--once]',
  'Add --json for machine-readable output. Sends are queued locally; keep a worker running.'
].join('\n');

const options={
  targets:[],bind:['current','conversation','mention'],unbind:[],
  send:['kind','run','key','progress','detail','dry-run'],
  status:['run','key'],worker:['once']
};
function parse(argv) {
  const [command,...args]=argv;
  check(Object.hasOwn(options,command),usage);
  const allowed=Object.fromEntries([...options[command],'json'].map(name=>[name,{
    type:['json','current','once','dry-run'].includes(name)?'boolean':'string'
  }]));
  let parsed;
  try { parsed=parseArgs({args,options:allowed,allowPositionals:true,tokens:true}); }
  catch { throw new CliError('invalid_input',usage); }
  const {values,positionals,tokens}=parsed;
  check(tokens.filter(t=>t.kind==='option').length===Object.keys(values).length,'Duplicate options.');
  const fromStdin=command==='send'&&values.json&&positionals.length===0;
  const expected=command==='send'?(fromStdin?0:2):(['targets','worker'].includes(command)?0:1);
  check(positionals.length===expected,usage);
  if(expected)checkTarget(positionals[0]);
  return {command,values,positionals,fromStdin};
}

async function parseEvent({values,positionals,fromStdin},stdin) {
  if(fromStdin) {
    check(Object.keys(values).length===1,'Use only --json with standard input.');
    let line='';
    if(typeof stdin==='string')line=stdin;
    else {
      check(!stdin.isTTY,'Pipe one JSON event on standard input.');
      stdin.setEncoding('utf8');
      for await (const chunk of stdin) {
        line+=chunk;
        check(line.length<=32768,'Event too large.');
      }
    }
    let input;
    check(line.length<=32768,'Event too large.');
    try { input=JSON.parse(line); }
    catch { throw new CliError('invalid_input','Invalid JSON event.'); }
    return eventFor(input);
  }
  const [target,title]=positionals;
  const {run,key,kind,detail,progress}=values;
  if(progress!==undefined)check(/^\d+\/\d+$/.test(progress),'Use --progress CURRENT/TOTAL.');
  return eventFor({target,title,run,key,kind,detail,dryRun:values['dry-run'],progress:progress?.split('/').map(Number)});
}

async function installedRuntime(env) {
  const root=env.NOTEX_INSTALL_ROOT??join(env.XDG_DATA_HOME??join(homedir(),'.local/share'),'notex');
  if(process.platform!=='linux'||!isAbsolute(root)||Number(process.versions.node.split('.')[0])<24)
    throw new CliError('setup_required','Use Node.js 24+ on the paired Linux host with an absolute install root.');
  try {
    const moduleAt=path=>import(pathToFileURL(join(root,'agent',path)).href);
    const {privateDirectory,privateFile}=await moduleAt('linux/files.mjs');
    await privateDirectory(root);
    const {loadRuntime,dataDir}=await moduleAt('local.mjs');
    await privateDirectory(dataDir);
    const runtime=await loadRuntime();
    const file=join(dataDir,'events.sqlite');
    try { await (await open(file,'wx',0o600)).close(); }
    catch(error){if(error.code!=='EEXIST')throw error;}
    await privateFile(file);
    return {...runtime,dataDir};
  } catch {
    throw new CliError('setup_required','Check the paired Linux Notex installation, owner-only files and NOTEX_INSTALL_ROOT.');
  }
}

async function registrations(dataDir) {
  // sessions.json is replaced atomically by the agent. Older agents may use
  // 0644 inside their private 0700 directory. Never follow a link or write it.
  try {
    const f=await open(join(dataDir,'sessions.json'),constants.O_RDONLY|(constants.O_NOFOLLOW??0));
    try {
      const info=await f.stat();
      if(!info.isFile()||info.nlink!==1||(process.getuid&&(info.uid!==process.getuid()||(info.mode&0o022))))
        throw new Error();
      const rows=JSON.parse(await f.readFile('utf8'));
      if(!Array.isArray(rows))throw new Error();
      return rows;
    } finally {await f.close();}
  } catch(error) {
    if(error.code==='ENOENT')return [];
    throw new CliError('invalid_registration','Check the local Notex session registrations.');
  }
}

async function dispatch(cmd,{dataDir,config,client},db,event,{env,now,signal}) {
  const {command,values,positionals:[target]}=cmd;
  if(command==='worker') {
    let result;
    do {
      result=await drain(db,client,now,signal);
      if(values.once)break;
      try { await sleep(result.processed===100?10:1000,undefined,{signal}); }
      catch(error){if(error.name!=='AbortError')throw error;}
    } while(!signal?.aborted);
    return result;
  }
  if(command==='status') {
    check(validId(values.run)&&(values.key===undefined||validId(values.key)),usage);
    return status(db,target,values.run,values.key);
  }
  if(command==='unbind') {
    const {binding}=getTarget(db,target);
    await post(client,{action:'unbind',bindingId:binding});
    db.prepare('DELETE FROM targets WHERE alias=? AND binding=?').run(target,binding);
    return {ok:true,target,unbound:true};
  }
  const sessions=await registrations(dataDir);
  if(command==='targets'){
    const targets=db.prepare('SELECT alias AS target,session,registration,mention,pc FROM targets ORDER BY alias').all();
    const describe=(t,s)=>({
      target:t.target,mention:t.mention,pc:t.pc,
      state:s?.mode==='watch'&&!s.pendingGrant&&s.registrationKey===t.registration?'active':'rebind_required'
    });
    const orphaned=targets.filter(t=>!sessions.some(s=>s.id===t.session)).map(t=>describe(t));
    return {ok:true,pc:hostname(),deviceId:config.deviceId,
      ...(sessions.length?{}:{hint:'Use $notex-connect in the intended conversation, then notex bind TARGET --current.'}),
      ...(orphaned.length?{orphaned}:{}),
      sessions:sessions.map(s=>({
        conversationId:s.conversationId,title:s.title,mode:s.mode,
        targets:targets.filter(t=>t.session===s.id).map(t=>describe(t,s))
      }))};
  }
  if(command==='bind'){
    check(Boolean(values.current)!==(values.conversation!==undefined),'Use --current or --conversation ID.');
    const id=values.current?env.CODEX_THREAD_ID:values.conversation;
    check(validId(id),'No current conversation. Use notex targets and --conversation ID.');
    const mention=values.mention??'milestones';
    check(mentions.includes(mention),'Invalid mention policy.');
    const matches=sessions.filter(s=>s.conversationId===id);
    const [s]=matches;
    if(matches.length!==1||s.mode!=='watch'||!s.registrationKey||s.pendingGrant)
      throw new CliError('binding_inactive','Connect this conversation in watch mode first.');
    const result=await post(client,{action:'bind',sessionId:s.id,registrationKey:s.registrationKey,alias:target,mention});
    if(!validId(result.bindingId))throw new CliError('invalid_response','The Relay did not confirm a binding.');
    saveTarget(db,target,s,mention,result);
    return {ok:true,target,conversationId:id,title:result.title??s.title,pc:result.pcName??hostname(),mention};
  }
  return enqueue(db,sessions,event,now);
}

// The explicit runtime argument allows protocol tests against an in-memory
// relay. The actual CLI always loads the paired installation on this host.
export async function runCli(argv,{runtime,env=process.env,stdin=process.stdin,now=Date.now,signal}={}) {
  if(argv.length===1&&argv[0]==='--version')return version;
  if(!argv.length||['help','-h','--help'].includes(argv[0]))return usage;
  const cmd=parse(argv);
  const event=cmd.command==='send'?await parseEvent(cmd,stdin):undefined;
  if(event?.dryRun)return {ok:true,state:'dry_run',target:event.target,...event.event};
  const local=runtime??await installedRuntime(env);
  let db;
  try{
    db=openQueue(local);
    return await dispatch(cmd,local,db,event,{env,now,signal});
  } catch(error) {
    if(error instanceof CliError)throw error;
    throw new CliError('queue_error','Check the local event queue permissions and available disk space.');
  } finally {db?.close();}
}

if(import.meta.main??(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)) {
  const args=process.argv.slice(2);
  const json=args.includes('--json');
  const controller=new AbortController();
  if(args[0]==='worker') {
    process.once('SIGINT',()=>controller.abort());
    process.once('SIGTERM',()=>controller.abort());
  }
  try {
    const result=await runCli(args,{signal:controller.signal});
    console.log(typeof result==='string'?result:JSON.stringify(result,null,json?0:2));
  } catch(error) {
    const failure=error instanceof CliError?error:new CliError('command_failed','Notex command failed.');
    console.error(json?failure.code:failure.message);
    process.exitCode=1;
  }
}
