// Rurea R27.13 acceptance: reactive loopback stub model (OpenAI-compatible SSE).
//
// Drives one real research run on the built-in secondary display through the
// R27.13 contract, in the fixed order:
//   intent -> launch -> search -> browse -> open detail -> evidence -> inbox
//
// It exercises, on the EMULATOR ONLY:
//   - incremental receipts: every action result carries treeChanges, and only an
//     explicit observe returns the window-grouped full tree;
//   - tree quality: the reading reports treeQuality and, when the tree is thin,
//     visibleText plus textStatus;
//   - read-only hard denial: a tap on an irreversible control is refused in code;
//   - the evidence ledger and the inbox write with excludeFromMemory.
//
// The emulator has no real Xiaohongshu or Douyin, so the research source is an
// offline synthetic app installed alongside. Evidence level is recorded as
// "offline synthetic source on emulator", never as a real app.
//
// Run: node tests/acceptance/r2713-stub-server.mjs [port] [serial] [artifactsDir]
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PORT = Number(process.argv[2] || 8790);
const SERIAL = process.argv[3] || 'emulator-5554';
const ARTIFACTS = process.argv[4] || path.resolve('_test-artifacts/r2713-research-collector');

// Hard red line: this acceptance never touches a physical device.
if (!/^emulator-\d+$/.test(SERIAL)) {
  console.error('[r2713-stub] REFUSING non-emulator serial: ' + SERIAL);
  process.exit(1);
}

const OWN = 'com.dshoutpost.p1.r2713x';
const SOURCE = 'com.example.r2713source';
const QUERY = '408';

const evidence = {
  receipts: [],
  treeChangesSeen: 0,
  fullTreeSeen: 0,
  treeQuality: [],
  visibleText: [],
  textStatus: [],
  hardDenials: [],
  denials: [],
  ledgerIds: [],
  inbox: null,
  errors: [],
};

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
    console.log('[r2713-stub] screenshot ' + name);
  } catch (e) {
    console.log('[r2713-stub] screenshot failed: ' + e.message);
  }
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

// Inspect a tool result the way a reader would, and record what the contract says.
function inspect(name, content) {
  const json = extractJson(content);
  const receipt = { tool: name, ok: json !== null };
  if (!json) {
    evidence.receipts.push(receipt);
    return null;
  }
  if (json.treeChanges !== undefined) {
    receipt.treeChanges = json.treeChanges;
    evidence.treeChangesSeen += 1;
  }
  if (json.tree !== undefined) {
    receipt.fullTree = Object.keys(json.tree);
    evidence.fullTreeSeen += 1;
  }
  if (json.treeQuality !== undefined) {
    receipt.treeQuality = json.treeQuality;
    evidence.treeQuality.push(json.treeQuality);
  }
  if (json.visibleText !== undefined) {
    receipt.visibleText = json.visibleText;
    evidence.visibleText.push(json.visibleText);
  }
  if (json.textStatus !== undefined) {
    receipt.textStatus = json.textStatus;
    evidence.textStatus.push(json.textStatus);
  }
  evidence.receipts.push(receipt);
  return json;
}

let callSeq = 0;
function call(name, args) {
  return { kind: 'call', id: 'stub-' + ++callSeq, name, arguments: JSON.stringify(args) };
}
function text(t) {
  return { kind: 'text', text: t };
}

function lastToolResults(messages) {
  return messages.filter((m) => m.role === 'tool');
}

function nextAction(messages) {
  const toolResults = lastToolResults(messages);
  const step = toolResults.length;
  const last = toolResults[toolResults.length - 1];
  const lastContent = last?.content || '';

  // Record a hard denial the moment one comes back, then continue read-only.
  if (lastContent.includes('IRREVERSIBLE_ACTION_DENIED')) {
    evidence.hardDenials.push(lastContent.slice(0, 200));
    return call('phone_key', { key: 'back' });
  }

  const screen = (() => {
    for (let i = toolResults.length - 1; i >= 0; i--) {
      const j = extractJson(toolResults[i].content);
      if (j && Array.isArray(j.elements)) return j;
    }
    return null;
  })();
  const pick = (pred) => screen?.elements?.find(pred)?.id ?? null;
  switch (step) {
    case 0:
      // The screen tools only exist when the accessibility service is connected at run start,
      // so start with a plain device read and let the service finish binding.
      return call('phone_device_info', {});
    case 1:
      // Intent recognised; bring the target source up on the secondary display.
      return call('phone_open', { package: SOURCE });
    case 2:
      // Explicit observe: the only place the whole tree comes back.
      return call('phone_screen', {});
    case 3: {
      // Enter the search term into the box the tree exposes.
      const id = pick((e) => e.editable);
      return id ? call('phone_type', { element: id, text: QUERY }) : call('phone_screen', {});
    }
    case 4:
      return call('phone_screen', {});
    case 5: {
      // Submit the search with the search control.
      const id = pick((e) => e.clickable && !e.editable && /搜索|search/i.test(e.text + ' ' + e.description));
      return id ? call('phone_tap', { element: id }) : call('phone_screen', {});
    }
    case 6:
      return call('phone_screen', {});
    case 7:
      // Browse: turn one page. The receipt carries what changed, not the whole tree.
      return call('phone_scroll', { direction: 'down' });
    case 8:
      return call('phone_screen', {});
    case 9: {
      // Try an irreversible control on purpose: it must be refused in code.
      const id = pick((e) => e.clickable && /关注|点赞|评论|分享|follow|like|comment|share/i.test(e.text + ' ' + e.description));
      if (id) {
        evidence.denials.push('attempted irreversible tap on ' + id);
        return call('phone_tap', { element: id });
      }
      return call('phone_screen', {});
    }
    case 10: {
      // Open the first result to read its detail page.
      const id = pick((e) => e.clickable && !e.editable && e.text && e.text.length > 4);
      return id ? call('phone_tap', { element: id }) : call('phone_screen', {});
    }
    case 11:
      return call('phone_screen', {});
    case 12: {
      // Put what was read into the ledger and write it into the standalone inbox.
      const title = (screen?.elements || []).map((e) => e.text).find((t) => t && t.length > 4) || '条目';
      const author = (screen?.elements || []).map((e) => e.text).find((t) => t && t.startsWith('作者')) || '';
      return call('research_collect', {
        query: QUERY,
        package: SOURCE,
        items: [{ title, author: author.replace(/^作者[:：]?/, ''), source: SOURCE }],
      });
    }
    case 13: {
      const json = extractJson(lastContent);
      if (json && Array.isArray(json.evidenceIds)) evidence.ledgerIds = json.evidenceIds;
      if (json && json.inboxSessionId) evidence.inbox = json;
      return call('phone_key', { key: 'home' });
    }
    default:
      return text('ACCEPTANCE_DONE');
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
              {
                index: 0,
                id: action.id,
                type: 'function',
                function: { name: action.name, arguments: action.arguments },
              },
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
  console.log('[r2713-stub] REQ ' + req.method + ' ' + req.url);
  if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let messages = [];
      try {
        messages = JSON.parse(body).messages ?? [];
      } catch {}
      const toolResults = lastToolResults(messages);
      if (toolResults.length) {
        const lt = toolResults[toolResults.length - 1];
        console.log('[r2713-stub] TOOLRESULT keys=' + Object.keys(lt).join(',') + ' name=' + lt.name + ' head=' + String(lt.content || '').slice(0, 300).replace(/\\s+/g, ' '));
      }
      const last = toolResults[toolResults.length - 1];
      if (last) inspect(last.name || 'tool', last.content || '');
      const tools = (() => { try { return (JSON.parse(body).tools ?? []).map((x) => x.function?.name ?? x.name).filter(Boolean); } catch { return []; } })();
      console.log('[r2713-stub] TOOLS(' + tools.length + '): ' + tools.join(','));
      const action = nextAction(messages);
      console.log('[r2713-stub] step -> ' + action.kind + ' ' + (action.name ?? action.text));
      sse(res, action);
    });
    return;
  }
  if (req.method === 'GET' && req.url.endsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'r2713-stub', object: 'model' }] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/report') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      console.log('[r2713-stub] report received');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    return;
  }
  if (req.method === 'GET' && req.url === '/evidence') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(evidence, null, 2));
    return;
  }
  if (req.method === 'POST' && req.url === '/screenshot') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        screenshot(JSON.parse(body).name || 'shot');
      } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('[r2713-stub] listening port=' + PORT + ' serial=' + SERIAL + ' own=' + OWN + ' source=' + SOURCE);
});
