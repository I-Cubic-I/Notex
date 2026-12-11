import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {argumentsFor} from '../assets/agent/linux/manage.mjs';
import {requireLinux} from '../assets/agent/linux/files.mjs';

try {
  requireLinux();const argv=process.argv.slice(2),{root}=argumentsFor(argv);
  const installed=await import(pathToFileURL(join(root,'agent/linux/manage.mjs')).href);
  await installed.run(argv);
}catch(error){console.error(error.code==='ERR_MODULE_NOT_FOUND'?'Install the Linux work-PC agent first.':error.message);process.exitCode=1;}
