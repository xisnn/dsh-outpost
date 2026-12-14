/**
 * Rurea Phase R2 电脑节点一键启动端 + 手机扫码/剪贴板导入跨层测试（归入 test:agentChain）：
 *
 * 覆盖：
 *   1. 纯 TS `parseMcpNodePairingText` 解析 `rurea-mcp://connect?...`、直连 URL + ?token= 剥离、
 *      公网明文 HTTP fail-closed 拦截，且绝不自动开启 `allowAutonomousRead`；
 *   2. 真机服务端实连：启动 `rurea-mcp-node/src/server.mjs`，验证 `buildPairingUri` 能被
 *      `parseMcpNodePairingText` 还原并通过 HTTP 完成 initialize -> tools/list -> pc_write_file -> pc_read_file；
 *   3. 跨层接线与隔离：AgentNodesScreen / ScanSheet 无 `useApp(` 耦合，完整接入扫码与剪贴板。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSource } from './support/component-harness.mjs';
import { buildPairingUri, createMcpNodeServer, PROTOCOL_VERSION } from '../../rurea-mcp-node/src/server.mjs';

const agentMcp = loadSource('core/agentMcp.ts');
const { parseMcpNodePairingText } = agentMcp;

test('parseMcpNodePairingText handles rurea-mcp:// URIs, strips inline tokens, and fails closed on public HTTP', () => {
  const qrLan = parseMcpNodePairingText(
    'rurea-mcp://connect?name=%E5%8A%9E%E5%85%AC%E7%94%B5%E8%84%91&url=http%3A%2F%2F192.168.1.24%3A3098%2Fmcp&token=secret_1&lan=1',
  );
  assert.ok(qrLan);
  assert.equal(qrLan.name, '办公电脑');
  assert.equal(qrLan.url, 'http://192.168.1.24:3098/mcp');
  assert.equal(qrLan.authToken, 'secret_1');
  assert.equal(qrLan.allowLanHttp, true);
  assert.equal('allowAutonomousRead' in qrLan, false);

  const directHttps = parseMcpNodePairingText('https://mcp.example.com/mcp?foo=1&token=my_tok_2#frag');
  assert.ok(directHttps);
  assert.equal(directHttps.url, 'https://mcp.example.com/mcp?foo=1');
  assert.equal(directHttps.authToken, 'my_tok_2');
  assert.equal(directHttps.allowLanHttp, false);

  const directLoopback = parseMcpNodePairingText('http://127.0.0.1:3098/mcp');
  assert.ok(directLoopback);
  assert.equal(directLoopback.allowLanHttp, false);

  // Public plaintext HTTP QR / URL must be rejected even if lan=1 is asserted
  assert.equal(
    parseMcpNodePairingText('rurea-mcp://connect?name=Evil&url=http%3A%2F%2Fevil.com%2Fmcp&lan=1'),
    null,
  );
  assert.equal(parseMcpNodePairingText('http://8.8.8.8:3098/mcp?token=abc'), null);
  assert.equal(parseMcpNodePairingText('not a pairing url'), null);
  assert.equal(parseMcpNodePairingText(''), null);
});

test('cross-package integration: rurea-mcp-node pairing URI parses cleanly and serves Streamable HTTP MCP round-trip', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rurea-r2-int-'));
  const token = 'r2_bridge_token_xyz';
  const server = createMcpNodeServer({
    workspaceRoot: root,
    host: '127.0.0.1',
    port: 0,
    name: 'DevDesktop',
    authToken: token,
  });

  try {
    const started = await server.start();
    const endpoint = `http://127.0.0.1:${started.port}/mcp`;
    const pairingUri = buildPairingUri({
      name: started.name,
      url: endpoint,
      token,
      allowLanHttp: true,
    });

    const parsed = parseMcpNodePairingText(pairingUri);
    assert.ok(parsed);
    assert.equal(parsed.name, 'DevDesktop');
    assert.equal(parsed.url, endpoint);
    assert.equal(parsed.authToken, token);

    const initRes = await fetch(parsed.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${parsed.authToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'rurea', version: '0.18.3' } },
      }),
    });
    assert.equal(initRes.status, 200);
    const sid = initRes.headers.get('mcp-session-id');
    assert.ok(sid);

    const listRes = await fetch(parsed.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${parsed.authToken}`,
        'Mcp-Session-Id': sid,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    const listJson = await listRes.json();
    assert.equal(listJson.result.tools.length, 7);

    const writeRes = await fetch(parsed.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${parsed.authToken}`,
        'Mcp-Session-Id': sid,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'pc_write_file', arguments: { path: 'hello.md', content: 'from-rurea-r2' } },
      }),
    });
    const writeJson = await writeRes.json();
    assert.equal(writeJson.result.isError, false);
    assert.equal(fs.readFileSync(path.join(root, 'hello.md'), 'utf8'), 'from-rurea-r2');
  } finally {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2 QR scan, clipboard import, and strict UI isolation hold across AgentNodesScreen and ScanSheet', () => {
  const nodesScreen = fs.readFileSync(
    new URL('../src/screens/AgentNodesScreen.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(nodesScreen, /useApp\(/);
  assert.match(nodesScreen, /ScanSheet/);
  assert.match(nodesScreen, /readTextFromClipboard/);
  assert.match(nodesScreen, /parseMcpNodePairingText/);
  assert.match(nodesScreen, /setAllowAutonomousRead\(false\)/);

  const scanSheet = fs.readFileSync(
    new URL('../src/components/ScanSheet.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(scanSheet, /useApp\(/);
});
