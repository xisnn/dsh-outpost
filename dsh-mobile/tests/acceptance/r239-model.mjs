import {createHash} from 'node:crypto';
import http from 'node:http';
import {pathToFileURL} from 'node:url';

export function receipt(messages) {
  const content = messages.findLast(message => message.role === 'user')?.content;
  const parts = Array.isArray(content) ? content : [{type: 'text', text: content || ''}];
  return {
    text: parts.filter(part => part.type === 'text').map(part => part.text).join('\n'),
    jpegHashes: parts.filter(part => part.type === 'image_url').map(part => {
      const url = part.image_url.url;
      if (!url.startsWith('data:image/jpeg;base64,')) throw new Error('Expected an embedded JPEG');
      const bytes = Buffer.from(url.split(',')[1], 'base64');
      if (bytes.readUInt16BE(0) !== 0xffd8) throw new Error('Invalid JPEG');
      return createHash('sha256').update(bytes).digest('hex');
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const events = [];
  http.createServer(async (req, res) => {
    if (req.url === '/evidence') return res.end(JSON.stringify(events));
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      events.push(receipt(body.messages));
      const content = 'R239 回环模型已接收';
      if (body.stream) {
        res.writeHead(200, {'content-type': 'text/event-stream'});
        res.end('data: '+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
      } else res.end(JSON.stringify({choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}));
    } catch { res.writeHead(400).end(); }
  }).listen(29239, '127.0.0.1');
}
