import {cleanQuestionRequest,requestKey} from './question-protocol.mjs';

// App Server snapshots can renumber synthetic item-N agent messages while a
// turn is still the same. Native call/RPC IDs remain exact identities.
export function syntheticAsync(request){
 if(request?.kind!=='async')return false;
 try{
  const source=JSON.parse(request.requestId);
  return Array.isArray(source)&&source.length===3&&source[0]==='async'&&source[1]===request.turnId&&/^item-\d+$/.test(source[2])&&request.questions.every(q=>{
   const id=JSON.parse(q.id);return Array.isArray(id)&&id.length===3&&id[0]==='request_user_input_async'&&id[1]===source[2]&&Number.isSafeInteger(id[2])&&id[2]>=0;
  });
 }catch{return false;}
}
export function questionIdentity(value){
 const request=cleanQuestionRequest(value);if(!request)return null;
 if(!syntheticAsync(request))return requestKey(request);
 return JSON.stringify(['async-snapshot-v1',request.turnId,request.questions.map(q=>({index:JSON.parse(q.id)[2],question:q.question,options:q.options,allowFreeform:q.allowFreeform}))]);
}
export const sameQuestion=(a,b)=>{const key=questionIdentity(a);return key!==null&&key===questionIdentity(b);};
