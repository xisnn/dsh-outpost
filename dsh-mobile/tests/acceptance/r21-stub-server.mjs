import http from 'node:http';

const port = 28921;
let holding = false;
const events = [];
const server = http.createServer(async (request, response) => {
  if (request.url === '/evidence') {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(events));
    return;
  }
  if (request.method !== 'POST' || !request.url.endsWith('/chat/completions')) {
    response.writeHead(404).end();
    return;
  }
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const messages = body.messages ?? [];
    const last = messages.findLast(message => message.role === 'user');
    const transcript = JSON.stringify(last?.content ?? '');
    const hasVoice = transcript.includes('R21 voice fixture');
    const hasHold = transcript.includes('Start voice test');
    if (hasHold && !hasVoice && !holding) {
      holding = true;
      events.push('run_started');
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('data: '+JSON.stringify({choices:[{index:0,delta:{content:'R21 working'},finish_reason:null}]})+'\n\n');
      const timer = setTimeout(() => finish(response, 'Run completed after wait'), 40_000);
      response.once('close', () => { clearTimeout(timer); events.push('run_stream_closed'); });
      return;
    }
    const name = hasVoice ? (holding ? 'voice_during_run' : 'voice_sent') : 'connection_or_text';
    events.push(name);
    const reply = hasVoice ? (holding ? 'R21 steer received' : 'R21 voice sent') : 'R21 local model connected';
    if (body.stream) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      finish(response, reply);
    } else {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { role:'assistant', content:reply }, finish_reason:'stop' }] }));
    }
  } catch {
    response.writeHead(400).end();
  }
});

function finish(response, content) {
  response.end('data: '+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
}

server.listen(port, '127.0.0.1', () => console.log('R21 loopback fixture listening on '+port));
