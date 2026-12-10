import test from 'node:test';
import assert from 'node:assert/strict';
import {requestsConfirmation} from '../relay/confirmation.mjs';

test('a final Korean action confirmation enables the OK shortcut',()=>{
 for(const text of ['진행할까요?','이대로 적용할까요?','설명을 마쳤습니다.\n\n**수정해 드릴까요?**','추가해볼까요?','이 변경을 `main`에 적용할까요?','지금 구현해도 될까요?','이어서 옮길까요?','이렇게 할까요?','__반영할까요？__\r\n','```js\nconst x = 1;\n```\n\n진행할까요?'])assert.equal(requestsConfirmation(text),true,text);
});
test('ordinary reports, quoted questions, code and choices never offer generic confirmation',()=>{
 for(const text of [undefined,'','작업을 완료했습니다.','원하시면 진행하겠습니다.','진행할까요?\n\n테스트는 통과했습니다.','`진행할까요?`','> 진행할까요?','“진행할까요?”','예시: 진행할까요?','예를 들어 적용할까요?','예: 적용할까요?','- 진행할까요?','1. 적용할까요?','# 적용할까요?','    진행할까요?','| 적용할까요?','```\n진행할까요?\n```','~~~md\n진행할까요?\n~~~','```\n진행할까요?','이대로 진행할까요?\n```\ncode\n```','어떤 방법으로 적용할까요?','A를 적용할까요, 아니면 B로 진행할까요?','A를 적용할까요? B를 추가할까요?','[적용할까요?](https://example.com)','"진행할까요?"라는 문구를 확인했습니다.','정상적으로 적용됐나요?'])assert.equal(requestsConfirmation(text),false,String(text));
});
