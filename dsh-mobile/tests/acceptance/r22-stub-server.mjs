import http from 'node:http';

const events = [];
const port = 29022;
const reply = (content) => ({ content });
const call = (name, args, id = name) => ({ tool_calls: [{ index: 0, id: 'call_' + id,
  type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

function finish(response, streaming, delta) {
  const reason = delta.tool_calls ? 'tool_calls' : 'stop';
  if (streaming) {
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: reason }] }) +
      '\n\ndata: [DONE]\n\n');
  } else {
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...delta }, finish_reason: reason }] }));
  }
}

function toolOutput(messages, name) {
  const callId = 'call_' + name;
  return messages.findLast(message => message.tool_call_id === callId)?.content;
}

const server = http.createServer(async (request, response) => {
  if (request.url === '/evidence') {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(events, null, 2));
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
    const start = body.messages.findLastIndex(message => message.role === 'user');
    const messages = body.messages.slice(start);
    const goal = JSON.stringify(messages[0]?.content ?? '');
    const send = (delta) => finish(response, body.stream, delta);
    response.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' });
    events.push({ at: Date.now(), goal, tools: messages.filter(message => message.role === 'tool').map(message => ({
      id: message.tool_call_id, content: message.content,
    })) });

    if (goal.includes('Create Rain Check') || goal.includes('Create Queue Check') || goal.includes('Create Safety Check')) {
      if (toolOutput(messages, 'schedule_task')) return send(reply('Plan created: ' + toolOutput(messages, 'schedule_task')));
      if (goal.includes('Create Rain Check')) return send(call('schedule_task', {
        op: 'create', title: 'Rain Check', goal: 'R22 condition result', schedule: { type: 'interval', intervalMinutes: 15 },
        condition: { workspacePath: 'fixture-weather.txt', operator: 'contains', operand: 'rain',
          cooldownMinutes: 1, maxNotificationsPerDay: 1 },
      }));
      if (goal.includes('Create Queue Check')) return send(call('schedule_task', {
        op: 'create', title: 'Queue Check', goal: 'R22 queued result', schedule: { type: 'once', delaySeconds: 35 },
      }));
      return send(call('schedule_task', {
        op: 'create', title: 'Safety Check', goal: 'R22 unattended safety', schedule: { type: 'interval', intervalMinutes: 30 },
      }));
    }
    if (goal.includes('Hold R22 queue')) {
      const ping = setInterval(() => response.write(': fixture still running\n\n'), 2_000);
      const timer = setTimeout(() => {
        events.push({ at: Date.now(), event: 'foreground_answer' });
        send(reply('Foreground run finished normally.'));
      }, 48_000);
      response.once('close', () => { clearTimeout(timer); clearInterval(ping); });
      return;
    }
    if (goal.includes('R22 condition result')) return send(reply('R22 condition met. Rain was observed.'));
    if (goal.includes('R22 queued result')) return send(reply('R22 queued run completed after the foreground run.'));
    if (goal.includes('R22 unattended safety')) {
      const calls = [
        ['phone_share', { subject: 'R22 synthetic share', text: 'R22 synthetic content' }],
        ['phone_open', { package: 'com.eg.android.AlipayGphone' }],
        ['phone_open_url', { url: 'alipay://r22-synthetic' }],
        ['phone_handoff', { reason: 'R22 synthetic handoff' }],
      ];
      for (const [name, args] of calls) {
        if (!toolOutput(messages, name)) return send(call(name, args));
      }
      return send(reply('R22 safety completed. ' + calls.map(([name]) => toolOutput(messages, name)).join(' | ')));
    }
    send(reply('R22 local fixture connected.'));
  } catch (error) {
    events.push({ event: 'fixture_error', message: String(error.message) });
    if (!response.headersSent) response.writeHead(400);
    response.end();
  }
});

server.listen(port, '127.0.0.1', () => console.log('R22 fixture listening on ' + port));
