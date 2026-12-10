export const NUMBER_REACTIONS=Object.freeze(['one','two','three','four','five','six','seven','eight','nine','keycap_ten']);
const text=(s,n)=>typeof s==='string'&&s.trim().length>0&&s.length<=n;
export const requestKey=r=>JSON.stringify(r);
export function cleanQuestionRequest(r){
  if(!r||!((typeof r.requestId==='string'&&text(r.requestId,512))||(Number.isSafeInteger(r.requestId)&&r.requestId>=0))||!text(r.turnId,160)||!['rpc','async',undefined].includes(r.kind)||!Array.isArray(r.questions)||r.questions.length<1||r.questions.length>20)return null;
  const questions=[];
  for(const q of r.questions){
    if(!q||q.isSecret===true||q.isMultiSelect===true||!text(q.id,512)||!text(q.question,4000)||typeof q.allowFreeform!=='boolean'||!Array.isArray(q.options)||q.options.length>10)return null;
    const options=[];for(const o of q.options){if(!o||!text(o.label,500)||typeof o.description!=='string'||o.description.length>2000)return null;options.push({label:o.label,description:o.description});}
    if(new Set(options.map(o=>o.label)).size!==options.length||(!options.length&&!q.allowFreeform))return null;
    questions.push({id:q.id,question:q.question,options,allowFreeform:q.allowFreeform});
  }
  if(new Set(questions.map(q=>q.id)).size!==questions.length)return null;
  const result={requestId:r.requestId,turnId:r.turnId,...(r.kind?{kind:r.kind}:{}),questions};
  return JSON.stringify(result).length<=80000?result:null;
}
export function validAnswers(request,answers){return Array.isArray(answers)&&answers.length===request.questions.length&&answers.every((a,i)=>text(a,20000)&&(request.questions[i].allowFreeform||request.questions[i].options.some(o=>o.label===a)))&&JSON.stringify(answers).length<=80000;}
export function questionCard(request,index,owner,status=''){
  const q=request.questions[index],lines=[`질문 (${index+1}/${request.questions.length})`,q.question];
  q.options.forEach((o,i)=>lines.push(`${i+1}. ${o.label}${o.description?' — '+o.description:''}`));
  if(!status){if(q.options.length)lines.push('번호 이모지를 눌러 선택해 주세요.');if(q.allowFreeform)lines.push('직접 입력: 이 스레드에서 @Notex를 멘션해 답을 적어 주세요.');}else lines.push(status);
  const body=lines.join('\n'),chars=Array.from(body),elements=[];
  for(let i=0;i<chars.length;i+=2500)elements.push({type:'rich_text_section',elements:[...(i===0&&!status?[{type:'user',user_id:owner},{type:'text',text:'\n'}]:[]),{type:'text',text:chars.slice(i,i+2500).join('')}]});
  return {text:(!status?`<@${owner}>\n`:'')+body.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),blocks:[{type:'rich_text',elements}]};
}
