import { readFileSync,readdirSync,lstatSync } from 'node:fs';
import { resolve,join,relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const root=resolve(fileURLToPath(new URL('../',import.meta.url)));
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const validPath=value=>typeof value==='string'&&/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(value)&&!value.split('/').some(p=>p==='.'||p==='..');
const excluded=new Set(['.git','outputs','.test-work']);
export function walk(directory,base=directory) {
  const result=[];
  for(const item of readdirSync(directory,{withFileTypes:true})) {
    if(directory===base&&excluded.has(item.name))continue;
    const path=join(directory,item.name),stat=lstatSync(path);
    if(stat.isSymbolicLink())throw new Error('Link is not permitted: '+relative(base,path));
    if(stat.isDirectory())result.push(...walk(path,base));
    else if(stat.isFile())result.push(relative(base,path).replaceAll('\\','/'));
    else throw new Error('Non-regular entry: '+relative(base,path));
  }
  return result.sort();
}
export function inspect(files,base=root) {
  const rules=[
    ['Slack credential',/\bx(?:ox[baprs]|app)-[A-Za-z0-9-]{16,}/],
    ['GitHub credential',/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/],
    ['JWT credential',/\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/],
    ['Private key',/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
    ['Personal Windows path',/[A-Z]:[\\/](?:Users|Notex)[\\/]/i],
    ['Personal Sites address',/https:\/\/[a-z0-9.-]+\.chatgpt\.site\b/i],
    ['Sites project/deployment identity',/\bappg(?:prj|ver|dep)_[a-f0-9]{16,}\b/i],
    ['Slack account identifier',/\b(?!USERPROFILE\b)[TCUW][A-Z0-9]{10,}\b/],
  ];
  for(const file of files) {
    if(!validPath(file))throw new Error('Invalid public path');
    if(file.split('/').includes('.wrangler'))throw new Error('Build cache is not publishable: '+file);
    const environmentExample=file==='templates/sites-relay/.env.example';
    if((!environmentExample&&file.split('/').some(p=>/^\.(?:local|agent-local|receiver-local|bridge-local|env|dev\.vars)(?:\.|$)/.test(p)))||/\.(?:sqlite.*|db|log|xml|pem)$/.test(file))throw new Error('Runtime/private file is not publishable: '+file);
    const path=join(base,file),bytes=readFileSync(path);
    if(bytes.includes(0))throw new Error('Unexpected binary file: '+file);
    const text=bytes.toString('utf8');
    if(environmentExample) {
      const defaults={SLACK_TRANSPORT:'socket',SLACK_CHANNEL_MODE:'per-pc',SLACK_COMMAND:'/notex'};
      for(const line of text.split(/\r?\n/).filter(Boolean)) {
        const match=line.match(/^([A-Z_]+)=(.*)$/);
        if(!match||match[2]!==String(defaults[match[1]]??''))throw new Error('Environment example contains a configured value');
      }
    }
    for(const [label,pattern]of rules)if(pattern.test(text))throw new Error(label+' detected in '+file);
    if(file!=='release-files.json'&&!file.endsWith('/runtime-files.json')&&/(?<![a-f0-9])[a-f0-9]{64}(?![a-f0-9])/i.test(text))throw new Error('Unexplained token-sized literal: '+file);
  }
}
export function audit(base=root) {
  const manifest=JSON.parse(readFileSync(join(base,'release-files.json'),'utf8'));
  if(manifest.version!==1||!Array.isArray(manifest.files))throw new Error('Invalid public file manifest');
  const expected=manifest.files.map(f=>f.path).sort();
  if(new Set(expected).size!==expected.length||expected.includes('release-files.json'))throw new Error('Duplicate/self-referential manifest');
  const actual=walk(base).filter(p=>p!=='release-files.json');
  if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error('Public directory differs from the approved file list');
  inspect([...expected,'release-files.json'],base);
  for(const file of manifest.files)if(hash(readFileSync(join(base,file.path)))!==file.sha256)throw new Error('Public checksum mismatch: '+file.path);
  const skill=join(base,'skills/notex-install');
  const runtime=JSON.parse(readFileSync(join(skill,'runtime-files.json'),'utf8'));
  const runtimeFiles=walk(join(skill,'assets/agent'));
  if(JSON.stringify(runtimeFiles)!==JSON.stringify(runtime.files.map(f=>f.path).sort()))throw new Error('Runtime manifest differs from bundled files');
  for(const file of runtime.files)if(!validPath(file.path)||hash(readFileSync(join(skill,'assets/agent',file.path)))!==file.sha256)throw new Error('Runtime checksum mismatch');
  for(const name of ['engine.mjs','polling.mjs','controls.mjs','activity.mjs','progress.mjs','session-sync.mjs','questions.mjs','question-protocol.mjs','question-identity.mjs']) {
    if(hash(readFileSync(join(skill,'assets/agent',name)))!==hash(readFileSync(join(base,'templates/sites-relay/tests/work-pc',name))))throw new Error('Template tests use an outdated work-PC engine');
  }
  if(hash(readFileSync(join(skill,'assets/agent/question-protocol.mjs')))!==hash(readFileSync(join(base,'templates/sites-relay/relay/question-protocol.mjs'))))throw new Error('Question protocol differs between Site and PC');
  if(hash(readFileSync(join(skill,'assets/agent/question-identity.mjs')))!==hash(readFileSync(join(base,'templates/sites-relay/relay/question-identity.mjs'))))throw new Error('Question identity differs between Site and PC');
  if(hash(readFileSync(join(skill,'assets/agent/attachment-protocol.mjs')))!==hash(readFileSync(join(base,'templates/sites-relay/relay/attachment-protocol.mjs'))))throw new Error('Attachment protocol differs between Site and PC');
  if(hash(readFileSync(join(skill,'assets/agent/diagnostic-protocol.mjs')))!==hash(readFileSync(join(base,'templates/sites-relay/relay/diagnostic-protocol.mjs'))))throw new Error('Diagnostic protocol differs between Site and PC');
  return {files:expected.length+1,runtimeFiles:runtimeFiles.length,knownSecretPatternsFound:0};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {console.log(JSON.stringify(audit()));}catch(error){console.error(error.message);process.exitCode=1;}
}
