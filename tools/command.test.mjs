import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {win32} from 'node:path';
import {patchSetting} from '../skills/notex-install/assets/agent/bridge/settings.mjs';
import {windowsRegistry} from '../skills/notex-install/assets/agent/bridge/environment.mjs';

test('migrate the verified former launcher without adding a sync exclusion',()=>{
  const previous='owned/notex-codex.exe',key='chatgpt.cliExecutable',ignore='settingsSync.ignoredSettings';
  const original=JSON.stringify({[key]:previous,[ignore]:['test.other']});
  const current=patchSetting(original,'codex',{previous});
  assert.deepEqual(JSON.parse(current),{[key]:'codex',[ignore]:['test.other']});
  assert.equal(patchSetting(current,'codex',{previous}),current);
  assert.deepEqual(JSON.parse(patchSetting(current,'codex',{disable:true})),{[key]:null,[ignore]:['test.other']});
  assert.equal(patchSetting(current,'codex',{disable:true,restore:'codex'}),current);
  assert.throws(()=>patchSetting(original,'codex',{previous:'other/notex-codex.exe'}),/different custom/);
});
test('Windows selects only the registered local or SSH extension root',()=>{
  const home='D:\\profile',local=win32.join(home,'.vscode','extensions'),remote=win32.join(home,'.vscode-server','extensions');
  const tail='\\openai.chatgpt-1.2.3-win32-x64\\bin\\windows-x86_64';
  assert.equal(windowsRegistry(home,'anything;'+remote+tail),remote);
  assert.equal(windowsRegistry(home,remote+tail+';'+local+tail),local);
  assert.equal(windowsRegistry(home,'D:\\elsewhere'+tail),local);
});
test('Windows user PATH changes are reversible and respect existing native CLIs',{skip:process.platform!=='win32'},()=>{
  const script=fileURLToPath(new URL('./command-path.test.ps1',import.meta.url));
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',script],{windowsHide:true,stdio:'pipe'});
});
