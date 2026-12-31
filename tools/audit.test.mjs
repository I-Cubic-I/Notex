import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve,sep,dirname} from 'node:path';
import {root,inspect} from './audit.mjs';

function check(file,contents,expected) {
  const base=join(root,'.test-work');mkdirSync(base,{recursive:true});
  const dir=mkdtempSync(join(base,'audit-'));
  try {
    mkdirSync(dirname(join(dir,file)),{recursive:true});writeFileSync(join(dir,file),contents);
    if(expected)assert.throws(()=>inspect([file],dir),expected);
    else assert.doesNotThrow(()=>inspect([file],dir));
  } finally {
    if(!resolve(dir).startsWith(resolve(base)+sep))throw new Error('Unsafe test cleanup path');
    rmSync(dir,{recursive:true});
  }
}
test('the one approved environment example permits only empty values and documented defaults',()=>{
  const file='templates/sites-relay/.env.example';
  check(file,'SLACK_BOT_TOKEN=\nSLACK_TRANSPORT=socket\n');
  check(file,'SLACK_BOT_TOKEN=accidentally-configured\n',/configured value/);
  check('templates/sites-relay/.env','SLACK_BOT_TOKEN=\n',/private file/);
  check('other/.env.example','SLACK_BOT_TOKEN=\n',/private file/);
});
test('publication rejects hosting identities, actual credentials, and private origins',()=>{
  check('templates/sites-relay/.wrangler/cache/cf.json','{}',/Build cache/);
  check('hosting.json',JSON.stringify({project_id:'appgprj_'+'a'.repeat(32)}),/identity/);
  check('note.md','xoxb-'+'a'.repeat(24),/credential/);
  check('note.md','https://'+'private-example'+'.chatgpt.site',/Sites address/);
  check('note.md','C'+'0A'.repeat(6),/account identifier/);
});
test('generic Windows documentation and fabricated short Slack fixtures remain publishable',()=>{
  check('guide.md','%USERPROFILE%\\.codex\\skills\nTTEST UTEST CTEST');
});

test('SDK documentation uses the public demo alias in Python and CLI examples',()=>{
  for(const path of ['python/README.md','docs/reference/events.md']){
    const contents=readFileSync(join(root,path),'utf8');
    const aliases=[
      ...Array.from(contents.matchAll(/(?:\bRun\(\s*|\btarget\s*=\s*)["']([^"']+)["']/g), match=>match[1]),
      ...Array.from(contents.matchAll(/\bnotex (?:send|bind|unbind|status) ([\w.-]+)/g), match=>match[1])
    ];
    assert.ok(aliases.length && aliases.every(alias=>alias==='demo'), 'Use demo for examples in '+path);
  }
});
