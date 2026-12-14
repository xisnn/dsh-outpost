// Rurea R17 acceptance: reactive loopback stub model (OpenAI-compatible SSE).
// Drives four real agent runs on the built-in secondary display (takeover
// round-trip, skip, reset, spill) and orchestrates host-side adb events on the
// EMULATOR ONLY: a main-screen fixture arrival inside the action window (must
// be pulled back) and a system chooser (must stay for the user). Also captures
// screenshots at each acceptance marker. Loopback only; no paid cloud model.
//
// Run: node tests/acceptance/r17-stub-server.mjs [port] [serial] [artifactsDir]
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PORT = Number(process.argv[2] || 8787);
const SERIAL = process.argv[3] || 'emulator-5554';
const ARTIFACTS = process.argv[4] || path.resolve('_test-artifacts/r17-takeover-spill');
// Hard red line: this acceptance never touches a physical device.
if (!/^emulator-\d+$/.test(SERIAL)) {
  console.error('[r17-stub] REFUSING non-emulator serial: ' + SERIAL);
  process.exit(1);
}
const FIXTURE = 'com.example.r16fixture';
const OWN = 'com.dshoutpost.p1.p6next';
const reports = [];
const extra = { takeover: 0, skip: 0, reset: 0, spill: 0 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(args, opts = {}) {
  return execFileSync('adb', ['-s', SERIAL, ...args], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
    ...opts,
  });
}

function screenshot(name) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    const buf = execFileSync('adb', ['-s', SERIAL, 'exec-out', 'screencap', '-p'], {
      timeout: 30000,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    });
    writeFileSync(path.join(ARTIFACTS, name + '.png'), buf);
    console.log('[r17-stub] screenshot ' + name);
  } catch (e) {
    console.log('[r17-stub] screenshot failed: ' + e.message);
  }
}

function ensureFixture() {
  // The overlay takeover card needs SYSTEM_ALERT_WINDOW on the isolated app.
  try { adb(['shell', 'appops', 'set', OWN, 'SYSTEM_ALERT_WINDOW', 'allow']); } catch {}
  try {
    const out = adb(['shell', 'pm', 'path', FIXTURE]);
    if (out.includes('package:')) return;
  } catch {}
  const apk = path.resolve('../_test-artifacts/r16-safety-tap-fullaccess/r16-fixture.apk');
  if (!existsSync(apk)) throw new Error('fixture apk missing: ' + apk);
  console.log('[r17-stub] installing fixture ' + apk);
  adb(['install', '-r', apk], { timeout: 120000 });
}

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
  return { kind: 'call', id: 'r17-' + (++callSeq), name, arguments: JSON.stringify(args) };
}
function text(t) {
  return { kind: 'text', text: t };
}

async function nextAction(messages) {
  // Detect the CURRENT run from the latest user message only: the thread
  // history keeps earlier goals, which must not hijack run selection.
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const goalText = typeof lastUser?.content === 'string' ? lastUser.content : '';
  const run = goalText.includes('takeover acceptance') ? 'takeover'
    : goalText.includes('skip acceptance') ? 'skip'
    : goalText.includes('reset acceptance') ? 'reset'
    : goalText.includes('spill acceptance') ? 'spill'
    : 'takeover';
  const toolResults = messages.filter((m) => m.role === 'tool');
  const step = toolResults.length - extra[run];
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

  if (run === 'takeover') {
    switch (step) {
      case 0: return call('phone_open', { package: FIXTURE });
      case 1: return call('phone_screen', {});
      case 2: return call('phone_handoff', { reason: '需要登录验证，请接管' });
      case 3: return call('phone_screen', {});
      default: return text('ACCEPTANCE_DONE');
    }
  }
  if (run === 'skip') {
    switch (step) {
      case 0: return call('phone_open', { package: FIXTURE });
      case 1: return call('phone_handoff', { reason: '跳过路径验证' });
      case 2: return call('phone_screen', {});
      default: return text('ACCEPTANCE_DONE');
    }
  }
  if (run === 'reset') {
    switch (step) {
      case 0: return call('phone_open', { package: FIXTURE });
      case 1: return call('phone_handoff', { reason: '重置路径验证' });
      case 2: return call('phone_open', { package: FIXTURE });
      case 3: return call('phone_screen', {});
      default: return text('ACCEPTANCE_DONE');
    }
  }
  // spill run
  switch (step) {
    case 0: return call('phone_open', { package: FIXTURE });
    case 1: return call('phone_screen', {});
    case 2: return tapText('详情：周末露营');
    case 3:
      // Ordinary fixture arrival on the MAIN display inside the action window:
      // the spill monitor must pull it back to the virtual display.
      console.log('[r17-stub] launching fixture on main display (spill candidate)');
      // Force-stop first so AMS cannot deliver the intent into the existing
      // task on the secondary display: a fresh task is created on main.
      adb(['shell', 'am', 'force-stop', FIXTURE]);
      adb(['shell', 'am', 'start', '--display', '0', '-n', FIXTURE + '/.FeedActivity']);
      // Capture right after the pull-back lands (main returns to Rurea).
      await sleep(400);
      screenshot('05-spill-pulled-back');
      // A fresh secondary-display action opens a NEW spill window; the chooser
      // is raised right inside it so the timing is deterministic.
      return call('phone_scroll', { direction: 'down' });
    case 4:
      console.log('[r17-stub] launching system chooser on main display');
      try {
        adb(['shell', 'am', 'start', '--display', '0', '-a', 'android.intent.action.SEND', '-t', 'text/plain', '--es', 'android.intent.extra.TEXT', 'r17']);
      } catch (e) {
        console.log('[r17-stub] chooser launch failed: ' + e.message);
      }
      await sleep(700);
      screenshot('06-chooser-left-on-main');
      await sleep(200);
      return call('phone_screen', {});
    case 5:
      adb(['shell', 'input', '-d', '0', 'keyevent', '4']);
      // Evidence is captured. Bring the acceptance Activity back so RN drains its report queue.
      adb(['shell', 'am', 'start', '-W', '--display', '0', '-n', OWN + '/com.dshpocket.SplashActivity']);
      await sleep(400);
      return call('phone_screen', {});
    case 6:
      return call('phone_screen', {});
    default: return text('ACCEPTANCE_DONE');
  }
}

function sse(res, action) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    // Close after every response: a pooled connection left idle across a
    // human takeover pause would otherwise be reused after the server closed
    // it ("unexpected end of stream").
    Connection: 'close',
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

const SHOTS = {
  takeover_waiting: '01-takeover-waiting-card',
  takeover_handed_over: '02-task-on-main-display',
  takeover_handed_back: '03-task-back-on-secondary',
  guard_released: '04-display-released-for-auth',
};

async function onMarker(marker) {
  const name = SHOTS[marker?.name];
  if (!name) return;
  if (marker.name === 'takeover_waiting') {
    // Bring the real system overlay takeover card to the front: send Rurea
    // to the background, capture, then bring the acceptance app back.
    try { adb(['shell', 'input', 'keyevent', '3']); } catch {}
    await sleep(900);
    screenshot(name);
    try { adb(['shell', 'monkey', '-p', OWN, '-c', 'android.intent.category.LAUNCHER', '1']); } catch {}
    return;
  }
  screenshot(name);
  if (marker.name === 'takeover_handed_over') {
    // The fixture is on main now; bring Rurea back so its JS timers keep
    // running while the entry waits to hand the task back.
    try { adb(['shell', 'monkey', '-p', OWN, '-c', 'android.intent.category.LAUNCHER', '1']); } catch {}
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      let messages = [];
      try {
        messages = JSON.parse(body).messages ?? [];
      } catch {}
      const action = await nextAction(messages);
      console.log('[r17-stub] step -> ' + action.kind + ' ' + (action.name ?? action.text));
      sse(res, action);
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/report') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let parsed = null;
      try {
        parsed = JSON.parse(body);
        reports.push(parsed);
      } catch {
        reports.push({ raw: body });
      }
      console.log('[r17-stub] report received:', body.slice(0, 300));
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end('{"ok":true}');
      if (parsed?.kind === 'marker') {
        onMarker(parsed).catch((e) => console.log('[r17-stub] marker handling failed: ' + e.message));
      }
    });
    return;
  }
  if (req.method === 'GET' && req.url === '/report') {
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify(reports));
    return;
  }
  if (req.method === 'POST' && req.url === '/reset') {
    reports.length = 0;
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end('{"ok":true}');
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

ensureFixture();
server.listen(PORT, '127.0.0.1', () => {
  console.log('[r17-stub] R17 acceptance stub model on http://127.0.0.1:' + PORT + '/v1 serial=' + SERIAL + ' artifacts=' + ARTIFACTS);
});
