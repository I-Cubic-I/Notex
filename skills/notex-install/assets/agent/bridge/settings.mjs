import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

// Tokenize JSONC without altering comments, unrelated settings or string values.
export function patchSetting(source,executable,options={}) {
  const {disable=false,previous,restore=null}=options;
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
  const key='chatgpt.cliExecutable';
  let depth=0,cli;
  for(let n=0;n<tokens.length;n++) {
    const token=tokens[n];
    if(depth===1&&token.text.startsWith('"')&&tokens[n+1]?.text===':') {
      if(JSON.parse(token.text)===key) {
        if(cli)throw new Error('Duplicate '+key+' settings require review.');
        cli=tokens[n+2];
      }
    }
    if(['{','['].includes(token.text))depth++;
    if(['}',']'].includes(token.text))depth--;
  }
  const old=settings[key];
  if(old!=null&&old!==executable&&old!==previous)throw new Error('A different custom Codex executable is configured. Review it before enabling Notex.');
  if(options.inspect)options.inspect(old);
  // Only edit the top-level command. Sync preferences belong to the user.
  if(disable&&(!cli||old==null))return source;
  const value=disable?restore:executable;
  if(cli)return old===value?source:source.slice(0,cli.start)+JSON.stringify(value)+source.slice(cli.end);

  const newline=source.includes('\r\n')?'\r\n':'\n';
  const indent=source.slice(tokens[0].end,tokens[1].start).match(/\n([ \t]+)$/)?.[1]||'  ';
  const property=JSON.stringify(key)+': '+JSON.stringify(value)+(Object.keys(settings).length?',':'');
  return source.slice(0,tokens[0].end)+newline+indent+property+source.slice(tokens[0].end);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [path,executable,mode,previous,restore]=process.argv.slice(2);
  try {
    let source;try{source=await readFile(path,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;source='{}\n';}
    if(!['check','enable','disable'].includes(mode))throw new Error('Unknown settings action.');
    let original;
    const updated=patchSetting(source,executable,{disable:mode==='disable',previous,restore:restore==='codex'?'codex':null,inspect:value=>{original=value;}});
    if(mode==='check')console.log(original==='codex'?'codex':'default');
    else if(updated!==source){
      const temporary=path+'.notex-'+randomUUID()+'.tmp';
      await writeFile(temporary,updated,{flag:'wx',mode:0o600});
      try{
        let latest;try{latest=await readFile(path,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;latest='{}\n';}
        if(latest!==source)throw new Error('VS Code settings changed during setup. Retry after saving.');
        await rename(temporary,path);
      }finally{await unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    }
  }catch(error){console.error(error instanceof SyntaxError?'Invalid VS Code settings JSONC.':error.message);process.exitCode=1;}
}
