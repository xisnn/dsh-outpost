// Loopback-only R18 model stub and emulator evidence collector.
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PORT = Number(process.argv[2] || 8787);
const SERIAL = process.argv[3] || 'emulator-5554';
const ARTIFACTS = process.argv[4] || path.resolve('_test-artifacts/r18-repair-access-polish');
// Hard red line: this acceptance never touches a physical device.
if (SERIAL !== 'emulator-5554') {
  console.error('[r18-stub] REFUSING non-emulator serial: ' + SERIAL);
  process.exit(1);
}
const FIXTURE = 'com.example.rurea.r18fixture';
const OWN = 'com.dshoutpost.p1.p6next';
const THIRD = 'com.example.rurea.r18fixture/.MockAccessibilityService';
const OWN_SERVICE = OWN + '/com.dshpocket.agent.OutpostAccessibilityService';
const originalRotation = adb(['shell', 'settings', 'get', 'system', 'user_rotation']).trim();
const originalAuto = adb(['shell', 'settings', 'get', 'system', 'accelerometer_rotation']).trim();
let originalMode;
let rawMode;
let originalRaw;
let audioTask;
let preserved;
let attemptsBefore;
let attemptsAfter;
const reports = [];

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
    console.log('[r18-stub] screenshot ' + name);
  } catch (error) {
    throw new Error('Failed to capture ' + name, { cause: error });
  }
}

function ensureFixture() {
  // The overlay takeover card needs SYSTEM_ALERT_WINDOW on the isolated app.
  try { adb(['shell', 'appops', 'set', OWN, 'SYSTEM_ALERT_WINDOW', 'allow']); } catch {}
  if (!adb(['shell', 'pm', 'path', FIXTURE]).includes('package:')) throw new Error('R18 fixture missing');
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
  return { kind: 'call', id: 'r18-' + (++callSeq), name, arguments: JSON.stringify(args) };
}
function text(t) {
  return { kind: 'text', text: t };
}

async function nextAction(messages) {
  // Detect the CURRENT run from the latest user message only: the thread
  // history keeps earlier goals, which must not hijack run selection.
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const goalText = typeof lastUser?.content === 'string' ? lastUser.content : '';
  const step = messages.filter(m => m.role === 'tool').length;
  if (goalText.includes('blocked')) {
    switch (step) {
      case 0: return call('phone_open', { package: FIXTURE });
      case 1: return call('phone_screen', {});
      case 2: return call('phone_screen', {});
      case 3: return call('phone_open', { package: 'com.google.android.deskclock' });
      case 4: return call('phone_screen', {});
      default: return text('ACCEPTANCE_DONE');
    }
  }
  if (goalText.includes('audio handover')) {
    const results = messages.filter(message => message.role === 'tool');
    const calls = messages.flatMap(message => message.tool_calls ?? []);
    const nameFor = result => calls.find(call => call.id === result.tool_call_id)?.function?.name;
    if (!results.length) return call('phone_open', { package: FIXTURE });
    // Exercise scrolling on the confirmed non-scrollable fixture, before handover invalidates element IDs.
    // Refresh only transient/stale observations; a denial or failed gesture remains in the evidence.
    const scrolls = results.filter(result => nameFor(result) === 'phone_scroll');
    const last = results.at(-1);
    if (!scrolls.length && nameFor(last) === 'phone_open') return call('phone_screen', {});
    if (!scrolls.length && nameFor(last) === 'phone_screen' && !String(last.content).includes(FIXTURE) && step < 5) return call('phone_screen', {});
    if (!scrolls.length) return call('phone_scroll', { direction: 'down' });
    if (!results.some(result => nameFor(result) === 'phone_handoff')) return call('phone_handoff', { reason: '需要登录验证，请接管' });
    // The model resumes concurrently with hand-back. Hold the final response until
    // the host has sampled the intermediate app-op, before finally restores it.
    for (let i = 0; i < 60 && !reports.some(item => item.name === 'audio_back_muted'); i++) await sleep(200);
    return text('ACCEPTANCE_DONE');
  }
  return text('UNEXPECTED_GOAL');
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

function mode() {
  const raw = adb(['shell', 'appops', 'get', FIXTURE, 'PLAY_AUDIO']).trim();
  rawMode = raw;
  if (raw.startsWith('No operations.')) return 'PLAY_AUDIO: ' + (raw.match(/Default mode:\s*(\w+)/)?.[1] ?? 'allow');
  const match = raw.match(/PLAY_AUDIO:\s*(\w+)/);
  if (!match) throw new Error('Unexpected appops response: ' + raw);
  return 'PLAY_AUDIO: ' + match[1];
}
function services() {
  return adb(['shell', 'settings', 'get', 'secure', 'enabled_accessibility_services']).trim().split(':').filter(s => s && s !== 'null');
}
function setServices(list) {
  adb(['shell', 'settings', 'put', 'secure', 'enabled_accessibility_services', list.join(':')]);
}
function restoreRotation() {
  for (const [key, value] of [['user_rotation', originalRotation], ['accelerometer_rotation', originalAuto]]) {
    adb(['shell', 'settings', ...(value === 'null' ? ['delete', 'system', key] : ['put', 'system', key, value])]);
  }
}
async function onMarker(marker) {
  const evidence = (name, fields) => reports.push({ kind: 'evidence', name, ...fields });
  switch (marker.name) {
    case 'repair_off_ready':
      attemptsBefore = marker.attempts;
      preserved = [...new Set([...services(), THIRD])];
      setServices(preserved);
      break;
    case 'repair_off_checked': {
      const after = services();
      evidence('repair_disabled_no_write', { preserved: JSON.stringify(after) === JSON.stringify(preserved),
        stayedDisconnected: marker.detached === true && !marker.connected && marker.attempts === attemptsBefore,
        before: preserved, after, attemptsBefore, attemptsAfter: marker.attempts });
      screenshot('01-repair-off-preserved');
      break;
    }
    case 'repair_on': {
      attemptsAfter = marker.attempts;
      const after = services();
      evidence('repair_enabled', { restored: marker.connected && marker.backend === 'builtin' && after.includes(OWN_SERVICE) &&
        attemptsAfter > attemptsBefore && attemptsAfter - attemptsBefore <= 2,
        thirdPreserved: JSON.stringify(after) === JSON.stringify(preserved), after, attemptsBefore, attemptsAfter, backend: marker.backend });
      screenshot('02-repair-on-third-preserved');
      break;
    }
    case 'interrupt_binding': {
      const child = spawn('adb', ['-s', SERIAL, 'shell', 'am', 'instrument', '-w', FIXTURE + '/.BindingInterruption'], { windowsHide: true, stdio: 'ignore' });
      child.once('error', error => console.error('[r18-stub] instrumentation', error));
      break;
    }
    case 'framework_rebound': {
      const after = services();
      evidence('framework_recovery', { ...marker, kind: 'evidence', name: 'framework_recovery', after,
        verified: marker.sawDisconnect && marker.exhausted && marker.connected && marker.attempts - attemptsAfter === 2 &&
          JSON.stringify(after) === JSON.stringify(preserved) });
      attemptsAfter = marker.attempts;
      break;
    }
    case 'revoke_grant':
      setServices(services().filter(s => s !== OWN_SERVICE));
      break;
    case 'revoked_checked': {
      const after = services();
      evidence('system_confirmation', { needed: !marker.connected && !after.includes(OWN_SERVICE) && marker.status === 'USER_CONFIRMATION' &&
        marker.attempts === attemptsAfter && JSON.stringify(after) === JSON.stringify(preserved.filter(s => s !== OWN_SERVICE)), after, status: marker.status });
      screenshot('02b-android-confirmation');
      break;
    }
    case 'resume_fixture_authorization':
      if (!services().includes(OWN_SERVICE)) setServices([...services(), OWN_SERVICE]);
      break;
    case 'audio_muted': {
      const output = mode();
      audioTask = marker.taskId;
      evidence('audio_muted', { ignored: output.includes('PLAY_AUDIO: ignore') && marker.packageName === FIXTURE && audioTask > 0 && marker.displayId === marker.secondary && marker.secondary > 0, output, raw: rawMode, originalMode, originalRaw, ...marker, kind: 'evidence' });
      screenshot('03-fixture-muted');
      break;
    }
    case 'takeover_handed_over': {
      const output = mode();
      evidence('audio_main_restored', { restored: output === originalMode && marker.taskId === audioTask && marker.packageName === FIXTURE && marker.displayId === 0, output, raw: rawMode });
      screenshot('04-fixture-on-main');
      adb(['shell', 'am', 'start', '-W', '--display', '0', '-n', OWN + '/com.dshpocket.SplashActivity']);
      // The real UI sends hand-back after the user returns to Rurea. The launcher
      // splash or an unrelated permission prompt can still own the main window.
      const deadline = Date.now() + 30000;
      let focused = false;
      do {
        focused = adb(['shell', 'dumpsys', 'window', 'displays']).split('\n').some(line =>
          line.includes('mCurrentFocus=') && line.includes(OWN + '/com.dshpocket.MainActivity'));
        if (!focused) await sleep(250);
      } while (!focused && Date.now() < deadline);
      evidence('handback_ui_ready', { focused });
      if (!focused) throw new Error('Rurea did not regain main-window focus before hand-back');
      break;
    }
    case 'takeover_handed_back': {
      const output = mode();
      evidence('audio_back_muted', { ignored: output.includes('PLAY_AUDIO: ignore') && marker.taskId === audioTask && marker.packageName === FIXTURE && marker.displayId === marker.secondary && marker.secondary > 0, output, raw: rawMode });
      screenshot('05-fixture-back-on-secondary');
      break;
    }
    case 'audio_finished': {
      const output = mode();
      evidence('audio_final_restored', { restored: output === originalMode, output, raw: rawMode, ledger: marker.ledger });
      screenshot('06-ledger-restored');
      break;
    }
    case 'before_cold_start':
      evidence('cold_pending', { output: mode(), ledger: marker.ledger.result });
      break;
    case 'cold_start':
      evidence('cold_restored', { output: mode(), originalMode, ledger: marker.ledger });
      break;
    case 'rotate_main':
      adb(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0']);
      adb(['shell', 'settings', 'put', 'system', 'user_rotation', '1']);
      break;
    case 'landscape_preview': {
      try {
        const frame = Buffer.from(marker.frame || '', 'base64');
        if (frame.length > 24 && frame.toString('ascii', 1, 4) === 'PNG') {
          writeFileSync(path.join(ARTIFACTS, '07-landscape-frame.png'), frame);
          evidence('landscape_frame', { width: frame.readUInt32BE(16), height: frame.readUInt32BE(20) });
        }
        // Keep the virtual surface landscape and show the full production preview on the phone.
        restoreRotation();
        adb(['shell', 'monkey', '-p', OWN, '-c', 'android.intent.category.LAUNCHER', '1']);
        await sleep(3000);
        screenshot('08-landscape-preview');
      } finally { restoreRotation(); }
      break;
    }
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
      console.log('[r18-stub] step -> ' + action.kind + ' ' + (action.name ?? action.text));
      sse(res, action);
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/report') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      let parsed = null;
      try {
        parsed = JSON.parse(body);
        const { frame, ...metadata } = parsed;
        reports.push(metadata);
      } catch {
        reports.push({ raw: body });
      }
      console.log('[r18-stub] report received:', body.slice(0, 300));
      try {
        if (parsed?.kind === 'marker') await onMarker(parsed);
        res.writeHead(200, { Connection: 'close' });
        res.end('ok');
      } catch (error) {
        res.writeHead(500);
        res.end(String(error));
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
originalMode = mode();
originalRaw = rawMode;
server.listen(PORT, '127.0.0.1', () => {
  console.log('[r18-stub] R18 acceptance stub model on http://127.0.0.1:' + PORT + '/v1 serial=' + SERIAL + ' artifacts=' + ARTIFACTS);
});
