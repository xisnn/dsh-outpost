import http from 'node:http';

const events = [];
const server = http.createServer(async (req, res) => {
  if (req.url === '/evidence') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(events, null, 2));
  }
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
    return res.writeHead(404).end();
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  const nonSystem = body.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({
      role: m.role,
      text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
    }));
  const lastUser = [...nonSystem].reverse().find((m) => m.role === 'user')?.text ?? '';
  events.push({ at: Date.now(), lastUser, history: nonSystem });

  let reply = 'R24_OK';
  if (/R24_?KEEP/.test(lastUser)) {
    reply = 'R24_KEEP_REPLY 保留回复内容';
  } else if (/R24_?DELETE/.test(lastUser)) {
    reply = 'R24_DELETE_REPLY 待删除测试回复';
  } else if (/R24_?CTX_?CHECK/.test(lastUser)) {
    const joined = nonSystem.map((m) => m.text).join('\n');
    const hasKeep = /R24_?KEEP/.test(joined) && joined.includes('R24_KEEP_REPLY');
    const hasDeleted = /R24_?DELETE/.test(joined);
    reply = `R24_CTX_VERIFIED keep=${hasKeep} deleted=${hasDeleted}`;
  }

  res.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' });
  if (body.stream) {
    res.end(
      'data: ' +
        JSON.stringify({
          choices: [{ index: 0, delta: { content: reply }, finish_reason: 'stop' }],
        }) +
        '\n\ndata: [DONE]\n\n',
    );
  } else {
    res.end(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
      }),
    );
  }
});
server.listen(29024, '127.0.0.1', () => {
  console.log('r24-stub-server listening on http://127.0.0.1:29024');
});
