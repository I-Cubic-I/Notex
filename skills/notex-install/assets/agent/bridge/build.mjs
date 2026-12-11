import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
// Include modules loaded by the long-lived bridge. Adding a dependency requires
// updating this list; client-only changes do not require an editor reload.
export async function bridgeBuild(){
 const files=['build.mjs','entry.mjs','router.mjs','questions.mjs','environment.mjs','endpoint.mjs','../linux/files.mjs','../question-protocol.mjs','../vendor/codex-ipc.mjs','../vendor/user-input.mjs'];
 const hash=createHash('sha256');for(const file of files){hash.update(file+'\0');hash.update(await readFile(new URL(file,import.meta.url)));}return hash.digest('hex');
}
