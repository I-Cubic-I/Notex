import {readFile,writeFile,rename} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

// Tokenize JSONC without altering comments, unrelated settings or string values.
export function patchSetting(source,executable,{disable=false}={}) {
  const tokens=[];let i=source.charCodeAt(0)===0xfeff?1:0;
  while(i<source.length) {
    if(/\s/.test(source[i])){i++;continue;}
    if(source.startsWith('//',i)){const end=source.indexOf('\n',i);i=end<0?source.length:end+1;continue;}
    if(source.startsWith('/*',i)){const end=source.indexOf('*/',i+2);if(end<0)throw new Error('Invalid settings comment.');i=end+2;continue;}
    const start=i;
    if(source[i]==='"') {
      i++;let escaped=false;
      while(i<source.length){const c=source[i++];if(!escaped&&c==='"')break;if(!escaped&&c==='\\')escaped=true;else escaped=false;}
    } else if('{}[]:,'.includes(source[i]))i++;
    else {while(i<source.length&&!/[\s{}\[\]:,]/.test(source[i])&&!source.startsWith('//',i)&&!source.startsWith('/*',i))i++;}
    tokens.push({start,end:i,text:source.slice(start,i)});
  }
  const normalized=tokens.filter((t,n)=>!(t.text===','&&['}',']'].includes(tokens[n+1]?.text))).map(t=>t.text).join('');
  const settings=JSON.parse(normalized);
  if(!settings||typeof settings!=='object'||Array.isArray(settings))throw new Error('VS Code settings must be an object.');
  const key='chatgpt.cliExecutable',old=settings[key];
  if(old!=null&&old!==executable)throw new Error('A different custom Codex executable is configured. Review it before enabling Notex.');
  const value=disable?null:executable;
  let depth=0,found;
  for(let n=0;n<tokens.length;n++) {
    const token=tokens[n];
    if(depth===1&&token.text.startsWith('"')&&JSON.parse(token.text)===key&&tokens[n+1]?.text===':') {
      if(found)throw new Error('Duplicate Codex executable settings require review.');
      found=tokens[n+2];
    }
    if(['{','['].includes(token.text))depth++;
    if(['}',']'].includes(token.text))depth--;
  }
  if(found)return source.slice(0,found.start)+JSON.stringify(value)+source.slice(found.end);
  if(disable)return source;
  const first=tokens[0];
  return source.slice(0,first.end)+'\n  '+JSON.stringify(key)+': '+JSON.stringify(value)+(Object.keys(settings).length?',':'')+source.slice(first.end);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [path,executable,mode]=process.argv.slice(2);
  try {
    let source;try{source=await readFile(path,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;source='{}\n';}
    const updated=patchSetting(source,executable,{disable:mode==='disable'});
    if(updated!==source){const temporary=path+'.notex-'+randomUUID()+'.tmp';await writeFile(temporary,updated,{flag:'wx'});await rename(temporary,path);}
    console.log('Codex executable setting '+(mode==='disable'?'restored to default.':'configured. Reload the VS Code window after current work finishes.'));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
