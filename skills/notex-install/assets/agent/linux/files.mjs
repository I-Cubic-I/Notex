import {constants} from 'node:fs';
import {lstat,mkdir,open,rename,unlink} from 'node:fs/promises';
import {dirname,resolve,parse,sep} from 'node:path';
import {randomUUID} from 'node:crypto';

export function requireLinux() {
  if(process.platform!=='linux')throw new Error('Run this command in the remote Linux terminal. Windows uses the PowerShell helpers.');
  if(Number(process.versions.node.split('.')[0])<24)throw new Error('Node.js 24 or newer is required.');
}

// Refuse symlinks in both existing parents and leaf paths. Never chmod an
// existing path into compliance: it may belong to another installation/user.
export async function noLinks(path) {
  const absolute=resolve(path),root=parse(absolute).root;
  let current=root;
  for(const component of absolute.slice(root.length).split(sep).filter(Boolean)) {
    current=resolve(current,component);
    try {if((await lstat(current)).isSymbolicLink())throw new Error('Linked installation or credential paths are not supported.');}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  return absolute;
}

export async function privateDirectory(path,{create=false}={}) {
  await noLinks(path);
  if(create)await mkdir(path,{recursive:true,mode:0o700});
  const info=await lstat(path);
  if(!info.isDirectory()||info.uid!==process.getuid()||(info.mode&0o077))throw new Error('Notex state must be a directory owned by this user with mode 0700.');
  // An ancestor writable by another user could replace the private directory.
  for(let parent=dirname(resolve(path));;parent=dirname(parent)) {
    const entry=await lstat(parent);
    const trustedOwner=entry.uid===0||entry.uid===process.getuid();
    const stickyRoot=entry.uid===0&&Boolean(entry.mode&0o1000);
    if(!trustedOwner||((entry.mode&0o022)&&!stickyRoot))throw new Error('Notex state has an unsafe parent directory.');
    if(parent===dirname(parent))break;
  }
  return path;
}

export async function privateFile(path,{socket=false}={}) {
  await privateDirectory(dirname(path));
  const info=await lstat(path);
  if(!(socket?info.isSocket():info.isFile())||info.uid!==process.getuid()||(info.mode&0o077)||(!socket&&info.nlink!==1))throw new Error('Notex credentials and local sockets must belong only to this user.');
  return info;
}

export async function readPrivateJson(path) {
  await privateFile(path);
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const info=await file.stat();
    if(!info.isFile()||info.uid!==process.getuid()||(info.mode&0o077)||info.nlink!==1||info.size>65536)throw new Error('Invalid private Notex file.');
    try{return JSON.parse(await file.readFile('utf8'));}catch{throw new Error('Invalid private Notex file.');}
  } finally {await file.close();}
}

export async function writePrivateJson(path,value,{exclusive=false}={}) {
  await privateDirectory(dirname(path));await noLinks(path);
  try {await privateFile(path);if(exclusive)throw new Error('Existing Notex state must be preserved.');}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const temporary=exclusive?path:path+'.'+randomUUID()+'.tmp';
  const file=await open(temporary,'wx',0o600);
  try {await file.writeFile(JSON.stringify(value,null,2)+'\n');await file.sync();}
  finally {await file.close();}
  if(!exclusive) {
    try {await rename(temporary,path);}finally {await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
  }
}
