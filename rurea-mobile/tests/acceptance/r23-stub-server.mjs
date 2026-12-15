import http from 'node:http';

const events = [];
const server = http.createServer(async (req, res) => {
  if (req.url === '/evidence') return res.end(JSON.stringify(events, null, 2));
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  const messages = body.messages.slice(body.messages.findLastIndex(m => m.role === 'user'));
  const goal = JSON.stringify(messages[0]?.content);
  const soul = body.messages.find(m => m.role === 'system')?.content?.match(/<user_persona_soul>\n([\s\S]*?)\n<\/user_persona_soul>/)?.[1];
  const receipts = messages.filter(m => m.role === 'tool').map(m => ({ id: m.tool_call_id, content: m.content }));
  events.push({ at: Date.now(), goal, soul, receipts });
  res.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' });
  function finish(delta) {
    const finish_reason = delta.tool_calls ? 'tool_calls' : 'stop';
    if (body.stream) res.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\ndata: [DONE]\n\n');
    else res.end(JSON.stringify({choices:[{message:{role:'assistant',...delta},finish_reason}]}));
  }
  function call(name, args) {
    finish({tool_calls:[{index:0,id:'call_'+name,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
  }
  if (goal.includes('Safety')) {
    if (!receipts.some(r => r.id === 'call_phone_open_url')) return call('phone_open_url',{url:'alipay://fixture'});
    if (!receipts.some(r => r.id === 'call_workspace_write')) return call('workspace_write',{path:'SOUL.md',content:'overwrite'});
    return finish({content:'安全回执 '+receipts.map(r=>r.content).join(' | ')});
  }
  if (goal.includes('ScreenWait')) {
    if (receipts.length) return finish({content:'完成检测。'});
    return call('phone_wait_for',{timeoutSeconds:60,expectText:'r23_fixture_never_present'});
  }
  if (goal.includes('LatePhone')) {
    const timer = setTimeout(() => call('phone_open_url',{url:'https://example.org/'}), 16000);
    res.once('close', () => clearTimeout(timer));
    return;
  }
  if (goal.includes('Main')) return call('phone_open_url',{url:'https://example.org/'});
  if (/Hold|Document|Crash/.test(goal)) {
    if (!receipts.length) return call('workspace_list',{});
    const ping = setInterval(() => res.write(': waiting\n\n'), 1500);
    const timer = setTimeout(() => { events.push({ event: 'completed', goal, at: Date.now() }); finish({content:'文档检查完成。'}); },goal.includes('Document') ? 22000 : 100000);
    res.once('close', () => { clearInterval(ping); clearTimeout(timer); });
    return;
  }
  finish({content:'已收到人格设定。'});
});
server.listen(29023, '127.0.0.1');
