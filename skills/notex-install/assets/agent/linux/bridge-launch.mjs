import {readBridgeToken,bridgeConfig} from '../bridge/environment.mjs';
import {requireLinux} from './files.mjs';

// No token in argv or on stdout: stdout belongs to the Codex stdio protocol.
try {
  requireLinux();
  const args=process.argv.slice(2);
  if(process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE==='codex_vscode'&&args.includes('app-server')&&(await bridgeConfig()).enabled===true) {
    process.env.NOTEX_LOCAL_BRIDGE_TOKEN=await readBridgeToken();
    await import('../bridge/entry.mjs');
  }else {
    await import('../bridge/plain.mjs');
  }
} catch {
  delete process.env.NOTEX_LOCAL_BRIDGE_TOKEN;
  console.error('Notex Remote SSH bridge could not start. Check its setup and remote Codex installation.');
  process.exitCode=1;
}
