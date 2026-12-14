import http from 'node:http';

// Paired loopback endpoints for the isolated two-conversation instrumentation test.
http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const owner = req.url.split('/')[1];
    const messages = body.messages.slice(body.messages.findLastIndex(message => message.role === 'user'));
    const goal = JSON.stringify(messages[0].content);
    if (owner !== body.model || req.headers.authorization !== 'Bearer fixture-' + owner ||
        goal.includes('review alpha') && owner !== 'alpha' || goal.includes('review beta') && owner !== 'beta') {
      res.writeHead(403).end();
      return;
    }
    let delta;
    if (goal.includes('queued alpha')) delta = {content:'answer for queued alpha'};
    else if (messages.some(message => message.role === 'tool')) delta = {content:'review completed ' + owner};
    else delta = {tool_calls:[{index:0, id:'review-write', type:'function', function:{name:'workspace_write',
      arguments:JSON.stringify({path:'review-' + owner + '.txt', content:'Authorization: Bearer fixture-private-value'})}}]};
    const finish_reason = delta.tool_calls ? 'tool_calls' : 'stop';
    res.writeHead(200, {'content-type':body.stream ? 'text/event-stream' : 'application/json'});
    res.end(body.stream ? 'data: ' + JSON.stringify({choices:[{index:0, delta, finish_reason}]}) + '\n\ndata: [DONE]\n\n'
      : JSON.stringify({choices:[{message:{role:'assistant', ...delta}, finish_reason}]}));
  } catch { res.writeHead(400).end(); }
}).listen(29563, '127.0.0.1');
