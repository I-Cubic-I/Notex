import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderDiagram } from '../relay/diagram-renderer.mjs';
import { diagramSource } from '../relay/diagram-source.mjs';

const wasm = readFileSync(new URL(import.meta.resolve('@resvg/resvg-wasm/index_bg.wasm')));
const font = () => Uint8Array.from(readFileSync(new URL(import.meta.resolve(
  '@fontsource/nanum-gothic/files/nanum-gothic-korean-400-normal.woff'
)))).buffer;
const render = code => renderDiagram(code, wasm, font);

test('compact Mermaid and spaced labels normalize without rewriting quoted labels', () => {
  const text = diagramSource('flowchart LR;A["a;b"]--> |성공| B;B-->C');
  assert.match(text,/^flowchart LR\nA\["a;b"\] -->\|성공\| B\nB --> C$/);
});

test('local renderer rasterizes Korean, multiline labels, decisions and other supported diagrams',async()=>{
  for(const code of [
    'flowchart LR\nA[Slack]-->B[수신기]\nB --> |확인| C{완료?}\nC --> D[메시지<br/>전달]',
    'graph TD;A-->B;B-->C;',
    'sequenceDiagram\nparticipant A as 사용자\nA->>Notex: 요청',
    'stateDiagram-v2\n[*] --> Active\nActive --> [*]',
    'classDiagram\nclass A {\n +name String\n}\nA --> B',
    'erDiagram\n A ||--o{ B : contains',
    'xychart-beta\n x-axis [Jan, Feb, Mar]\n bar [1,2,3]',
  ]){
    const png=Buffer.from(await render(code));
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.ok(png.length>1000);
    assert.ok(png.readUInt32BE(16)<=2560 && png.readUInt32BE(20)<=1920);
  }
  assert.notDeepEqual(await render('flowchart TD\nA[한글]'),await render('flowchart TD\nA[선택]'));
});

test('unsupported, incomplete and resource-heavy inputs fail closed before upload',async()=>{
  for(const s of ['flowchart LR\nA -->','flowchart LR\nA[broken --> B','gantt\ntitle test',
    'graph TD\nA[<img src="x">]', 'graph LR\nA --> B\nclick B "https://example.com"',
    'graph LR\n'+Array.from({length:63},(_,i)=>'N'+i).join('\n'),
    'graph LR\n'+Array.from({length:40},(_,i)=>'N'+i+'[한글이 들어간 긴 상자]').join(' --> ')]){
    await assert.rejects(render(s));
  }
});
