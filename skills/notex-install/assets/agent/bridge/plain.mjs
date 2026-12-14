import {spawn} from 'node:child_process';
import {resolveCodex} from './environment.mjs';

// A direct terminal invocation must keep its TTY. Resolve the real executable
// by the extension registry, never by the command name that got us here.
delete process.env.NOTEX_LOCAL_BRIDGE_TOKEN;
try {
  const {executable}=await resolveCodex();
  const child=spawn(executable,process.argv.slice(2),{stdio:'inherit'});
  process.exitCode=await new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('exit',code=>resolve(code??1));
  });
} catch {
  console.error('Cannot run the bundled Codex. Check the VS Code Codex extension.');
  process.exitCode=1;
}
