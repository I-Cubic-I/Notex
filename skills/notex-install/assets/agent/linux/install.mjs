import {readFile,readdir,lstat,mkdir,mkdtemp,copyFile,chmod,rename,rm} from 'node:fs/promises';
import {join,dirname,resolve,sep,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {privateDirectory,noLinks} from './files.mjs';

export function defaultInstallRoot() {
  const data=process.env.XDG_DATA_HOME??join(homedir(),'.local/share');
  if(!isAbsolute(data))throw new Error('XDG_DATA_HOME must be an absolute path.');
  return join(data,'notex');
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const relativePath=/^[a-z0-9][a-z0-9.-]*(?:\/[a-z0-9][a-z0-9.-]*)*\.(mjs|ps1|json|md|cs)$/i;
export async function tree(directory,base=directory) {
  await noLinks(directory);const files=[];
  for(const entry of await readdir(directory,{withFileTypes:true})) {
    const path=join(directory,entry.name),info=await lstat(path);
    if(info.isSymbolicLink())throw new Error('Links are not allowed in an installation.');
    if(info.isDirectory())files.push(...await tree(path,base));
    else if(info.isFile())files.push(path.slice(base.length+1).split(sep).join('/'));
    else throw new Error('Only regular runtime files can be installed.');
  }
  return files.sort();
}
export async function checkedBundle(skillRoot) {
  const source=join(skillRoot,'assets/agent');await noLinks(join(skillRoot,'runtime-files.json'));
  const manifest=JSON.parse(await readFile(join(skillRoot,'runtime-files.json'),'utf8'));
  if(manifest.version!==1||!Array.isArray(manifest.files)||manifest.files.length<10)throw new Error('Invalid runtime manifest.');
  const seen=new Set();
  for(const entry of manifest.files) {
    if(!relativePath.test(entry.path)||entry.path.split('/').some(p=>p==='.'||p==='..')||seen.has(entry.path)||!/^[a-f0-9]{64}$/.test(entry.sha256??''))throw new Error('Invalid runtime manifest entry.');
    seen.add(entry.path);const file=join(source,entry.path);await noLinks(file);
    if(!(await lstat(file)).isFile()||digest(await readFile(file))!==entry.sha256)throw new Error('Runtime checksum mismatch. Download the complete trusted release again.');
  }
  if(JSON.stringify(await tree(source))!==JSON.stringify([...seen].sort()))throw new Error('Runtime files differ from the manifest.');
  return {source,files:manifest.files};
}
async function existingMatches(target,files) {
  try{await lstat(target);}catch(error){if(error.code==='ENOENT')return false;throw error;}
  await noLinks(target);
  if(JSON.stringify(await tree(target))!==JSON.stringify(files.map(f=>f.path).sort()))throw new Error('An existing different installation needs a reviewed update. Nothing was replaced.');
  for(const file of files)if(digest(await readFile(join(target,file.path)))!==file.sha256)throw new Error('An existing different installation needs a reviewed update. Nothing was replaced.');
  return true;
}
async function copyTree(plan) {
  if(plan.exists)return;
  const parent=dirname(plan.target);await noLinks(parent);await mkdir(parent,{recursive:true,mode:0o700});
  const stage=await mkdtemp(join(parent,'.notex-stage-'));
  try {
    for(const file of plan.files) {
      const target=join(stage,file.path);await mkdir(dirname(target),{recursive:true,mode:0o700});
      await copyFile(join(plan.source,file.path),target);await chmod(target,0o600);
      if(digest(await readFile(target))!==file.sha256)throw new Error('Copied files failed checksum verification.');
    }
    // Do not replace an installation that appeared after preflight.
    try{await lstat(plan.target);throw new Error('An installation appeared during setup; nothing was replaced.');}catch(error){if(error.code!=='ENOENT')throw error;}
    await rename(stage,plan.target);
  } finally {
    if(!resolve(stage).startsWith(resolve(parent)+sep))throw new Error('Unsafe installation cleanup path.');
    await rm(stage,{recursive:true,force:true});
  }
}
export async function install(skillRoot,{installRoot=defaultInstallRoot(),registerSkills=false,skillsRoot=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'skills')}={}) {
  const bundle=await checkedBundle(skillRoot),root=resolve(installRoot);
  if(root===resolve(bundle.source)||root.startsWith(resolve(bundle.source)+sep))throw new Error('Install outside the bundled runtime.');
  await noLinks(root);
  const plans=[{...bundle,target:join(root,'agent')}];
  if(registerSkills) {
    for(const name of ['notex-install','notex','notex-connect']) {
      const source=join(dirname(skillRoot),name),files=[];
      for(const path of await tree(source))files.push({path,sha256:digest(await readFile(join(source,path)))});
      if(!files.some(f=>f.path==='SKILL.md'))throw new Error('Install all three skills from the same repository revision.');
      plans.push({source,files,target:join(resolve(skillsRoot),name)});
    }
  }
  // Preflight every destination before changing any of them.
  for(const plan of plans)plan.exists=await existingMatches(plan.target,plan.files);
  await privateDirectory(root,{create:true});
  for(const plan of plans)await copyTree(plan);
  return {installed:true,reused:plans[0].exists,skillsRegistered:registerSkills,installRoot:root};
}
