import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildQrMatrix, renderTerminalQr } from '../src/qr.mjs';
import {
  buildPairingUri,
  createMcpNodeServer,
  detectLanAddresses,
  PROTOCOL_VERSION,
} from '../src/server.mjs';
import { WorkspaceGuard } from '../src/workspace.mjs';

function makeTempWorkspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rurea-mcp-node-'));
}

async function rpcPost(baseUrl, body, { token, sessionId, accept } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: accept ?? 'application/json, text/event-stream',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    sessionId: res.headers.get('mcp-session-id'),
    contentType: res.headers.get('content-type') || '',
    text,
    json: text && text.trim().startsWith('{') ? JSON.parse(text) : null,
  };
}

test('WorkspaceGuard blocks traversal, outside paths, .git writes, and symlinks', () => {
  const root = makeTempWorkspace();
  const outside = makeTempWorkspace();
  try {
    fs.writeFileSync(path.join(root, 'hello.txt'), 'ok', 'utf8');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'top-secret', 'utf8');

    const guard = new WorkspaceGuard(root);
    assert.equal(guard.resolveExisting('hello.txt'), fs.realpathSync(path.join(root, 'hello.txt')));
    assert.throws(() => guard.resolveExisting('../secret.txt'), /escapes workspace/);
    assert.throws(() => guard.resolveExisting(path.join(outside, 'secret.txt')), /absolute path/);
    assert.throws(() => guard.resolveWritable('.git/config'), /\.git is forbidden/);
    assert.throws(() => guard.resolveWritable('sub/.git/HEAD'), /\.git is forbidden/);

    // Test symlink escape if OS permits creating symlinks without elevation
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outside, path.join(root, 'escape-link'), 'junction');
      symlinkCreated = true;
    } catch {
      /* Windows without Developer Mode may forbid symlinks */
    }
    if (symlinkCreated) {
      assert.throws(() => guard.resolveExisting('escape-link/secret.txt'), /escapes workspace/);
      assert.throws(() => guard.resolveWritable('escape-link/pwn.txt'), /escapes workspace/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('health omits secrets, bearer auth rejects invalid tokens without echoing, and full MCP lifecycle works', async () => {
  const root = makeTempWorkspace();
  const token = 'rurea_test_secret_token_123456';
  const node = createMcpNodeServer({
    workspaceRoot: root,
    host: '127.0.0.1',
    port: 0,
    name: 'TestPC',
    authToken: token,
    readOnly: false,
  });

  try {
    const info = await node.start();
    const baseUrl = `http://127.0.0.1:${info.port}`;

    // 1. /health must never expose token or filesystem path
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthText = await healthRes.text();
    assert.equal(healthText.includes(token), false);
    assert.equal(healthText.includes(root), false);
    assert.equal(JSON.parse(healthText).protocolVersion, PROTOCOL_VERSION);

    // 2. Missing or bad bearer token -> 401 without echoing token
    const unauth = await rpcPost(baseUrl, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(unauth.status, 401);
    const wrong = await rpcPost(
      baseUrl,
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { token: 'wrong_token' },
    );
    assert.equal(wrong.status, 401);
    assert.equal(wrong.text.includes(token), false);

    // 3. initialize -> Mcp-Session-Id + notifications/initialized -> 202
    const init = await rpcPost(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'spec', version: '1' } },
      },
      { token },
    );
    assert.equal(init.status, 200);
    assert.ok(init.sessionId);
    assert.equal(init.json.result.protocolVersion, PROTOCOL_VERSION);

    const notif = await rpcPost(
      baseUrl,
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { token, sessionId: init.sessionId },
    );
    assert.equal(notif.status, 202);

    // 4. tools/list returns all 7 tools with accurate readOnlyHint / destructiveHint metadata
    const listRes = await rpcPost(
      baseUrl,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { token, sessionId: init.sessionId },
    );
    assert.equal(listRes.status, 200);
    const tools = listRes.json.result.tools;
    assert.equal(tools.length, 7);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    assert.equal(byName.pc_read_file.annotations.readOnlyHint, true);
    assert.equal(byName.pc_write_file.annotations.readOnlyHint, false);
    assert.equal(byName.pc_run_command.annotations.destructiveHint, true);

    // 5. Write -> List -> Read -> Search -> System Info -> Command with secret redaction
    const writeRes = await rpcPost(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'pc_write_file', arguments: { path: 'notes/demo.txt', content: 'alpha\nrurea-find-me\nomega' } },
      },
      { token, sessionId: init.sessionId },
    );
    assert.equal(writeRes.json.result.isError, false);
    assert.match(writeRes.json.result.content[0].text, /notes\/demo\.txt/);

    const readRes = await rpcPost(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'pc_read_file', arguments: { path: 'notes/demo.txt', startLine: 2, endLine: 2 } },
      },
      { token, sessionId: init.sessionId },
    );
    assert.equal(readRes.json.result.isError, false);
    assert.match(readRes.json.result.content[0].text, /2: rurea-find-me/);

    const searchRes = await rpcPost(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'pc_search_text', arguments: { query: 'find-me' } },
      },
      { token, sessionId: init.sessionId },
    );
    assert.equal(searchRes.json.result.isError, false);
    assert.match(searchRes.json.result.content[0].text, /notes\/demo\.txt:2:/);

    const sysRes = await rpcPost(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'pc_system_info', arguments: {} },
      },
      { token, sessionId: init.sessionId },
    );
    assert.equal(sysRes.json.result.isError, false);
    assert.match(sysRes.json.result.content[0].text, /"mode": "read-write"/);

    const cmdRes = await rpcPost(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'pc_run_command', arguments: { command: `node -e "console.log('leak:' + '${token}')"` } },
      },
      { token, sessionId: init.sessionId },
    );
    assert.equal(cmdRes.json.result.isError, false);
    const cmdText = cmdRes.json.result.content[0].text;
    assert.equal(cmdText.includes(token), false);
    assert.match(cmdText, /\[redacted\]/);

    // 6. SSE-only Accept wraps payload as event: message
    const sseRes = await rpcPost(
      baseUrl,
      { jsonrpc: '2.0', id: 8, method: 'ping', params: {} },
      { token, sessionId: init.sessionId, accept: 'text/event-stream' },
    );
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.contentType, /text\/event-stream/);
    assert.match(sseRes.text, /event: message\ndata: \{"jsonrpc":"2\.0","id":8,"result":\{\}\}/);

    // 7. Expired / unknown Mcp-Session-Id returns 404
    const expired = await rpcPost(
      baseUrl,
      { jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} },
      { token, sessionId: 'does-not-exist' },
    );
    assert.equal(expired.status, 404);
  } finally {
    await node.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('readOnly mode omits and blocks mutating tools', async () => {
  const root = makeTempWorkspace();
  const token = 'ro-token-987';
  const node = createMcpNodeServer({
    workspaceRoot: root,
    host: '127.0.0.1',
    port: 0,
    authToken: token,
    readOnly: true,
  });
  try {
    const info = await node.start();
    const baseUrl = `http://127.0.0.1:${info.port}`;
    const listRes = await rpcPost(baseUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { token });
    const names = listRes.json.result.tools.map((t) => t.name);
    assert.equal(names.length, 5);
    assert.equal(names.includes('pc_write_file'), false);
    assert.equal(names.includes('pc_run_command'), false);

    const blockedWrite = await rpcPost(
      baseUrl,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pc_write_file', arguments: { path: 'a.txt', content: 'x' } } },
      { token },
    );
    assert.equal(blockedWrite.json.result.isError, true);
    assert.match(blockedWrite.json.result.content[0].text, /read-only/i);

    const blockedCmd = await rpcPost(
      baseUrl,
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pc_run_command', arguments: { command: 'echo hi' } } },
      { token },
    );
    assert.equal(blockedCmd.json.result.isError, true);
  } finally {
    await node.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pairing URI builder, LAN detector, and terminal QR matrix work without DOM', () => {
  const ips = detectLanAddresses();
  assert.ok(Array.isArray(ips));
  const uri = buildPairingUri({
    name: '办公电脑',
    url: 'http://192.168.1.24:3098/mcp',
    token: 'tok_Abc-123_Xyz',
    allowLanHttp: true,
  });
  assert.match(uri, /^rurea-mcp:\/\/connect\?/);
  const matrix = buildQrMatrix(uri);
  assert.ok(Array.isArray(matrix) && matrix.length >= 21);
  const ascii = renderTerminalQr(uri);
  assert.ok(typeof ascii === 'string' && ascii.includes('\n'));
});

test('CLI entry launches server with --workspace and --token and serves /health', async () => {
  const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const root = makeTempWorkspace();
  const child = spawn(
    process.execPath,
    [cliPath, '--workspace', root, '--host', '127.0.0.1', '--port', '0', '--token', 'cli-smoke-tok', '--usb', '--no-qr'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let stdout = '';
  let stderr = '';
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`CLI startup timed out.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }, 10000);

      const onData = () => {
        if (stdout.includes('rurea-mcp://connect?') && stdout.includes('按 Ctrl+C 停止服务')) {
          clearTimeout(timer);
          cleanup();
          resolve();
        }
      };
      const onOut = (chunk) => {
        stdout += chunk.toString('utf8');
        onData();
      };
      const onErr = (chunk) => {
        stderr += chunk.toString('utf8');
      };
      const onExit = (code, signal) => {
        clearTimeout(timer);
        cleanup();
        reject(new Error(`CLI exited early (${code}/${signal}).\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      };
      const cleanup = () => {
        child.stdout.off('data', onOut);
        child.stderr.off('data', onErr);
        child.off('exit', onExit);
      };

      child.stdout.on('data', onOut);
      child.stderr.on('data', onErr);
      child.once('exit', onExit);
    });

    assert.ok(stdout.includes('token=cli-smoke-tok'), `Expected token in banner:\n${stdout}`);
    const match = stdout.match(/USB 地址\s*:\s*http:\/\/127\.0\.0\.1:(\d+)\/mcp/);
    assert.ok(match, `Expected USB URL with bound port in stdout:\n${stdout}`);

    const healthRes = await fetch(`http://127.0.0.1:${match[1]}/health`);
    assert.equal(healthRes.status, 200);
    const json = await healthRes.json();
    assert.equal(json.ok, true);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
    await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 2000))]);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
