import { parseMermaid, renderMermaidSVG } from 'beautiful-mermaid';
import { parse } from '@shuding/opentype.js';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { diagramSource } from './diagram-source.mjs';

// resvg has no browser CSS cascade or system fonts. Bake the palette and
// bundled Nanum Gothic glyphs into the SVG before rasterizing it locally.
const colors = {
  bg: '#ffffff', fg: '#142d49', _text: '#142d49', '_text-sec': '#21496d',
  '_text-muted': '#305577', '_text-faint': '#5a748b', _line: '#3a6e9d',
  _arrow: '#235c94', '_node-fill': '#edf6ff', '_node-stroke': '#407daf',
  '_group-fill': '#fbfdff', '_group-hdr': '#d9edff', '_inner-stroke': '#9ab8cd',
  '_key-badge': '#d9edff',
};
const check = ok => { if (!ok) throw new Error('unsupported_diagram'); };
const attr = (attrs, name) => new RegExp('(?:^|\\s)' + name + '="([^"]*)"').exec(attrs)?.[1];
const unescapeXml = text => text.replace(/&(lt|gt|quot|apos|amp|#39);/g, (_, k) =>
  ({ lt:'<', gt:'>', quot:'"', apos:"'", amp:'&', '#39':"'" })[k]);
const dy = (value, size) => value ? parseFloat(value) * (value.endsWith('em') ? size : 1) : 0;

function outline(font, attrs, content) {
  let y = Number(attr(attrs, 'y'));
  const size = Number(attr(attrs, 'font-size'));
  const anchor = attr(attrs, 'text-anchor');
  const x = Number(attr(attrs, 'x'));
  check(Number.isFinite(x + y + size) && size > 0);
  y += dy(attr(attrs, 'dy'), size);
  const fill = attr(attrs, 'fill') || colors._text;
  check(/^#[a-f0-9]{3,8}$/i.test(fill));
  const fragments = content.matchAll(/<tspan\b([^>]*)>([\s\S]*?)<\/tspan>/g);
  const lines = [];
  for (const [, span, value] of fragments) {
    if (attr(span, 'dy') || !lines.length) lines.push({ dy: dy(attr(span,'dy'),size), value });
    else lines.at(-1).value += value;
  }
  if (!lines.length) lines.push({ dy:0, value:content });
  return lines.map(line => {
    const text = unescapeXml(line.value.replace(/<\/?tspan\b[^>]*>/g,'')).replaceAll('\u00a0',' ');
    check([...text].every(c => font.charToGlyphIndex(c)));
    const opts = { kerning:false };
    const width = font.getAdvanceWidth(text, size, opts);
    const left = x - (anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0);
    y += line.dy;
    const path = font.getPath(text, left, y, size, opts).toPathData(2);
    return '<path fill="' + fill + '" d="' + path + '"/>';
  }).join('');
}

function layout(source) {
  if (/^(?:flowchart|graph)\s/i.test(source)) {
    const graph = parseMermaid(source);
    const arrows = source.match(/(?:--+>|==+>|-\.+->)/g) || [];
    check(graph.nodes.size && graph.nodes.size <= 60 && graph.edges.length <= 80 &&
      graph.edges.length >= arrows.length && graph.subgraphs.length <= 10);
  }
  // The synchronous ELK adapter temporarily replaces these globals on first
  // use. Restore them even if the layout library throws during initialization.
  const timer = globalThis.setTimeout, self = Object.getOwnPropertyDescriptor(globalThis, 'self');
  try {
    return renderMermaidSVG(source, { padding: 24, interactive: false });
  } finally {
    if (globalThis.setTimeout !== timer) globalThis.setTimeout = timer;
    if (self && !Object.hasOwn(globalThis, 'self')) Object.defineProperty(globalThis,'self',self);
  }
}

let initialized, font;
export async function renderDiagram(code, wasm, getFont) {
  const source = diagramSource(code);
  check(source);
  let svg = layout(source);
  check(svg.length < 200000 && /<text\b/.test(svg));
  const root = svg.slice(0, svg.indexOf('>'));
  const width = Number(attr(root,'width')), height = Number(attr(root,'height'));
  const scale = Math.min(2.5, 2560/width, 1920/height, Math.sqrt(2400000/(width*height)));
  check(width > 0 && height > 0 && scale >= 1);
  svg = svg.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/(<svg\b[^>]*?) style="[^"]*"/, '$1')
    .replace(/var\(--([\w-]+)\)/g, (_, key) => colors[key] || colors._text);
  check(!/<(?:image|script|foreignObject|use|iframe|!DOCTYPE)\b|\bhref\s*=|url\((?!#)|@import/i.test(svg));
  await (initialized ??= initWasm(wasm));
  font ??= parse(getFont(), { lowMemory: true });
  let remaining = 1600;
  svg = svg.replace(/<text\b([^>]*)>([\s\S]*?)<\/text>/g, (_, attrs, content) => {
    remaining -= content.replace(/<[^>]+>/g,'').length;
    check(remaining >= 0);
    return outline(font, attrs, content);
  });
  check(svg.length <= 2400000);
  const renderer = new Resvg(svg, { background:'#ffffff', fitTo:{mode:'zoom',value:scale} });
  try {
    const image = renderer.render();
    try { return image.asPng(); }
    finally { image.free(); }
  } finally { renderer.free(); }
}
