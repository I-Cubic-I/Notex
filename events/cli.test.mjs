import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,cp,mkdir,stat,unlink} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {runCli} from './cli.mjs';

const session={id:'session-1',mode:'watch',title:'train',conversationId:'conversation-1',registrationKey:'reg-1'};
const bind=['bind','ABB4','--current'];
const step=['send','ABB4','전처리 완료','--kind','step','--run','train-042','--key','prep','--progress','1/3'];
const final=['send','ABB4','done','--kind','done','--run','train-042'];
const status=['status','ABB4','--run','train-042'];
const once=['worker','--once'];
const receipt=(body,state)=>({ok:true,state,runId:body.runId,key:body.key});

async function temp(t) {
  const dir=await mkdtemp(join(tmpdir(),'notex-events-'));
  t.after(async()=>{
    assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
    await rm(dir,{recursive:true,force:true});
  });
  return dir;
}

async function fixture(t) {
  const dataDir=await temp(t),calls=[];
  const register=rows=>writeFile(join(dataDir,'sessions.json'),JSON.stringify(rows),{mode:0o600});
  await register([session]);
  const stub={
    binding:'binding-1',time:Date.parse('2026-01-01T00:00:00Z'),
    onEvent:body=>receipt(body,'sent')
  };
  const runtime={
    dataDir,config:{deviceId:'pc-1',origin:'https://notex.example'},
    client:{async post(path,body){
      assert.equal(path,'/api/relay/device/events');
      calls.push(body);
      if(body.action==='bind')return {ok:true,bindingId:stub.binding,pcName:'gpu-01',title:session.title};
      if(body.action==='unbind')return {ok:true,bindingId:body.bindingId};
      return stub.onEvent(body);
    }}
  };
  const run=(argv,stdin)=>runCli(argv,{runtime,stdin,env:{CODEX_THREAD_ID:session.conversationId},now:()=>stub.time});
  return {run,runtime,calls,stub,register};
}

test('version and dry runs work without installation, binding or network',async()=>{
  assert.equal(await runCli(['--version']),'notex-sdk 0.1.0');
  const preview=await runCli([...step,'--dry-run']);
  assert.deepEqual(preview,{ok:true,state:'dry_run',target:'ABB4',runId:'train-042',key:'prep',kind:'step',title:'전처리 완료',progress:[1,3]});
  const asJson=await runCli(['send','--json'],{stdin:JSON.stringify({
    target:'ABB4',run:'train-042',key:'prep',kind:'step',title:'전처리 완료',progress:[1,3],dryRun:true
  })});
  assert.deepEqual(preview,asJson);
  for(const kind of ['start','step','warning','info','done','failed']){
    const args=['send','학습','hello','--dry-run','--kind',kind];
    const first=await runCli(args),second=await runCli(args);
    assert.notEqual(first.runId,second.runId);
    assert.equal(first.progress,undefined);
    if(kind==='start')assert.equal(first.key,'start');
    else if(kind==='done'||kind==='failed')assert.equal(first.key,'finish');
    else assert.notEqual(first.key,second.key);
  }
});

test('invalid event data and ambiguous option combinations fail before side effects',async()=>{
  for(const args of [
    ['--progress','2/1'],['--progress','1.5/2'],['--progress','0/3'],['--key','start'],
    ['--kind','start','--key','other'],['--kind','failed','--key','finish'],['--key','finish'],
    ['--detail','\0'],['--kind','info','--kind','step'],['--run',''],['--run','x/y'],['--step','1/3']
  ])await assert.rejects(runCli(['send','AAA','title','--dry-run',...args]),{code:'invalid_input'});
  for(const change of [
    {title:' '},{title:'one\ntwo'},{title:'x'.repeat(101)},{detail:'x'.repeat(801)},
    {target:'../path'},{key:'bad key'},{progress:['1',2]},{progress:[1,2147483648]},
    {step:[1,2]},{dryRun:1},{channel:'arbitrary'},{kind:'toString'}
  ]){
    const stdin=JSON.stringify({target:'A',title:'Hi',dryRun:true,...change});
    await assert.rejects(runCli(['send','--json'],{stdin}),{code:'invalid_input'});
  }
  await assert.rejects(runCli(['send','--json'],{stdin:'{broken'}),{code:'invalid_input'});
});

test('watch-only binding reads exact local conversation, never claims work or reveals registration keys',async t=>{
  const {run,calls,register,runtime}=await fixture(t);
  await unlink(join(runtime.dataDir,'sessions.json'));
  const empty=await run(['targets']);
  assert.deepEqual(empty.sessions,[]);
  assert.match(empty.hint,/notex bind/);
  await register([session]);
  await assert.rejects(run(step),{code:'target_unbound'});
  await assert.rejects(run(['bind','ABB4']),{code:'invalid_input'});
  await assert.rejects(run([...bind,'--conversation',session.conversationId]),{code:'invalid_input'});
  await assert.rejects(run(['bind','ABB4','--conversation','unknown']),{code:'binding_inactive'});
  await register([{...session,mode:'once'}]);
  await assert.rejects(run(bind),{code:'binding_inactive'});
  assert.equal(calls.length,0);
  await register([session]);
  const result=await run([...bind,'--mention','failure']);
  assert.equal(result.pc,'gpu-01');
  assert.deepEqual(calls,[{action:'bind',sessionId:session.id,registrationKey:session.registrationKey,alias:'ABB4',mention:'failure'}]);
  const list=await run(['targets']);
  assert.equal(list.sessions[0].targets[0].target,'ABB4');
  assert.equal(list.sessions[0].targets[0].state,'active');
  assert.ok(!JSON.stringify(list).includes(session.registrationKey));
  await register([{...session,registrationKey:'reg-2'}]);
  assert.equal((await run(['targets'])).sessions[0].targets[0].state,'rebind_required');
  await assert.rejects(run(step),{code:'binding_inactive'});
});

test('CLI and stdin deduplicate on disk and reserve a single terminal key',async t=>{
  const {run,calls,runtime}=await fixture(t);
  await run(bind);
  const first=await run(step);
  assert.equal(first.state,'queued');
  const stdin=JSON.stringify({target:'ABB4',title:'전처리 완료',key:'prep',run:'train-042',progress:[1,3],kind:'step'});
  assert.deepEqual(await run(['send','--json'],stdin),{...first,duplicate:true});
  await assert.rejects(run([...step,'--detail','different']),{code:'event_conflict'});
  await run(final);
  await assert.rejects(run(['send','ABB4','bad','--kind','failed','--run','train-042']),{code:'event_conflict'});
  await assert.rejects(run(['send','ABB4','late','--run','train-042']),{code:'run_closed'});
  assert.equal(calls.length,1);
  assert.equal((await run(once)).processed,2);
  assert.deepEqual(calls.slice(1).map(c=>c.key),['prep','finish']);
  assert.equal((await run(step)).state,'sent');
  assert.equal((await run(once)).processed,0);
  assert.deepEqual((await run(status)).events.map(x=>x.state),['sent','sent']);
  assert.equal((await run([...status,'--key','prep'])).events.length,1);
  runtime.config.deviceId='another-pc';
  await assert.rejects(run(status),{code:'pairing_changed'});
});

test('worker retries lost responses using the exact first payload, preserving per-run order and allowing other runs',async t=>{
  const {run,calls,stub}=await fixture(t);
  await run(bind);await run(step);await run(final);
  const other=await run(['send','ABB4','unrelated']);
  stub.onEvent=body=>{
    if(body.key==='prep')throw Error('private message');
    return receipt(body,'sent');
  };
  await run(once);
  assert.deepEqual(calls.slice(1).map(e=>e.key),['prep',other.key]);
  const snapshot=await run(status);
  assert.equal(snapshot.events[0].error,'relay_unavailable');
  assert.ok(!JSON.stringify(snapshot).includes('private message'));
  stub.time+=5000;
  stub.onEvent=body=>receipt(body,body.action==='emit'?'pending':'sent');
  await run(once);
  assert.deepEqual(calls[3],calls[1]);
  assert.equal(calls[4].key,'finish');
  assert.equal((await run(once)).processed,0);
  stub.time+=5000;
  await run(once);
  assert.deepEqual(calls.slice(-2).map(e=>e.action),['status','status']);
  assert.deepEqual((await run(status)).events.map(e=>e.state),['sent','sent']);
});

test('two workers never claim the same event concurrently; uncertain Slack outcome is final',async t=>{
  const {run,calls,stub}=await fixture(t);
  await run(bind);await run(step);
  const gate=Promise.withResolvers(),claimed=Promise.withResolvers();
  stub.onEvent=async body=>{claimed.resolve();await gate.promise;return receipt(body,'uncertain');};
  const worker=run(once);
  await claimed.promise;
  assert.equal((await run(once)).processed,0);
  gate.resolve();
  await worker;
  stub.time+=100000;
  assert.equal((await run(once)).processed,0);
  assert.equal(calls.length,2);
  assert.equal((await run(status)).events[0].state,'uncertain');
});

test('alias changes cannot reroute queued or future steps of an old run',async t=>{
  const {run,calls,stub}=await fixture(t);
  await run(bind);await run(step);
  stub.binding='binding-2';await run([...bind,'--mention','result']);
  await assert.rejects(run(final),{code:'binding_changed'});
  await run(once);
  assert.equal((await run(status)).events[0].state,'cancelled');
  await run(['send','ABB4','other']);
  await run(['unbind','ABB4']);
  assert.equal((await run(once)).counts.cancelled,1);
  assert.ok(calls.every(c=>['bind','unbind'].includes(c.action)));
  await assert.rejects(run(step),{code:'target_unbound'});
});

test('permanent Relay rejections surface only their code; accepted events never revert to emit',async t=>{
  const {run,calls,stub}=await fixture(t);
  await run(bind);await run(step);await run(final);
  stub.onEvent=body=>{
    if(body.action==='status')throw Object.assign(Error('secret'),{status:404,code:'event_not_found'});
    if(body.key==='finish')throw Object.assign(Error('secret'),{status:409,code:'run_closed'});
    return receipt(body,'pending');
  };
  await run(once);
  stub.time+=5000;await run(once);
  assert.deepEqual((await run(status)).events.map(e=>[e.state,e.error]),[['uncertain','event_not_found'],['failed','run_closed']]);
  stub.time+=5000;await run(once);
  assert.equal(calls.length,4);
});

test('installed runtime reuses the Linux agent pairing and creates an owner-only queue',{skip:process.platform!=='linux'},async t=>{
  const root=await temp(t),dir=join(root,'.agent-local');
  await cp(new URL('../skills/notex-install/assets/agent/',import.meta.url),join(root,'agent'),{recursive:true});
  await mkdir(dir,{mode:0o700});
  for(const [name,info] of Object.entries({
    'config.json':{origin:'https://notex.example',deviceId:'pc-1'},
    'secrets.json':{version:1,deviceToken:'a'.repeat(64),siteAccessToken:'fake-site-token'},
    'sessions.json':[session]
  }))await writeFile(join(dir,name),JSON.stringify(info),{mode:0o600});
  const result=await runCli(['targets'],{env:{NOTEX_INSTALL_ROOT:root}});
  assert.equal(result.sessions[0].title,'train');
  const path=join(dir,'events.sqlite');
  assert.equal((await stat(path)).mode&0o777,0o600);
  assert.ok(!(await readFile(path)).includes('fake-site-token'));
});
