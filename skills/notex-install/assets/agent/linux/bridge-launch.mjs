import {readBridgeToken,bridgeConfig,resolveCodex} from '../bridge/environment.mjs';
import {requireLinux} from './files.mjs';
import {spawn} from 'node:child_process';

// No token in argv or on stdout: stdout belongs to the Codex stdio protocol.
try {
  requireLinux();
  if((await bridgeConfig()).enabled===true) {
    process.env.NOTEX_LOCAL_BRIDGE_TOKEN=await readBridgeToken();
    await import('../bridge/entry.mjs');
  }else {
    const child=spawn((await resolveCodex()).executable,process.argv.slice(2),{stdio:'inherit',env:process.env});
    process.exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve(code??1));});
  }
} catch {
  delete process.env.NOTEX_LOCAL_BRIDGE_TOKEN;
  console.error('Notex Remote SSH bridge could not start. Check its setup and remote Codex installation.');
  process.exitCode=1;
}
