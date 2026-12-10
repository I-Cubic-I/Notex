// A conservative, deterministic UI hint, not semantic understanding. Only the
// assistant's original final answer is inspected, never the user's request or
// Slack's rendered/chunked fallback text. Ambiguous endings get no shortcut.
export function requestsConfirmation(text) {
  if(typeof text!=='string')return false;
  let fence,paragraph=[],last;
  for(const line of text.replace(/\r\n?/g,'\n').trimEnd().split('\n')){
    const marker=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if(fence){
      last={line,blocked:true};
      if(marker&&marker[1][0]===fence.char&&marker[1].length>=fence.length&&!marker[2].trim())fence=undefined;
      paragraph=[];continue;
    }
    if(marker){fence={char:marker[1][0],length:marker[1].length};last={line,blocked:true};paragraph=[];continue;}
    if(!line.trim()){paragraph=[];continue;}
    last={line,blocked:/^(?: {4}|\t|\s*(?:>|#|\||[-+*]\s|\d+[.)]\s))/.test(line)};
    paragraph.push(line);
  }
  if(!last||last.blocked||paragraph.join('\n').length>1200)return false;
  const clean=value=>value.replace(/(`+)[\s\S]*?\1/g,'').replace(/!?\[[^\]]*\]\([^)]*\)/g,'').replace(/\*\*|__/g,'').replaceAll('？','?').trim();
  const end=clean(last.line),context=clean(paragraph.join('\n'));
  if((context.match(/\?/g)||[]).length!==1||!end.endsWith('?')||/아니면|또는|혹은|어느|어떤|무엇|왜|어떻게|언제|누가|얼마|몇\s/.test(context))return false;
  if(/^(?:예시|예제|예를\s*들어|예\s*[:：]|참고|인용)/.test(end)||/["“”‘’「」『』]/.test(end))return false;
  return /(?:진행|적용|구현|수정|변경|추가|연결|실행|설치|업데이트|배포|정리|반영|확인|개선|제거|삭제|테스트|계속)(?:할까요|해\s*(?:볼까요|드릴까요|도\s*될까요|도\s*괜찮을까요))\?$/.test(end)||
    /(?:옮길|바꿀|만들|고칠|이어갈|붙일|넣을|살펴볼|해볼|옮겨\s*볼|옮겨\s*드릴)까요\?$/.test(end)||
    /(?:이대로|이렇게|그렇게)\s*(?:할까요|해\s*도\s*될까요)\?$/.test(end);
}
