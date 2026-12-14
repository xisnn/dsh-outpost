import http from 'node:http';
import {createHash} from 'node:crypto';
import {WebSocketServer, WebSocket} from 'ws';
import {appendFileSync} from 'node:fs';

const log = process.argv[2];
const mark = (event, fields = {}) => appendFileSync(log, JSON.stringify({ms: Date.now(), event, ...fields}) + '\n');
let mode = 'normal', sessionCount = 0, itemCount = 0, responseCount = 0;
const reply = '今天适合散步。';
const question = '今天适合做什么？';
const wss = new WebSocketServer({noServer: true, maxPayload: 512 * 1024});
const server = http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url.startsWith('/control/')) {
    const next = req.url.slice('/control/'.length);
    if (!['normal', 'long', 'reject', 'stall', 'drop', 'captions', 'approval', 'deny'].includes(next)) return res.writeHead(400).end();
    mode = next; mark('mode', {mode}); return res.end(mode);
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks));
  let delta = {content: reply}, reason = 'stop';
  const recent = body.messages.slice(body.messages.findLastIndex(message => message.role === 'user'));
  const receipts = recent.filter(message => message.role === 'tool');
  if (['approval', 'deny'].includes(mode) && !receipts.length) {
    const name = mode === 'approval' ? 'workspace_write' : 'phone_open_url';
    const args = mode === 'approval' ? {path: 'voice-approval-check.txt', content: '散步'} : {url: 'https://127.0.0.1/确认付款'};
    delta = {tool_calls: [{index: 0, id: 'guard-test', type: 'function', function: {name, arguments: JSON.stringify(args)}}]};
    reason = 'tool_calls'; mark('chat.tool', {name});
  } else {
    if (receipts.length) mark('chat.safety', {hardDenied: receipts.some(message => JSON.stringify(message).includes('PAYMENT_HARD_DENIED'))});
    mark('chat.reply', {text: reply});
  }
  if (body.stream) {
    res.writeHead(200, {'content-type': 'text/event-stream'});
    res.end('data: ' + JSON.stringify({choices: [{index: 0, delta, finish_reason: reason}]}) + '\n\ndata: [DONE]\n\n');
  } else res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{message: {role: 'assistant', ...delta}, finish_reason: reason}]}));
});
server.on('upgrade', (req, socket, head) => {
  const authorized = req.headers.authorization === 'Bearer local-test';
  if (!authorized || mode === 'reject' || req.url !== '/voice?model=loopback-pcm') {
    mark('upgrade.rejected', {authorized}); return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
});
wss.on('connection', ws => {
  const session = ++sessionCount;
  const note = (event, fields) => mark(event, {session, ...fields});
  const send = (type, fields = {}) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type, ...fields})); };
  let input = [], response, timer;
  const audio = Buffer.alloc(4800);
  for (let i = 0; i < audio.length / 2; i++) audio.writeInt16LE(Math.round(4000 * Math.sin(i * 2 * Math.PI * 400 / 24000)), 2 * i);
  const audio64 = audio.toString('base64');
  note('upgrade.ok'); send('session.created');
  ws.on('message', raw => {
    const e = JSON.parse(raw);
    switch (e.type) {
      case 'session.update': {
        const {audio: format} = e.session;
        const valid = e.session.type === 'realtime' && format.input.format.rate === 24000 && format.input.turn_detection === null && format.output.format.type === 'audio/pcm';
        note('session.update', {valid, voice: format.output.voice});
        if (mode === 'stall') return;
        return valid ? send('session.updated', {session: e.session}) : ws.close(1002);
      }
      case 'input_audio_buffer.append': input.push(Buffer.from(e.audio, 'base64')); return;
      case 'input_audio_buffer.clear': input = []; return;
      case 'input_audio_buffer.commit': {
        const pcm = Buffer.concat(input); const item_id = 'i' + ++itemCount;
        let first = 0; while (first < pcm.length / 2 && Math.abs(pcm.readInt16LE(first * 2)) < 100) first++;
        note('input.commit', {item_id, chunks: input.length, bytes: pcm.length, prerollMs: first / 24, sha256: createHash('sha256').update(pcm).digest('hex')}); input = [];
        send('input_audio_buffer.committed', {item_id}); send('conversation.item.input_audio_transcription.delta', {item_id, delta: '今天适合'});
        const transcript = mode === 'approval' ? '请把散步安排存到便笺' : mode === 'deny' ? '请打开付款测试页' : question;
        return setTimeout(() => send('conversation.item.input_audio_transcription.completed', {item_id, transcript}), mode === 'captions' ? 8000 : 1100);
      }
      case 'response.create': {
        const id = 'r' + ++responseCount; response = id;
        const text = e.response.input[0].content[0].text;
        note('response.create', {id, text}); send('response.created', {response: {id, metadata: e.response.metadata}});
        let chunks = 0; const limit = mode === 'long' ? 1100 : 20;
        const tick = () => {
          if (chunks === 0) { send('response.output_audio_transcript.delta', {response_id: id, delta: text.slice(0, 2)}); note('output.first', {id}); }
          if (chunks === (mode === 'captions' ? 15 : 5)) send('response.output_audio_transcript.delta', {response_id: id, delta: text.slice(2)});
          send('response.output_audio.delta', {response_id: id, delta: audio64}); chunks++;
          if (mode === 'drop' && chunks === 8) { note('stream.drop', {id, chunks}); return ws.terminate(); }
          if (chunks === limit) {
            clearInterval(timer); response = null; send('response.done', {response: {id, status: 'completed'}}); note('output.done', {id, chunks});
          }
        };
        timer = setInterval(tick, 90); tick(); return;
      }
      case 'response.cancel': {
        const id = response; clearInterval(timer); response = null;
        note('response.cancel', {id, matched: e.response_id === id});
        setTimeout(() => { send('response.output_audio.delta', {response_id: id, delta: audio64}); note('late.delta', {id});
          send('response.done', {response: {id, status: 'cancelled'}}); }, 80); return;
      }
    }
  });
  ws.on('close', () => { clearInterval(timer); note('closed'); });
});
server.listen(29373, '127.0.0.1', () => mark('listening', {host: '127.0.0.1', port: 29373}));
