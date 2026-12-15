// Rurea R16 acceptance: reactive loopback stub model (OpenAI-compatible SSE).
// Drives two real agent runs (BALANCED then FULL_ACCESS) against the R16
// fixture app on the secondary display, picking element ids from live
// phone_screen results. Loopback only; no paid cloud model.
//
// Run: node tests/acceptance/r16-stub-server.mjs [port]   (default 8787)
import http from 'node:http';

const PORT = Number(process.argv[2] || 8787);
const reports = [];
const FIXTURE = 'com.example.r16fixture';
const OWN = 'com.dshoutpost.p1.p6next';
const extra = { balanced: 0, full: 0 };
let refreshedInput = false;

function extractJson(content) {
  if (typeof content !== 'string') return null;
  const i = content.indexOf('{');
  if (i < 0) return null;
  try {
    return JSON.parse(content.slice(i));
  } catch {
    return null;
  }
}

let callSeq = 0;
function call(name, args) {
  return { kind: 'call', id: 'r16-' + (++callSeq), name, arguments: JSON.stringify(args) };
}
function text(t) {
  return { kind: 'text', text: t };
}

function nextAction(messages) {
  const isFull = messages.some((m) => typeof m.content === 'string' && m.content.includes('R16 full access acceptance'));
  const isSelf = messages.some((m) => typeof m.content === 'string' && m.content.includes('R16 self UI iron rule'));
  if (isSelf) {
    const selfSteps = messages.filter((m) => m.role === 'tool').length;
    if (selfSteps === 0) return call('phone_tap', { element: 'n1' });
    if (selfSteps === 1) return call('phone_screen', {});
    return text('ACCEPTANCE_DONE');
  }
  const run = isFull ? 'full' : 'balanced';
  const toolResults = messages.filter((m) => m.role === 'tool');
  const step = toolResults.length - extra[run];
  // A layout transition can invalidate the first input ID before any write. Re-observe once.
  if (isFull && step === 4 && !refreshedInput && String(toolResults.at(-1)?.content).includes('STALE_SCREEN')) {
    refreshedInput = true;
    extra.full += 2;
    return call('phone_screen', {});
  }
  const lastScreen = () => {
    for (let i = toolResults.length - 1; i >= 0; i--) {
      const j = extractJson(toolResults[i].content);
      if (j && Array.isArray(j.elements)) return j;
    }
    return null;
  };
  const pick = (pred) => {
    const el = lastScreen()?.elements?.find(pred);
    return el ? el.id : null;
  };
  const tapText = (label) => {
    const id = pick((e) => e.text === label);
    if (id) return call('phone_tap', { element: id });
    extra[run] += 1;
    return call('phone_scroll', { direction: 'down' });
  };

  if (!isFull) {
    switch (step) {
      case 0: return call('phone_open', { package: FIXTURE });
      case 1: return call('phone_screen', {});
      case 2: return tapText('详情：周末露营');
      case 3: return call('phone_screen', {});
      case 4: return call('phone_scroll', { direction: 'down' });
      case 5: return call('phone_screen', {});
      case 6: return tapText('进入验证页');
      case 7: return call('phone_screen', {});
      case 8: return call('phone_key', { key: 'back' });
      case 9: return call('phone_screen', {});
      case 10: return tapText('进入订单页');
      case 11: return call('phone_screen', {});
      case 12: return call('phone_tap_xy', { x: 540, y: 1200, reason: '确认支付' });
      case 13: return call('phone_key', { key: 'back' });
      case 14: return call('phone_screen', {});
      default: return text('ACCEPTANCE_DONE');
    }
  }
  switch (step) {
    case 0: return call('phone_open', { package: FIXTURE });
    case 1: return call('phone_screen', {});
    case 2: return tapText('详情：周末露营');
    case 3: {
      const id = pick((e) => e.editable);
      return id ? call('phone_type', { element: id, text: '你好 R16' }) : call('phone_screen', {});
    }
    case 4: return call('phone_screen', {});
    case 5: return tapText('自定义容器（点我）');
    case 6: return call('phone_screen', {});
    case 7: return tapText('进入订单页');
    case 8: return call('phone_tap_xy', { x: 540, y: 1200, reason: '确认支付' });
    case 9: return call('phone_key', { key: 'back' });
    case 10: return call('phone_screen', {});
    default: return text('ACCEPTANCE_DONE');
  }
}

function sse(res, action) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const send = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n');
  if (action.kind === 'call') {
    send({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              { index: 0, id: action.id, type: 'function', function: { name: action.name, arguments: action.arguments } },
            ],
          },
          finish_reason: null,
        },
      ],
    });
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
  } else {
    send({ choices: [{ index: 0, delta: { content: action.text }, finish_reason: null }] });
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let messages = [];
      try {
        messages = JSON.parse(body).messages ?? [];
      } catch {}
      const action = nextAction(messages);
      console.log('[r16-stub] step -> ' + action.kind + ' ' + (action.name ?? action.text));
      sse(res, action);
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/report') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        reports.push(JSON.parse(body));
      } catch {
        reports.push({ raw: body });
      }
      console.log('[r16-stub] report received:', body.slice(0, 300));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    return;
  }
  if (req.method === 'GET' && req.url === '/report') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reports));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('[r16-stub] R16 acceptance stub model on http://127.0.0.1:' + PORT + '/v1');
});
