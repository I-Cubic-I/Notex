import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCompletion } from '../relay/report.mjs';

const sections = messages => messages.flatMap(message => message.blocks.flatMap(block => block.elements));
const elements = messages => sections(messages).flatMap(item => item.elements);
const quotes = messages => sections(messages).filter(item => item.type === 'rich_text_quote');
const preformatted = messages => sections(messages).filter(item => item.type === 'rich_text_preformatted');
const value = item => item.elements.map(element => element.text || '').join('');

test('only the latest request is quoted verbatim without activating mentions or Markdown', () => {
  const prompts = ['OLD_REQUEST_NOT_FOR_THIS_REPORT', '  **최신 요청** `원문` <!channel> <@UOTHER> 😀\r\n```js\nconst a = "<&>";\n```\n  '];
  const messages = renderCompletion({ text: '**완료**', inputMessages: prompts }, 'UOWNER');
  assert.deepEqual(quotes(messages), [
    { type: 'rich_text_quote', elements: [{ type: 'text', text: prompts.at(-1) }] },
  ]);
  assert.equal(preformatted(messages).length, 0);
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

test('consecutive quote lines form one native quote with inline formatting and literal mentions', () => {
  const text = '앞 문장\r\n> **강조**와 `코드`\r\n>\r\n  >[문서](https://example.com/) <@UOTHER>\r\n뒷 문장';
  const messages = renderCompletion({ text }, 'UOWNER', { includeRequest: false });
  const body = sections(messages).slice(2);
  assert.deepEqual(body.map(s => s.type), ['rich_text_section', 'rich_text_quote', 'rich_text_section']);
  assert.equal(value(body[1]), '강조와 코드\r\n\r\n문서 <@UOTHER>');
  assert.equal(value(body[2]), '뒷 문장');
  assert.ok(body[1].elements.some(e => e.style?.bold && e.text === '강조'));
  assert.ok(body[1].elements.some(e => e.style?.code && e.text === '코드'));
  assert.ok(body[1].elements.some(e => e.type === 'link' && e.url === 'https://example.com/'));
  assert.equal(elements(messages).filter(e => e.type === 'user').length, 1);
  assert.ok(messages[0].text.includes('&lt;@UOTHER&gt;'));
  assert.ok(!messages[0].text.includes('&gt; 강조'));
});

test('quote markers in requests and code stay literal and comparisons stay in prose', () => {
  const text = 'a > b, `> inline`\n```sh\n> example\n```\n~~~\n> example 2\n~~~\n    > indented\n> one\nnormal\n> two';
  const messages = renderCompletion({ inputMessages: ['> request'], text }, 'UOWNER');
  assert.deepEqual(preformatted(messages).map(value), ['> example\n', '> example 2\n']);
  assert.deepEqual(quotes(messages).map(value), ['> request', 'one', 'two']);
  assert.ok(elements(messages).some(e => e.style?.code && e.text === '> inline'));
  assert.ok(elements(messages).some(e => e.text?.includes('a > b')));
  assert.ok(elements(messages).some(e => e.text?.includes('    > indented')));
});

test('long quotes keep their type and their contents across Slack message boundaries', () => {
  const content = '인용문😀<&> '.repeat(1200);
  const messages = renderCompletion({ text: '> ' + content }, 'UOWNER', { includeRequest: false });
  assert.ok(messages.length > 2);
  const chunks = sections(messages).slice(2);
  assert.ok(chunks.every(s => s.type === 'rich_text_quote'));
  assert.equal(chunks.map(value).join(''), content);
  assert.ok(messages.every(m => m.text.length <= 2800 && m.text.isWellFormed()));
});

test('adjacent Markdown bullets share one native Slack list and keep inline styles', () => {
  const text = '목록\n- **강조**와 `코드`\n* [설명](https://example.com/) <@UOTHER>\n+ 셋\n• 넷\n끝';
  const messages = renderCompletion({ text }, 'UOWNER', { includeRequest: false });
  const body = sections(messages).slice(2);
  assert.deepEqual(body.map(s => s.type), ['rich_text_section', 'rich_text_list', 'rich_text_section']);
  const list = body[1];
  assert.equal(list.style, 'bullet');
  assert.equal(list.indent, 0);
  assert.ok(list.elements.every(s => s.type === 'rich_text_section'));
  assert.deepEqual(list.elements.map(value), ['강조와 코드', '설명 <@UOTHER>', '셋', '넷']);
  assert.ok(list.elements[0].elements.some(e => e.style?.bold && e.text === '강조'));
  assert.ok(list.elements[0].elements.some(e => e.style?.code && e.text === '코드'));
  assert.equal(list.elements[1].elements[0].type, 'link');
  assert.ok(list.elements.flatMap(s => s.elements).every(e => e.type !== 'user'));
  assert.ok(messages[0].text.includes('• 강조와 코드\n• 설명 (https://example.com/) &lt;@UOTHER&gt;\n• 셋\n• 넷'));
  assert.equal(value(body[2]), '끝');
});

test('wrapped lines stay in the same item and nested bullets return to the parent level', () => {
  const text = '- 상위\r\n  설명\r\n  - 하위 A\r\n    - 상세\r\n  - 하위 B\r\n- 상위 2\r\n> 인용문';
  const messages = renderCompletion({ text }, 'UOWNER', { includeRequest: false });
  const body = sections(messages).slice(2);
  assert.equal(body.at(-1).type, 'rich_text_quote');
  assert.deepEqual(body.slice(0, -1).map(s => [s.type, s.indent, s.elements.map(value)]), [
    ['rich_text_list', 0, ['상위\r\n설명']], ['rich_text_list', 1, ['하위 A']],
    ['rich_text_list', 2, ['상세']], ['rich_text_list', 1, ['하위 B']], ['rich_text_list', 0, ['상위 2']],
  ]);
});

test('preserve raw requests, fences, headings, separators and punctuation outside bullet lists', () => {
  const text = '# 제목\n```md\n- literal\n```\n~~~\n* code\n~~~\n> - quote\n-42\n--flag\n**bold**\n- - -\n* * *\n    - indented code\n`- inline`';
  const messages = renderCompletion({ inputMessages: ['- user'], text }, 'UOWNER');
  assert.ok(!sections(messages).some(s => s.type === 'rich_text_list'));
  assert.deepEqual(preformatted(messages).map(value), ['- literal\n', '* code\n']);
  assert.deepEqual(quotes(messages).map(value), ['- user', '- quote']);
});

test('split lists keep whole items together and do not invent bullets on continuation messages', () => {
  const items = Array.from({ length: 54 }, (_, i) => i + ' <&> ' + '한글😀'.repeat(23));
  const long = '연속😀<&>'.repeat(1200);
  const text = [...items, long, '마지막'].map(item => '- ' + item).join('\n');
  const messages = renderCompletion({ text }, 'UOWNER', { includeRequest: false });
  const body = sections(messages).slice(2);
  const bullets = body.filter(s => s.type === 'rich_text_list').flatMap(s => s.elements);
  assert.equal(bullets.length, items.length + 2);
  assert.deepEqual(bullets.slice(0, items.length).map(value), items);
  assert.equal(value(bullets.at(-1)), '마지막');
  assert.equal(body.flatMap(s => s.type === 'rich_text_list' ? s.elements : [s]).map(value).join(''), items.join('') + long + '마지막');
  assert.ok(messages.every(m => m.text.length <= 2800 && m.text.isWellFormed()));
  assert.equal(messages.map(m => m.text).join('').match(/• /g).length, items.length + 2);
  assert.equal(elements(messages).filter(e => e.type === 'user').length, 1);
});

test('deep lists with long linked labels stay within the fallback limit', () => {
  const parents = Array.from({ length: 40 }, (_, i) => '  '.repeat(i) + '- item\n').join('');
  const label = 'x' + '\u0301'.repeat(1699);
  const text = parents + '  '.repeat(40) + '- [' + label + '](https://example.com/' + 'a'.repeat(1000) + ')';
  const messages = renderCompletion({ text }, 'UOWNER', { includeRequest: false });
  assert.ok(messages.every(m => m.text.length <= 2800));
  assert.equal(sections(messages).at(-1).elements.at(-1).elements[0].text, label);
});

test('ordered lists preserve the starting number, nested lists and inline styles', () => {
  const text = '3. **설치**\r\n   - 준비\r\n   - 확인\r\n4. `실행`\r\n5. 종료\r\n> 인용';
  const messages = renderCompletion({ text }, 'UOWNER', { includeRequest:false });
  const body = sections(messages).slice(2);
  assert.deepEqual(body.slice(0,3).map(b=>[b.type,b.style,b.indent,b.offset,b.elements.map(value)]), [
    ['rich_text_list','ordered',0,2,['설치']],
    ['rich_text_list','bullet',1,undefined,['준비','확인']],
    ['rich_text_list','ordered',0,3,['실행','종료']],
  ]);
  assert.ok(body[0].elements[0].elements[0].style.bold);
  assert.ok(body[2].elements[0].elements[0].style.code);
  assert.equal(body[3].type,'rich_text_quote');
  assert.ok(messages[0].text.includes('3. 설치\n  • 준비\n  • 확인\n4. 실행\n5. 종료'));
});

test('numbering survives message splits, repeated 1 markers and overlong items', () => {
  const items = Array.from({length:47},(_,i)=>i===15?'한글😀'.repeat(2000):'값 '+i);
  const messages = renderCompletion({text:items.map(s=>'1) '+s).join('\n')},'UOWNER',{includeRequest:false});
  assert.ok(messages.length>3);
  const body=sections(messages).slice(2);
  let count=0;
  for(const b of body.filter(e=>e.type==='rich_text_list')){
    assert.equal(b.style,'ordered');
    assert.equal(b.offset,count);
    count+=b.elements.length;
  }
  assert.equal(count,items.length);
  assert.equal(body.flatMap(s=>s.type==='rich_text_list'?s.elements:[s]).map(value).join(''),items.join(''));
  assert.ok(messages.every(m=>m.text.length<=2800));
  assert.ok(messages.at(-1).text.endsWith('47. 값 46'));
});

const tables = messages => messages.flatMap(m => m.blocks.filter(b=>b.type==='table'));
const cellText = cell => cell.text ?? cell.elements.map(value).join('');

test('Markdown tables stay between surrounding text with aligned, wrapped and styled cells',()=>{
  const text='앞\n| 항목 | 값 | 결과 |\n| :--- | :---: | ---: |\n| **가** | `a|b` | 12 |\n| [문서](https://example.com/) | a\\|b | <@UOTHER> |\n뒤';
  const messages=renderCompletion({text},'UOWNER',{includeRequest:false});
  assert.equal(messages.length,1);
  assert.deepEqual(messages[0].blocks.map(b=>b.type),['rich_text','table','rich_text']);
  const [table]=tables(messages);
  assert.deepEqual(table.column_settings.map(s=>s.align),['left','center','right']);
  assert.ok(table.column_settings.every(s=>s.is_wrapped));
  assert.deepEqual(table.rows.map(r=>r.map(cellText)),[['항목','값','결과'],['가','a|b','12'],['문서','a|b','<@UOTHER>']]);
  assert.ok(table.rows[0][0].elements[0].elements[0].style.bold);
  assert.ok(table.rows[1][1].elements[0].elements[0].style.code);
  assert.equal(table.rows[2][0].elements[0].elements[0].type,'link');
  assert.equal(messages[0].text.match(/<@/g).length,1);
  assert.ok(messages[0].text.includes('&lt;@UOTHER&gt;'));
  assert.ok(!messages[0].text.includes('---'));
  assert.equal(value(messages[0].blocks[2].elements[0]),'뒤');
});

test('a header and matching divider suffice even at EOF, with alignment and escaped pipes',()=>{
  const text='항목 \\| 값 | `a|b`\r\n:--- | ---:';
  const messages=renderCompletion({text},'UOWNER',{includeRequest:false});
  const [table]=tables(messages);
  assert.equal(tables(messages).length,1);
  assert.deepEqual(table.rows.map(row=>row.map(cellText)),[['항목 | 값','a|b']]);
  assert.deepEqual(table.column_settings.map(c=>c.align),['left','right']);
  assert.ok(table.rows[0][1].elements[0].elements[0].style.code);
});

test('ordinary pipes, incomplete separators, code samples and quoted requests stay literal',()=>{
  const header='| A | B |',sample=header+'\n|---|---|';
  for(const text of ['cat foo | grep bar',header,header+'\n---',header+'\n|---|---|---|',
    header+'\n|---|x|','| | |\n|---|---|','```md\n'+sample+'\n```','> '+header+'\n> |---|---|']){
    const messages=renderCompletion({inputMessages:[sample],text},'UOWNER');
    assert.equal(tables(messages).length,0,text);
    assert.equal(value(quotes(messages)[0]),sample);
  }
});

test('long and multiple tables repeat headings, maintain row order and mention the owner once',()=>{
  const rows=Array.from({length:210},(_,i)=>[String(i),'행'+i]);
  const text='번호 | 내용\r\n--- | ---\r\n'+rows.map(r=>r.join(' | ')).join('\r\n')+'\r\n\r\n|A|B|\n|-|-|\n|1||';
  const messages=renderCompletion({text},'UOWNER',{includeRequest:false});
  assert.ok(messages.length>=4);
  assert.ok(messages.every(m=>m.text.length<=2800&&m.blocks.filter(b=>b.type==='table').length<=1));
  const all=tables(messages);
  assert.ok(messages.every(m=>m.blocks.at(-1).type==='table'));
  for(const t of all.slice(0,-1)){
    assert.ok(t.rows.length<=100);
    assert.deepEqual(t.rows[0].map(cellText),['번호','내용']);
  }
  assert.deepEqual(all.slice(0,-1).flatMap(t=>t.rows.slice(1).map(r=>r.map(cellText))),rows);
  assert.equal(cellText(all.at(-1).rows[1][1]).trim(),'');
  assert.equal(JSON.stringify(messages.map(m=>m.blocks)).match(/"type":"user"/g).length,1);
});

test('wide and oversized rows remain readable without truncation or invalid tables',()=>{
  const wide = Array.from({length:21},(_,i)=>'필드'+i);
  const huge='문자열<&>😀'.repeat(800);
  for(const text of [wide.join('|')+'\n'+wide.map(()=>'-').join('|')+'\n'+wide.join('|'), '|A|B|\n|-|-|\n|'+huge+'|끝|']){
    const messages=renderCompletion({text},'UOWNER',{includeRequest:false});
    assert.equal(tables(messages).length,0);
    assert.ok(messages.every(m=>m.text.length<=2800));
    const body=sections(messages).map(value).join('');
    assert.ok(body.includes(text.includes('끝')?huge:'필드20'));
  }
});

test('literal requests, fenced samples, version strings and malformed rows stay literal',()=>{
  const sample='1. 그대로\n| a | b |\n|---|---|\n| c | d |\n';
  const text='```markdown\n'+sample+'```\n1.2.3\nA | B\n--|--|--\ncat foo | grep bar\n> 1. 인용\n';
  const messages=renderCompletion({inputMessages:[sample],text},'UOWNER');
  assert.deepEqual(quotes(messages).map(value),[sample,'1. 인용']);
  assert.deepEqual(preformatted(messages).map(value),[sample]);
  assert.equal(tables(messages).length,0);
  assert.ok(!sections(messages).some(s=>s.type==='rich_text_list'));
  assert.ok(messages[0].text.includes('cat foo | grep bar'));
});

test('long requests, bold text, code and emoji survive message boundaries without another mention', () => {
  const prompt = '원문😀<&>`**\r\n'.repeat(900);
  const bold = '굵음😀'.repeat(1800);
  const code = '코드😀**&<>`'.repeat(1300);
  const messages = renderCompletion({ inputMessages: [prompt], text: `**${bold}**\n\`\`\`\n${code}\n\`\`\`` }, 'UOWNER');
  assert.ok(messages.length > 10);
  const allPre = preformatted(messages).map(value).join('');
  assert.equal(quotes(messages).map(value).join(''), prompt);
  assert.equal(allPre, code + '\n');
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
    assert.equal(quotes(messages).length, 0);
    assert.ok(!JSON.stringify(messages).includes('OLD_REQUEST_NO_FALLBACK'));
    assert.ok(!JSON.stringify(messages).includes('malformed latest request'));
  }
});

test('an explicitly empty request is distinguished from missing data without empty Slack elements', () => {
  const messages = renderCompletion({ inputMessages: ['OLD_REQUEST_BEFORE_EMPTY', ''], text: '완료' }, 'UOWNER');
  assert.match(messages[0].text, /\(빈 메시지\)/);
  assert.doesNotMatch(messages[0].text, /원문이 없습니다/);
  assert.equal(preformatted(messages).length, 0);
  assert.equal(quotes(messages).length, 0);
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
  assert.equal(quotes(messages).map(value).join(''), latest);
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
  assert.equal(quotes(messages).map(value).join(''), prompt);
  for (const item of quotes(messages)) {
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
  assert.equal(quotes(messages).map(value).join(''),'  실제 요청\n');
  assert.doesNotMatch(JSON.stringify(messages),/hidden.txt|Context from my IDE/);
  const auxiliary=renderCompletion({inputMessages:['old task','<send_user_message_question_reply>answer</send_user_message_question_reply>'],text:'완료'},'UOWNER');
  assert.match(auxiliary[0].text,/원문이 없습니다/);assert.doesNotMatch(JSON.stringify(auxiliary),/old task|question_reply/);
});
