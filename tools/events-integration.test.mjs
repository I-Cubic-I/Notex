import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fixture} from '../templates/sites-relay/tests/harness.mjs';
import {install} from '../skills/notex-install/assets/agent/linux/install.mjs';
import {installEvents} from '../events/install.mjs';
import {runCli} from '../events/cli.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const linux = process.platform === 'linux';

async function setup(t) {
  const f = fixture();
  const base = await mkdtemp(join(tmpdir(), 'notex-integration-'));
  t.after(async () => { f.close(); await rm(base, {recursive:true, force:true}); });
  const root = join(base, "user's work PC"), bin = join(base, '.local/bin');
  const dataDir = join(root, '.agent-local');
  await mkdir(dataDir, {recursive:true, mode:0o700});
  const pc = await f.pair('gpu-01');
  const session = await f.session(pc);
  await f.relay.flush();
  const thread = f.database.prepare('SELECT root_ts FROM sessions WHERE id=?').get(session.id).root_ts;
  assert.ok(thread);
  const config = {deviceId:pc.id, origin:'https://relay.test'};
  const sessions = [{id:session.id, conversationId:session.conversationId, title:'Test', mode:'watch', registrationKey:session.registrationKey}];
  await writeFile(join(dataDir, 'sessions.json'), JSON.stringify(sessions), {mode:0o600});
  let clock = 1_800_000_000_000;
  const advance = () => { clock += 5000; f.advance(5000); };
  advance();
  const runtime = {dataDir, config, client:{async post(path, body) {
    assert.equal(path, '/api/relay/device/events');
    const {data, status} = await f.device(pc, 'events', body);
    if (status >= 400) throw Object.assign(new Error(), {status, code:data.error});
    // Mirror the worker's successful POST hook. Slack calls only hit the fixture.
    await f.relay.flush();
    return data;
  }}};
  const cli = (args, stdin) => runCli(args, {runtime, stdin, now:()=>clock, env:{CODEX_THREAD_ID:session.conversationId}});
  return {base, root, bin, f, dataDir, config, pc, session, thread, advance, cli, runtime};
}

test('CLI and JSON share an idempotent Relay receipt across worker restarts and a lost ACK', async t => {
  const {f, thread, cli, runtime, advance} = await setup(t);
  await cli(['bind','ABB4','--current']);
  const args = ['send','ABB4','전처리 완료','--kind','step','--run','train-042','--key','prep','--progress','1/3'];
  assert.equal((await cli(args)).state, 'queued');
  const event = {target:'ABB4', title:'전처리 완료', kind:'step', run:'train-042', key:'prep', progress:[1,3]};
  assert.equal((await cli(['send','--json'], JSON.stringify(event))).duplicate, true);
  const send = runtime.client.post;
  let drop = true;
  runtime.client.post = async (path, body) => {
    const receipt = await send(path, body);
    if (drop) { drop = false; throw new Error('Simulated lost reply after delivery'); }
    return receipt;
  };
  const worker = () => cli(['worker','--once']);
  await worker();
  advance();
  await worker();
  advance();
  await worker();
  const {events} = await cli(['status','ABB4','--run','train-042']);
  assert.deepEqual(events.map(e => e.state), ['sent']);
  const replies = f.apiCalls.filter(r => r.method === 'chat.postMessage' && r.body.thread_ts === thread);
  assert.equal(replies.length, 1);
  assert.match(replies[0].body.text, /1\/3 전처리 완료/);
  assert.match(replies[0].body.text, /<@UTEST>/);
  assert.equal(f.database.prepare('SELECT count(*) AS n FROM completions').get().n, 0);
  await cli(['unbind','ABB4']);
  await assert.rejects(cli(args), {code:'target_unbound'});
});

test('Linux installer preserves the agent and refuses PATH collisions or modified modules', {skip:!linux}, async t => {
  const {root, bin, base} = await setup(t);
  const skill = join(repo, 'skills/notex-install');
  await install(skill, {installRoot:root});
  const collision = join(base, 'other');
  await mkdir(collision);
  await writeFile(join(collision, 'notex'), 'other', {mode:0o700});
  await assert.rejects(installEvents({root,bin,search:collision}), /different notex/);
  assert.equal(await readFile(join(collision,'notex'),'utf8'), 'other');
  assert.equal((await installEvents({root,bin,search:bin})).pathReady, true);
  const {reused,command} = await installEvents({root,bin,search:bin});
  assert.equal(reused, true);
  assert.equal(execFileSync(command, ['--version'], {encoding:'utf8'}).trim(), 'notex-sdk 0.1.0');
  assert.equal((await install(skill, {installRoot:root})).reused, true);
  await writeFile(join(root,'events/cli.mjs'), 'changed');
  await assert.rejects(installEvents({root,bin,search:bin}), /differs/);
});

// Run with NOTEX_TEST_PYTHON=1 in a Linux environment containing python3.
test('Python SDK and installed Linux launcher write one event and send it to the paired thread', {
  skip:!linux || process.env.NOTEX_TEST_PYTHON !== '1'
}, async t => {
  const {root, bin, f, dataDir, config, pc, thread, advance, cli} = await setup(t);
  await install(join(repo,'skills/notex-install'), {installRoot:root});
  const {command} = await installEvents({root,bin,search:bin});
  for (const [filename, value] of Object.entries({
    'config.json':config, 'secrets.json':{version:1, deviceToken:pc.token, siteAccessToken:'test-only'}
  })) await writeFile(join(dataDir,filename), JSON.stringify(value), {mode:0o600});
  await cli(['bind','ABB4','--current','--mention','failure']);
  // The injected mock on Linux created the file with the test process's umask.
  await chmod(join(dataDir,'events.sqlite'),0o600);
  const env = {...process.env, NOTEX_CLI:command, PYTHONPATH:join(repo, 'python/src'), PYTHONUTF8:'1'};
  const python = src => JSON.parse(execFileSync('python3', ['-B','-c',src], {env,encoding:'utf8'}));
  const receipt = python([
    'from notex import Run', 'import json',
    'run = Run("ABB4", id="train-042")',
    'print(json.dumps(run.step("전처리 완료", key="prep", progress=(1, 3))))'
  ].join('\n'));
  assert.equal(receipt.state,'queued');
  const second = JSON.parse(execFileSync(command, [
    'send','ABB4','전처리 완료','--run','train-042','--key','prep','--kind','step','--progress','1/3','--json'
  ], {env,encoding:'utf8'}));
  assert.equal(second.duplicate, true);
  assert.equal((await stat(join(dataDir,'events.sqlite'))).mode & 0o777, 0o600);
  const failure = python([
    'from notex import Run', 'import json',
    'print(json.dumps(Run("ABB4", id="train-042").failed("학습 실패", progress=(2, 3))))'
  ].join('\n'));
  assert.equal(failure.key,'finish');
  for (let i=0; i<3; i++) { await cli(['worker','--once']); advance(); }
  const replies = f.apiCalls.filter(r => r.method === 'chat.postMessage' && r.body.thread_ts === thread);
  assert.equal(replies.length,2);
  assert.doesNotMatch(replies[0].body.text, /<@UTEST>/);
  assert.match(replies[1].body.text, /<@UTEST>.*2\/3 학습 실패/);
  assert.deepEqual((await cli(['status','ABB4','--run','train-042'])).events.map(r=>r.state),['sent','sent']);
});
