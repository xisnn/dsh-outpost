import http from 'node:http';
import {inflateSync} from 'node:zlib';
import {appendFileSync} from 'node:fs';

const evidence = process.argv[2];
if (!evidence) throw Error('Pass an output JSONL path');
const modes = new Set(['both', 'no-vision', 'no-tools', 'timeout']);
let mode = 'both';
const rgb = new Map([[0xe53935,'red'],[0x194ad8,'blue'],[0x168535,'green'],[0xffdf00,'yellow'],[0x151515,'black'],[0xffffff,'white']]);
function bands(data) {
  const png = Buffer.from(data.split(',')[1], 'base64');
  if (png.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw Error('Expected PNG');
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), compressed = [];
  if (width !== 96 || height !== 48) throw Error('Unexpected dimensions');
  for (let p = 8; p < png.length;) {
    const size = png.readUInt32BE(p);
    if (png.toString('ascii', p + 4, p + 8) === 'IDAT') compressed.push(png.subarray(p + 8, p + 8 + size));
    p += 12 + size;
  }
  const bytes = inflateSync(Buffer.concat(compressed));
  const base = Math.floor(height / 2) * (1 + width * 3);
  if (bytes[base] !== 0) throw Error('Unexpected pixel filter');
  return [1,3,5].map(n => rgb.get(bytes.readUIntBE(base + 1 + Math.floor(width*n/6)*3,3))).join(',');
}
const note = row => appendFileSync(evidence, JSON.stringify({at:Date.now(),...row})+'\n');
http.createServer(async (req,res) => {
  if (req.method === 'POST' && req.url.startsWith('/fixture/')) {
    const next = req.url.slice('/fixture/'.length);
    if (!modes.has(next)) return res.writeHead(400).end();
    mode = next; return res.end('ok');
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
  try {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const last = body.messages.at(-1).content;
    let kind = 'ping', answer = {content:'OK'};
    if (body.messages[0].role === 'system') {
      const text = JSON.stringify(body);
      const credential = text.includes('BRIEF_PRIVATE_SENTINEL') || text.includes('fixture-only');
      const otherThread = text.includes('OTHER_THREAD_SENTINEL');
      note({kind:'brief', credential, otherThread, calendar:text.includes('晨间排程'), document:text.includes('木桥复核'),outsideRange:text.includes('次日排程')});
      if (credential || otherThread) return res.writeHead(422).end();
      answer = {content:'日历记录了晨间排程，选定资料列出了木桥复核。'};
    } else {
      if (Array.isArray(last)) {
        kind = 'vision'; const part = last.find(p=>p.type==='image_url');
        if (!part) throw Error('Missing image');
        answer = {content:bands(part.image_url.url)};
      } else if (body.tools?.length) {
        kind = 'tools'; const spec = body.tools[0].function;
        if (spec.name !== 'confirm_sample' || spec.parameters.properties.code?.type !== 'string') throw Error('Invalid schema');
        answer = {tool_calls:[{id:'sample',type:'function',function:{name:spec.name,arguments:JSON.stringify({code:last.match(/\d{6}/)[0]})}}]};
      }
      note({kind, mode});
      if (mode === 'timeout') { const timer=setTimeout(()=>res.writeHead(504).end(),18000); res.on('close',()=>clearTimeout(timer)); return; }
      if (mode === 'no-vision' && kind === 'vision' || mode === 'no-tools' && kind === 'tools') return res.writeHead(422).end('{"error":"unsupported input"}');
    }
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{role:'assistant',...answer},finish_reason:answer.tool_calls?'tool_calls':'stop'}]}));
  } catch { res.writeHead(400).end('Invalid fixture request'); }
}).listen(29712,'127.0.0.1');
