import http from 'node:http';

const requests = [];
http.createServer(async (req, res) => {
  if (req.url === '/evidence') return res.end(JSON.stringify(requests));
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const {messages, stream} = JSON.parse(Buffer.concat(chunks));
    const users = messages.filter(m => m.role === 'user').map(m => m.content);
    const goal = JSON.stringify(users.at(-1));
    const turn = messages.slice(messages.findLastIndex(m => m.role === 'user'));
    const receipts = turn.filter(m => m.role === 'tool').map(m => m.content);
    const letter = goal.match(/Seat ([ABC])/)?.[1];
    if (!letter) throw Error('Unknown scenario');
    const [name, args] = {A: ['phone_handoff', {reason: '核对座位 A'}], B: ['workspace_list', {}], C: receipts.length ? ['phone_screen', {}] : ['phone_open', {package: 'com.google.android.deskclock'}]}[letter];
    requests.push({letter, users, receipts, at: Date.now()});
    if (letter === 'A' && receipts.length) await new Promise(resolve => setTimeout(resolve, 18000));
    const done = receipts.length >= (letter === 'C' ? 2 : 1);
    const delta = done ? {content: 'Seat ' + letter + ' completed.'} : {
      tool_calls: [{index: 0, id: 'call-' + letter + receipts.length, type: 'function', function: {name, arguments: JSON.stringify(args)}}],
    };
    const finish_reason = done ? 'stop' : 'tool_calls';
    res.writeHead(200, {'content-type': stream ? 'text/event-stream' : 'application/json'});
    res.end(stream ? 'data: ' + JSON.stringify({choices: [{index: 0, delta, finish_reason}]}) + '\n\ndata: [DONE]\n\n'
      : JSON.stringify({choices: [{message: {role: 'assistant', ...delta}, finish_reason}]}));
  } catch (error) { res.writeHead(400).end(error.message); }
}).listen(29312, '127.0.0.1');
