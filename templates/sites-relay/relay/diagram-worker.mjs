import wasm from '@resvg/resvg-wasm/index_bg.wasm?module';
import woff from '@fontsource/nanum-gothic/files/nanum-gothic-korean-400-normal.woff?inline';
import { renderDiagram } from './diagram-renderer.mjs';

function fontBytes() {
  return Uint8Array.from(atob(woff.split(',')[1]), c => c.charCodeAt(0)).buffer;
}

export const render = code => renderDiagram(code, wasm, fontBytes);
