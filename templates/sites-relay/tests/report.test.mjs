import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCompletion } from '../relay/report.mjs';

const sections = messages => messages.flatMap(message => message.blocks.flatMap(block => block.elements));
const elements = messages => sections(messages).flatMap(item => item.elements);
const preformatted = messages => sections(messages).filter(item => item.type === 'rich_text_preformatted');
const value = item => item.elements.map(element => element.text || '').join('');

test('only the latest request is rendered as exact literal preformatted text', () => {
  const prompts = ['OLD_REQUEST_NOT_FOR_THIS_REPORT', '  **최신 요청** `원문` <!channel> <@UOTHER> 😀\r\n```js\nconst a = "<&>";\n```\n  '];
  const messages = renderCompletion({ text: '**완료**', inputMessages: prompts }, 'UOWNER');
  assert.deepEqual(preformatted(messages).map(value), [prompts.at(-1)]);
  assert.ok(!JSON.stringify(messages).includes(prompts[0]));
  const users = elements(messages).filter(element => element.type === 'user');
  assert.deepEqual(users, [{ type: 'user', user_id: 'UOWNER' }]);
  assert.match(messages[0].text, /^<@UOWNER> 작업 응답 완료/);
  assert.ok(messages[0].text.includes('&lt;!channel&gt; &lt;@UOTHER&gt;'));
  assert.equal(elements(messages).filter(element => element.type === 'broadcast').length, 0);
});

test('headings and both bold forms use native styles, inline and fenced code stay literal', () => {
  const code = 'const text = "**literal** __literal__ <@UOTHER>";\r\n  `ticks` & <>\r\n';
  const messages = renderCompletion({ inputMessages: ['작업'],
    text: `## 제목\n**굵은 글씨**와 __강조__\n\`**코드** <@UOTHER>\`\n\`\`\`js\r\n${code}\`\`\`\n` }, 'UOWNER');
  for (const wanted of ['제목\n', '굵은 글씨', '강조']) {
    assert.ok(elements(messages).some(element => element.text === wanted && element.style?.bold === true));
  }
  assert.ok(elements(messages).some(element => element.text === '**코드** <@UOTHER>' && element.style?.code === true));
  assert.equal(value(preformatted(messages).at(-1)), code);
  assert.equal(elements(messages).filter(element => element.type === 'user').length, 1);
});

test('long requests, bold text, code and emoji survive message boundaries without another mention', () => {
  const prompt = '원문😀<&>`**\r\n'.repeat(900);
  const bold = '굵음😀'.repeat(1800);
  const code = '코드😀**&<>`'.repeat(1300);
  const messages = renderCompletion({ inputMessages: [prompt], text: `**${bold}**\n\`\`\`\n${code}\n\`\`\`` }, 'UOWNER');
  assert.ok(messages.length > 10);
  const allPre = preformatted(messages).map(value).join('');
  assert.equal(allPre, prompt + code + '\n');
  // Chunks may start midway through the repeated phrase; reconstruct all styled report text.
  const reportBold = elements(messages).filter(element => element.style?.bold && !['작업 응답 완료', '사용자 요청', 'Codex 보고서'].includes(element.text));
  assert.ok(reportBold.length > 1);
  assert.equal(reportBold.map(element => element.text).join(''), bold);
  assert.equal(elements(messages).filter(element => element.type === 'user').length, 1);
  for (const message of messages) {
    assert.ok(message.text.length <= 2800);
    assert.equal(message.text.isWellFormed(), true);
    assert.ok(message.blocks[0].elements.length <= 20);
    assert.ok(message.blocks[0].elements.reduce((n, item) => n + item.elements.length, 0) <= 80);
    for (const item of message.blocks[0].elements) {
      assert.ok(item.elements.length <= 40);
      for (const element of item.elements) if (element.text) assert.equal(element.text.isWellFormed(), true);
    }
  }
});

test('missing request data is explicit, with no invented prompt', () => {
  for (const inputMessages of [undefined, [], [null, 12], ['OLD_REQUEST_NO_FALLBACK', null],
    ['OLD_REQUEST_NO_FALLBACK', false], ['OLD_REQUEST_NO_FALLBACK', { text:'malformed latest request' }]]) {
    const messages = renderCompletion({ text: '완료', inputMessages }, 'UOWNER');
    assert.match(messages[0].text, /사용자 요청 원문이 없습니다/);
    assert.equal(preformatted(messages).length, 0);
    assert.ok(!JSON.stringify(messages).includes('OLD_REQUEST_NO_FALLBACK'));
    assert.ok(!JSON.stringify(messages).includes('malformed latest request'));
  }
});

test('an explicitly empty request is distinguished from missing data without empty Slack elements', () => {
  const messages = renderCompletion({ inputMessages: ['OLD_REQUEST_BEFORE_EMPTY', ''], text: '완료' }, 'UOWNER');
  assert.match(messages[0].text, /\(빈 메시지\)/);
  assert.doesNotMatch(messages[0].text, /원문이 없습니다/);
  assert.equal(preformatted(messages).length, 0);
  assert.ok(!JSON.stringify(messages).includes('OLD_REQUEST_BEFORE_EMPTY'));
  for (const element of elements(messages)) {
    if (element.type === 'text') assert.ok(element.text.length > 0);
  }
});

test('large prior history is absent from both Slack fallback text and rich blocks', () => {
  const history = 'HISTORY_ONLY_DO_NOT_RESEND 😀 <!channel> '.repeat(10000);
  const latest = ' \t마지막 요청만\r\n```js\r\nconst latest = "<&>";\r\n```\r\n  ';
  const messages = renderCompletion({ inputMessages: [history, 'ANOTHER_OLD_REQUEST', latest], text: '완료' }, 'UOWNER');
  assert.equal(messages.length, 1);
  assert.equal(preformatted(messages).map(value).join(''), latest);
  for (const message of messages) {
    assert.ok(!message.text.includes('HISTORY_ONLY_DO_NOT_RESEND'));
    assert.ok(!message.text.includes('ANOTHER_OLD_REQUEST'));
    assert.ok(!JSON.stringify(message.blocks).includes('HISTORY_ONLY_DO_NOT_RESEND'));
    assert.ok(!JSON.stringify(message.blocks).includes('ANOTHER_OLD_REQUEST'));
  }
  assert.equal(elements(messages).filter(element => element.type === 'user').length, 1);
});

test('safe web links become link elements and unsupported links remain literal', () => {
  const messages = renderCompletion({ inputMessages: ['테스트'],
    text: '**[문서](https://example.com/docs?a=1&b=2)** [로컬](file:///D:/a.md) <@UOTHER> <!here>' }, 'UOWNER');
  assert.deepEqual(elements(messages).filter(element => element.type === 'link'), [
    { type: 'link', text: '문서', url: 'https://example.com/docs?a=1&b=2', style: { bold: true } },
  ]);
  assert.ok(messages[0].text.includes('[로컬](file:///D:/a.md) &lt;@UOTHER&gt; &lt;!here&gt;'));
  assert.equal(elements(messages).filter(element => element.type === 'user').length, 1);
});

test('many short formatting changes stay within bounded Slack element counts', () => {
  const messages = renderCompletion({ inputMessages: ['테스트'], text: '**b** `c` plain\n'.repeat(200) }, 'UOWNER');
  assert.ok(messages.length > 1);
  const all = elements(messages);
  const report = all.slice(all.findIndex(element => element.text === 'Codex 보고서') + 1);
  assert.equal(report.map(element => element.text).join(''), 'b c plain\n'.repeat(200));
  for (const item of sections(messages)) assert.ok(item.elements.length <= 40);
});

test('compound emoji stay together across chunk boundaries', () => {
  const emoji = '👨‍👩‍👧‍👦';
  const prompt = emoji.repeat(1000);
  const messages = renderCompletion({ inputMessages: [prompt], text: '완료' }, 'UOWNER');
  assert.equal(preformatted(messages).map(value).join(''), prompt);
  for (const item of preformatted(messages)) {
    assert.equal(value(item).replaceAll(emoji, ''), '');
  }
});

test('inline code markers inside bold do not terminate bold, and tilde fences preserve backticks', () => {
  const messages = renderCompletion({ inputMessages: ['테스트'], text: '**before `**` after**\n~~~txt\n```literal\n~~~' }, 'UOWNER');
  assert.ok(elements(messages).some(element => element.text === '**' && element.style?.code && element.style?.bold));
  assert.equal(value(preformatted(messages).at(-1)), '```literal\n');
});

test('Slack replies omit the request section and placeholders while preserving the answer formatting', () => {
  const code = 'const answer = "<@UOTHER> **literal**";\n';
  for (const inputMessages of [undefined, [], [''], ['PRIVATE_SLACK_REQUEST'], ['OLD', null]]) {
    const messages = renderCompletion({ inputMessages, text: `**완료**\n\`\`\`js\n${code}\`\`\`` },
      'UOWNER', { includeRequest: false });
    assert.doesNotMatch(JSON.stringify(messages), /사용자 요청|원문이 없습니다|빈 메시지|PRIVATE_SLACK_REQUEST|OLD/);
    assert.deepEqual(preformatted(messages).map(value), [code]);
    assert.deepEqual(elements(messages).filter(element => element.type === 'user'), [{ type: 'user', user_id: 'UOWNER' }]);
    assert.ok(elements(messages).some(element => element.text === '완료' && element.style?.bold));
    assert.match(messages[0].text, /^<@UOWNER> 작업 응답 완료\nCodex 보고서/);
  }
});

test('long Slack answers retain every code character with one mention and no request chunks', () => {
  const code = '코드🙂<&>\n'.repeat(1400);
  const messages = renderCompletion({ inputMessages: ['PRIVATE_SLACK_REQUEST'.repeat(2000)],
    text: `\`\`\`txt\n${code}\`\`\`` }, 'UOWNER', { includeRequest: false });
  assert.ok(messages.length > 2);
  assert.equal(preformatted(messages).map(value).join(''), code);
  assert.equal(elements(messages).filter(element => element.type === 'user').length, 1);
  assert.doesNotMatch(JSON.stringify(messages), /사용자 요청|PRIVATE_SLACK_REQUEST/);
  assert.ok(messages.every(message => message.text.length <= 2800 && message.text.isWellFormed()));
});

test('nearby line boundaries are preferred without losing CRLF or paragraph spacing',()=>{
  const line='  '+('line content '.repeat(14))+'\r\n',code=line.repeat(80);
  const messages=renderCompletion({text:'```text\r\n'+code+'```'},'UOWNER',{includeRequest:false});
  const chunks=preformatted(messages).map(value);
  assert.ok(chunks.length>2);assert.equal(chunks.join(''),code);
  assert.ok(chunks.slice(0,-1).every(chunk=>chunk.endsWith('\r\n')));
  const prose='문단의 첫 줄\n둘째 줄\n\n'.repeat(600);
  const rendered=renderCompletion({text:prose},'UOWNER',{includeRequest:false});
  const nodes=elements(rendered),start=nodes.findIndex(e=>e.text==='Codex 보고서')+1;
  assert.equal(nodes.slice(start).map(e=>e.text).join(''),prose);
});

test('IDE metadata and auxiliary question envelopes never become the request section',()=>{
  const input='# Context from my IDE setup:\n\n## Active file: hidden.txt\n\n## My request:\n  실제 요청\n';
  const messages=renderCompletion({inputMessages:[input],text:'완료'},'UOWNER');
  assert.equal(preformatted(messages).map(value).join(''),'  실제 요청\n');
  assert.doesNotMatch(JSON.stringify(messages),/hidden.txt|Context from my IDE/);
  const auxiliary=renderCompletion({inputMessages:['old task','<send_user_message_question_reply>answer</send_user_message_question_reply>'],text:'완료'},'UOWNER');
  assert.match(auxiliary[0].text,/원문이 없습니다/);assert.doesNotMatch(JSON.stringify(auxiliary),/old task|question_reply/);
});
