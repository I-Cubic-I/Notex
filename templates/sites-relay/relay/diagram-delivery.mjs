import { uploadURL } from './attachment-protocol.mjs';

const FILE_ID = /^F[A-Z0-9]{2,}$/;
export const isDiagram = block => block.type === 'notex_mermaid';

// Slack can complete a private upload before the message API can resolve the
// file ID. Preserve that exact ID and a bounded retry count through restarts
// and rate limits. Only explicit rejections are eligible, never lost replies.
const readinessDelays = [1500, 3500];
export function retryImage(blocks, result) {
  if (result.ok !== false || !['invalid_blocks','invalid_slack_file','file_not_found',
      'invalid_image','invalid_image_url','invalid_file_id'].includes(result.error)) return null;
  const images = blocks.filter(b => isDiagram(b) && b.fileId);
  if (!images.length) return null;
  const attempt = Math.max(...images.map(b => b.imageRetry ?? 0));
  const delay = readinessDelays[attempt];
  if (!delay) return null;
  return { delay, blocks: blocks.map(b => isDiagram(b) ? { ...b, imageRetry:attempt+1 } : b) };
}

function literal({ code }) {
  return { type: 'rich_text', elements: [
    { type: 'rich_text_preformatted', elements: [{ type: 'text', text: code }] },
  ] };
}

// Internal queue markers (source and optional Slack ID) never reach Slack.
export function slackBlocks(blocks, images = true) {
  return blocks.map(block => {
    if (!isDiagram(block)) return block;
    if (!images || !FILE_ID.test(block.fileId || '')) return literal(block);
    const description = Array.from(block.code.trim()).slice(0, 360).join('');
    return { type: 'image', slack_file: { id: block.fileId }, alt_text: 'Mermaid · ' + description };
  });
}

async function upload(attachments, png, signal) {
  if (!(png instanceof Uint8Array) || !png.length || png.length > 4 * 1024 * 1024) return null;
  const ticket = await attachments.api('files.getUploadURLExternal',
    { filename:'mermaid.png', length:String(png.length) }, signal);
  if (!FILE_ID.test(ticket.file_id) || !uploadURL(ticket.upload_url)) return null;
  // The short-lived upload URL only receives bytes. Never forward a bot token.
  const response = await attachments.fetch(ticket.upload_url, {
    method:'POST', redirect:'manual', signal, headers:{'content-type':'application/octet-stream'}, body:png,
  });
  await response.body?.cancel();
  if (!response.ok) return null;
  // Omit channel_id: share through the image block in the report, not a second post.
  const { files } = await attachments.api('files.completeUploadExternal',
    { files:[{ id:ticket.file_id, title:'Mermaid' }] }, signal);
  return files?.length === 1 && files[0].id === ticket.file_id ? ticket.file_id : null;
}

export async function prepareDiagrams(blocks, attachments, render) {
  // A single deadline covers the whole report. Keep uploads sequential so
  // multiple diagrams never require simultaneous raster buffers.
  const signal = AbortSignal.timeout(10000);
  const prepared = [];
  for (const block of blocks) {
    if (!isDiagram(block) || block.fileId) { prepared.push(block); continue; }
    let fileId, stage = 'render';
    try {
      if (render && !signal.aborted) {
        const png = await render(block.code);
        stage = 'upload';
        fileId = await upload(attachments, png, signal);
      }
    } catch {
      // The report still goes out as code. Never log content, URLs or tokens.
    }
    if (!fileId) console.warn('notex_diagram: using code', signal.aborted ? 'deadline' : stage);
    prepared.push(fileId ? { ...block, fileId } : literal(block));
  }
  return prepared;
}
