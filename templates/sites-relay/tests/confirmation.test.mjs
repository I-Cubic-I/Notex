import test from 'node:test';
import assert from 'node:assert/strict';
import {parseConfirmation,CONFIRMATION_TAG as tag} from '../relay/confirmation.mjs';

test('explicit final metadata enables confirmation without language or question-pattern restrictions',()=>{
 for(const text of ['진행할까요?','이 기능을 원하시나요?','May I apply the described change?','"main"에 이 변경을 적용할까요?','설명한 작업을 진행하려면 확인해 주세요.','긴 설명 '.repeat(300)+'진행해도 될까요?']){
  assert.deepEqual(parseConfirmation(text+'\n\n'+tag+'\n'),{text,confirmationRequested:true});
 }
});
test('untagged answers and tag examples remain unchanged and do not create confirmation',()=>{
 for(const text of [undefined,'','작업을 완료했습니다.','진행할까요?','적용해 드릴까요?','원하시나요?',`질문? ${tag}`,`질문?\n${tag}\n다른 내용`,`\`${tag}\``,`> ${tag}`,`  ${tag}`,`- ${tag}`,`~~~\n${tag}\n~~~`,`~~~\n${tag}`,`\`\`\`text\n${tag}`,`\`\`\`\`\n\`\`\`\n${tag}`,`<!-- notex:confirm=true -->`])assert.deepEqual(parseConfirmation(text),{text,confirmationRequested:false},String(text));
});
test('only the final marker is removed, preserving code, literal examples and original line endings',()=>{
 const body=`Example:\r\n\`\`\`html\r\n${tag}\r\n\`\`\`\r\n\r\nApply this change?`;
 assert.deepEqual(parseConfirmation(body+'\r\n'+tag),{text:body,confirmationRequested:true});
 assert.deepEqual(parseConfirmation('질문?\r'+tag+'\r'),{text:'질문?',confirmationRequested:true});
 assert.deepEqual(parseConfirmation(tag),{text:'',confirmationRequested:false});
});
