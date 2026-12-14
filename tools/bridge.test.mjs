import test from 'node:test';
import assert from 'node:assert/strict';
import {AppServerRouter,JsonLines} from '../skills/notex-install/assets/agent/bridge/router.mjs';
import {patchSetting} from '../skills/notex-install/assets/agent/bridge/settings.mjs';

function harness(t,{registered=true,active=false,reply=true,timeoutMs=100}={}) {
  const requests=[],frontend=[];
  const router=new AppServerRouter({timeoutMs,isRegistered:async()=>registered,
    sendFrontend:line=>frontend.push(line),sendBackend:line=>{
      const request=JSON.parse(line);requests.push(request);
      if(!reply||request.method==='initialize')return;
      let result;
      if(request.method==='thread/loaded/list')result={data:['conversation-001']};
      if(request.method==='thread/read')result={thread:{id:'conversation-001',status:{type:active?'active':'idle',activeFlags:[]},model:'test-model',preview:'private preview',instructions:'private instructions',turns:[{items:['private analysis']}]}};
      if(request.method==='thread/turns/list')result={data:[{id:'turn-previous-001',status:active?'inProgress':'completed',items:['private content']}]};
      if(request.method==='turn/start')result={turn:{id:'turn-started-001',items:['private content']}};
      if(request.method==='model/list')result={data:[{model:'test-sol',hidden:false,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'},{reasoningEffort:'high'}]}],nextCursor:null};
      if(request.method==='account/rateLimits/read')result={accountId:'private-account',credits:{secret:'private-credit'},rateLimits:{limitId:'codex',primary:{usedPercent:25,windowDurationMins:300,resetsAt:1800000000}}};
      if(result)queueMicrotask(()=>router.fromBackend(JSON.stringify({id:request.id,result})));
    }});
  router.fromFrontend(JSON.stringify({id:'editor-init',method:'initialize',params:{clientInfo:{name:'vscode'}}}));
  router.fromBackend(JSON.stringify({id:'editor-init',result:{userAgent:'test'}}));
  t.after(()=>router.close());return {router,requests,frontend};
}
test('the bridge preserves editor initialization, notifications and approval messages verbatim',t=>{
  const h=harness(t),line='{"id":7,"method":"item/commandExecution/requestApproval","params":{"threadId":"conversation-001"}}';
  h.router.fromBackend(line);assert.equal(h.frontend.at(-1),line+'\n');
  const answer='{"id":7,"result":{"decision":"decline"}}';h.router.fromFrontend(answer);
  assert.deepEqual(h.requests.at(-1),JSON.parse(answer));
});
test('status only projects metadata for the exact loaded conversation',async t=>{
  const h=harness(t);const state=await h.router.status('conversation-001');
  assert.deepEqual(state,{id:'conversation-001',turns:[{turnId:'turn-previous-001',status:'completed'}],threadRuntimeStatus:{type:'idle'},latestModel:'test-model'});
  assert.equal(JSON.stringify(state).includes('private'),false);
  await assert.rejects(h.router.status('conversation-other'),{code:'IPC_NO_OWNER'});
  assert.equal(h.frontend.length,1,'internal read results are not sent to the editor');
  assert.equal(h.requests.some(r=>['thread/start','thread/resume','thread/fork'].includes(r.method)),false);
});
test('a registered follow-up uses the same thread and inherits all existing execution settings',async t=>{
  const h=harness(t),result=await h.router.start('conversation-001','change the menu');
  assert.deepEqual(result,{turn:{id:'turn-started-001'}});
  const request=h.requests.find(r=>r.method==='turn/start');
  assert.deepEqual(Object.keys(request.params).sort(),['clientUserMessageId','input','threadId']);
  assert.equal(request.params.threadId,'conversation-001');
  assert.deepEqual(request.params.input,[{type:'text',text:'change the menu',text_elements:[]}]);
});
test('unregistered and busy conversations never dispatch a turn',async t=>{
  for(const options of [{registered:false},{active:true}]) {
    const h=harness(t,options);await assert.rejects(h.router.start('conversation-001','test'),{code:options.active?'IPC_BUSY':'IPC_SESSION_NOT_REGISTERED'});
    assert.equal(h.requests.some(r=>r.method==='turn/start'),false);
  }
});
test('management inspection projects model and usage metadata without executing a turn',async t=>{
  const h=harness(t);
  const usage={method:'thread/tokenUsage/updated',params:{threadId:'conversation-001',tokenUsage:{last:{totalTokens:10000},modelContextWindow:200000,private:'private history'}}};
  h.router.fromBackend(JSON.stringify(usage));
  const before=h.frontend.length,status=await h.router.inspect('conversation-001','status');
  assert.deepEqual(status.context,{usedTokens:10000,windowTokens:200000});assert.equal(status.limits[0].primary.usedPercent,25);
  assert.equal(JSON.stringify(status).includes('private'),false);assert.equal(h.frontend.length,before);
  const models=await h.router.inspect('conversation-001','models');assert.deepEqual(models.models[0].efforts,['medium','high']);
  assert.equal(h.requests.some(r=>['turn/start','thread/resume','thread/start'].includes(r.method)),false);
  await assert.rejects(harness(t,{registered:false}).router.inspect('conversation-001','models'),{code:'IPC_SESSION_NOT_REGISTERED'});
});
test('a model choice applies only to a real follow-up and never changes execution permissions',async t=>{
  const h=harness(t);
  await h.router.start('conversation-001','requested work',{model:'test-sol',effort:'high'});
  const turn=h.requests.find(r=>r.method==='turn/start');assert.equal(turn.params.model,'test-sol');assert.equal(turn.params.effort,'high');
  assert.deepEqual(Object.keys(turn.params).sort(),['clientUserMessageId','effort','input','model','threadId']);
  const invalid=harness(t);await assert.rejects(invalid.router.start('conversation-001','work',{model:'invalid',effort:'high'}),{code:'IPC_INVALID_ARGUMENT'});
  assert.equal(invalid.requests.some(r=>r.method==='turn/start'),false);
});
test('concurrent requests cannot dispatch two turns and a pending editor turn blocks dispatch',async t=>{
  const h=harness(t);const first=h.router.start('conversation-001','first');
  await assert.rejects(h.router.start('conversation-001','second'),{code:'IPC_BUSY'});await first;
  const pending=harness(t,{reply:false});pending.router.frontendTurns.set('editor-turn','conversation-001');
  // Metadata remains idle, but the editor has already submitted its new turn.
  pending.router.status=async()=>({threadRuntimeStatus:{type:'idle'},turns:[]});
  await assert.rejects(pending.router.start('conversation-001','third'),{code:'IPC_BUSY'});
});
test('unconfirmed writes stay uncertain and late bridge responses are consumed',async t=>{
  const h=harness(t,{reply:false,timeoutMs:10});
  await assert.rejects(h.router.request('turn/start',{threadId:'conversation-001'},true),{code:'IPC_OUTCOME_UNKNOWN',outcomeUnknown:true});
  const request=h.requests.at(-1),before=h.frontend.length;
  h.router.fromBackend(JSON.stringify({id:request.id,result:{turn:{id:'turn-late-001'}}}));
  assert.equal(h.frontend.length,before);
  assert.equal(h.requests.filter(r=>r.method==='turn/start').length,1);
});
test('split JSONL frames preserve UTF-8 and enforce a bounded line size',()=>{
  const lines=[],decoder=new JsonLines(line=>lines.push(JSON.parse(line)));
  const bytes=Buffer.from(JSON.stringify({message:'메뉴 수정 😀'})+'\n');
  for(const byte of bytes)decoder.push(Buffer.from([byte]));
  assert.deepEqual(lines,[{message:'메뉴 수정 😀'}]);
  assert.throws(()=>new JsonLines(()=>{},{maxBytes:3}).push(Buffer.from('1234')),{code:'IPC_FRAME_SIZE'});
});
test('VS Code settings preserve JSONC and unrelated values and refuse an existing custom executable',()=>{
  const source='// settings\n{\n  "editor.fontSize": 16, // keep\n  "test": "https://example.invalid/*literal*/",\n}\n';
  const changed=patchSetting(source,'bridge.exe');
  assert.ok(changed.includes('"editor.fontSize": 16, // keep'));
  assert.ok(changed.includes('"test": "https://example.invalid/*literal*/"'));
  assert.equal(patchSetting(changed,'bridge.exe'),changed);
  assert.ok(patchSetting(changed,'bridge.exe',{disable:true}).includes('"chatgpt.cliExecutable": null'));
  assert.throws(()=>patchSetting('{"chatgpt.cliExecutable":"custom.exe"}','bridge.exe'),/different custom/);
  assert.throws(()=>patchSetting('{"chatgpt.cliExecutable":null,"chatgpt.cliExecutable":null}','bridge.exe'),/Duplicate/);
});

test('bridge setup only changes the command and leaves all sync preferences untouched',()=>{
  const key='chatgpt.cliExecutable',ignore='settingsSync.ignoredSettings',launcher='codex';
  for(const initial of [{},{[key]:launcher},{[ignore]:[]},{[key]:null,[ignore]:['editor.fontSize']},
    {[ignore]:['editor.fontSize'],[key]:null},{[ignore]:[key,'editor.fontSize']},
    {other:{[ignore]:['nested'],[key]:'nested.exe'}}]) {
    const changed=patchSetting(JSON.stringify(initial),launcher);
    const settings=JSON.parse(changed);
    assert.deepEqual(settings,{...initial,[key]:launcher});
    assert.equal(patchSetting(changed,launcher),changed);
    const disabled=patchSetting(changed,launcher,{disable:true});
    assert.deepEqual(JSON.parse(disabled),{...settings,[key]:null});
    assert.equal(patchSetting(disabled,launcher),changed);
  }
  assert.equal(patchSetting('{}',launcher,{disable:true}),'{}');
});
test('editing the command leaves JSONC comments, line endings and sync exclusions intact',()=>{
  const source='\uFEFF{\r\n\t"settingsSync.ignoredSettings": [ // keep this list\r\n\t\t"editor.fontSize", /* keep */\r\n\t],\r\n}\r\n';
  const changed=patchSetting(source,'bridge.exe');
  assert.ok(changed.startsWith('\uFEFF{\r\n\t"chatgpt.cliExecutable": "bridge.exe",\r\n'));
  assert.ok(changed.includes('[ // keep this list\r\n\t\t"editor.fontSize", /* keep */'));
  assert.equal(patchSetting(changed,'bridge.exe'),changed);
  const existing='{"settingsSync.ignoredSettings": [/* local */ "chatgpt.cliExecutable",], "chatgpt.cliExecutable":"bridge.exe"}';
  assert.equal(patchSetting(existing,'bridge.exe'),existing);
});
test('explicit sync preferences are retained when enabling and disabling the portable command',()=>{
  for(const value of [['-chatgpt.cliExecutable'],['chatgpt.cliExecutable'],['editor.fontSize','-chatgpt.cliExecutable']]){
    const initial={'settingsSync.ignoredSettings':value,'chatgpt.cliExecutable':null};
    const updated=patchSetting(JSON.stringify(initial),'codex');
    assert.deepEqual(JSON.parse(updated),{...initial,'chatgpt.cliExecutable':'codex'});
    assert.equal(patchSetting(updated,'codex',{disable:true}),JSON.stringify(initial));
  }
});
