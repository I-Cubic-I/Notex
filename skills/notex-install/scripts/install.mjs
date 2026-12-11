import {fileURLToPath} from 'node:url';
import {install} from '../assets/agent/linux/install.mjs';
import {requireLinux} from '../assets/agent/linux/files.mjs';

try {
  requireLinux();const args=process.argv.slice(2),options={};
  for(let i=0;i<args.length;i++) {
    if(args[i]==='--register-skills'&&!options.registerSkills){options.registerSkills=true;continue;}
    if(args[i]==='--install-root'&&!options.installRoot&&args[i+1]&&!args[i+1].startsWith('--')){options.installRoot=args[++i];continue;}
    throw new Error('Usage: install.mjs [--install-root <directory>] [--register-skills]');
  }
  console.log(JSON.stringify(await install(fileURLToPath(new URL('../',import.meta.url)),options)));
  console.log('Next: connect this work PC and set up its Remote SSH bridge. No conversation was registered.');
}catch(error){console.error(error.message);process.exitCode=1;}
