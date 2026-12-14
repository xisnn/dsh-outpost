/**
 * Rurea Phase R1 电脑协同 / 标准 MCP 客户端与节点管理回归测试（归入 test:agentChain）：
 *
 * 覆盖：
 *   1. 纯逻辑（src/core/agentMcp.ts & src/core/agentUi.ts）：
 *      - mcpEndpointAllowed URL 安全边界（HTTPS / 回环 HTTP / LAN opt-in / 公网 HTTP 拦截 / userinfo 拦截）；
 *      - parseMcpQualifiedToolName、describeAgentTool('mcp__*')、summarizeApprovalAction 与 summarizeMcpNodes；
 *   2. 跨层接线与安全契约：
 *      - AgentMcpStore Android Keystore 加密存储与 host 变更丢弃旧 Token；
 *      - AgentRuntime 仅在云端运行挂载远端 MCP 工具、stop 取消在途请求、事件脱敏、snapshot 暴露 remoteMcp；
 *      - AgentModule testMcpNode 运行在后台 probeExecutor；AgentOverlayController 识别 mcp__ 工具；
 *      - AgentNodesScreen 无 useApp() 耦合，RureaApp/App 注册 'AgentNodes'，AgentButlerScreen 底部保留 insets.bottom 安全边距。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadSource } from './support/component-harness.mjs';

const agentMcp = loadSource('core/agentMcp.ts');
const agentUi = loadSource('core/agentUi.ts');
const {
  MCP_NODE_PRESETS,
  mcpEndpointAllowed,
  parseMcpQualifiedToolName,
  summarizeMcpNodes,
} = agentMcp;
const { describeAgentTool, summarizeApprovalAction } = agentUi;

test('mcpEndpointAllowed enforces HTTPS and opt-in private LAN HTTP fail-closed policy', () => {
  assert.equal(MCP_NODE_PRESETS.length, 3);
  assert.equal(mcpEndpointAllowed('https://mcp.example.com/mcp', false).ok, true);
  assert.equal(mcpEndpointAllowed('http://127.0.0.1:8787/mcp', false).ok, true);
  assert.equal(mcpEndpointAllowed('http://localhost:3095/mcp', false).ok, true);
  assert.equal(mcpEndpointAllowed('http://[::1]:3095/mcp', false).ok, true);

  // Private LAN / Tailscale / mDNS HTTP rejected without explicit opt-in
  assert.equal(mcpEndpointAllowed('http://192.168.1.24:3095/mcp', false).ok, false);
  assert.equal(mcpEndpointAllowed('http://100.64.5.6:3095/mcp', false).ok, false);
  assert.equal(mcpEndpointAllowed('http://workstation.local:3095/mcp', false).ok, false);

  // Allowed once allowLanHttp === true
  assert.equal(mcpEndpointAllowed('http://192.168.1.24:3095/mcp', true).ok, true);
  assert.equal(mcpEndpointAllowed('http://10.0.0.12:3095/mcp', true).ok, true);
  assert.equal(mcpEndpointAllowed('http://172.16.8.1:3095/mcp', true).ok, true);
  assert.equal(mcpEndpointAllowed('http://100.64.5.6:3095/mcp', true).ok, true);
  assert.equal(mcpEndpointAllowed('http://169.254.1.2:3095/mcp', true).ok, true);
  assert.equal(mcpEndpointAllowed('http://workstation.local:3095/mcp', true).ok, true);

  // Public HTTP, userinfo credentials, and non-HTTP schemes always blocked
  assert.equal(mcpEndpointAllowed('http://8.8.8.8:8080/mcp', true).ok, false);
  assert.equal(mcpEndpointAllowed('http://evil.com/mcp', true).ok, false);
  assert.equal(mcpEndpointAllowed('https://user:pass@mcp.example.com/mcp', true).ok, false);
  assert.equal(mcpEndpointAllowed('ws://192.168.1.24:8080/mcp', true).ok, false);
  assert.equal(mcpEndpointAllowed('', true).ok, false);
});

test('parseMcpQualifiedToolName, describeAgentTool, summarizeApprovalAction, and summarizeMcpNodes handle remote MCP tools', () => {
  const parsed = parseMcpQualifiedToolName('mcp__pc_a1b2__git_status');
  assert.equal(parsed?.nodeTag, 'pc_a1b2');
  assert.equal(parsed?.remoteTool, 'git_status');
  assert.equal(parseMcpQualifiedToolName('phone_tap'), null);

  const meta = describeAgentTool('mcp__pc_a1b2__git_status');
  assert.equal(meta.category, 'remote');
  assert.equal(meta.icon, '⌁');
  assert.match(meta.title, /远端.*git_status/);

  const approval = summarizeApprovalAction({
    toolName: 'mcp__pc_a1b2__run_command',
    risk: 'dangerous',
    arguments: { command: 'git status', cwd: 'E:/work/dsBot' },
  });
  assert.equal(approval.toolTitle, '远端 · run_command');
  assert.equal(approval.riskTone, 'danger');
  assert.equal(approval.previewArgs[0].label, '执行命令');

  const summary = summarizeMcpNodes([
    {
      id: 'n1',
      name: 'Workstation',
      url: 'http://192.168.1.20:3095/mcp',
      enabled: true,
      allowLanHttp: true,
      allowAutonomousRead: false,
      hasAuthToken: true,
      serverName: 'ds-bot-mcp',
      serverVersion: '1.0',
      protocolVersion: '2025-03-26',
      lastStatus: 'online',
      lastError: null,
      lastLatencyMs: 18,
      lastSyncedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      tools: [
        {
          name: 'git_status',
          qualifiedName: 'mcp__workstation_ab12__git_status',
          description: 'status',
          risk: 'write',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        {
          name: 'edit_file',
          qualifiedName: 'mcp__workstation_ab12__edit_file',
          description: 'edit',
          risk: 'write',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      ],
    },
    {
      id: 'n2',
      name: 'DisabledPC',
      url: 'https://disabled.example.com/mcp',
      enabled: false,
      allowLanHttp: false,
      allowAutonomousRead: false,
      hasAuthToken: false,
      serverName: null,
      serverVersion: null,
      protocolVersion: null,
      lastStatus: 'idle',
      lastError: null,
      lastLatencyMs: null,
      lastSyncedAt: null,
      createdAt: 1000,
      updatedAt: 1000,
      tools: [
        {
          name: 'ignored',
          qualifiedName: 'mcp__disabledpc_0000__ignored',
          description: 'ignored',
          risk: 'write',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      ],
    },
  ]);
  assert.equal(summary.totalNodes, 2);
  assert.equal(summary.enabledNodes, 1);
  assert.equal(summary.onlineNodes, 1);
  assert.equal(summary.activeToolCount, 2);
  assert.equal(summary.ready, true);
  assert.equal(summary.badgeText, 'MCP · 2');
});

test('R1 native Keystore store, runtime injection, bridge, overlay, and CDS screen isolation hold across layers', () => {
  const mcpStore = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentMcpStore.kt', import.meta.url),
    'utf8',
  );
  assert.match(mcpStore, /dsh\.agent\.mcp\.key\.v1/);
  assert.match(mcpStore, /sameEndpoint = prev != null && prev.url == cleanUrl/);
  assert.match(mcpStore, /if \(sameEndpoint\) credentials\(prev!!\) else Credentials\(\)/);
  assert.match(mcpStore, /hasAuthToken/);
  assert.doesNotMatch(mcpStore, /\.put\("authToken"/);

  const runtime = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt', import.meta.url),
    'utf8',
  );
  assert.match(runtime, /includeRemoteMcp:\s*Boolean\s*=\s*false/);
  assert.match(runtime, /activeMcpClients\.forEach\s*\{\s*runCatching\s*\{\s*it\.cancelInFlight\(\)\s*\}\s*\}/);
  assert.match(runtime, /activeRedactionTokens/);
  assert.match(runtime, /\.put\("remoteMcp",\s*mcpStore\.summaryJson\(\)\)/);

  const moduleSrc = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentModule.kt', import.meta.url),
    'utf8',
  );
  assert.match(moduleSrc, /fun testMcpNode\(/);
  assert.match(moduleSrc, /probeExecutor\.execute/);

  const overlay = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentOverlayController.kt', import.meta.url),
    'utf8',
  );
  assert.match(overlay, /startsWith\("mcp__"\)/);

  const nodesScreen = fs.readFileSync(
    new URL('../src/screens/AgentNodesScreen.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(nodesScreen, /useApp\(/);

  const butlerScreen = fs.readFileSync(
    new URL('../src/screens/AgentButlerScreen.tsx', import.meta.url),
    'utf8',
  );
  const settingsScreen = fs.readFileSync(
    new URL('../src/screens/AgentSettingsScreen.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(butlerScreen, /useApp\(/);
  assert.match(butlerScreen, /insets\.bottom/);
  assert.match(settingsScreen, /nav\.push\('AgentNodes'\)/);

  const rureaApp = fs.readFileSync(new URL('../src/rurea/RureaApp.tsx', import.meta.url), 'utf8');
  assert.match(rureaApp, /case 'AgentNodes':/);

  const appTsx = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(appTsx, /case 'AgentNodes':/);
});


test('service directory offers editable templates, protected headers, discovery and a reachable call log', () => {
  const source = name => fs.readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
  const directory = source('screens/AgentNodesScreen.tsx');
  for (const field of ['技术文档检索', '本机工作区', '自定义请求头 JSON', 'headersJson.trim() || null', 'testMcpNode', 'setMcpNodeEnabled', "nav.push('McpCallLog')"]) assert.ok(directory.includes(field), field);
  assert.match(directory, /value=\{headersJson\} onChangeText=\{setHeadersJson\} secureTextEntry/);
  for (const shell of ['App.tsx','rurea/RureaApp.tsx']) assert.match(source(shell), /case 'McpCallLog':/);
});

test('MCP log renders native outcomes and never renders transport payloads', async () => {
  const { componentHarness } = await import('./support/component-harness.mjs');
  const entries = ['OK','DENIED','ERROR'].map((status, index) => ({time:index + 1, service:'阅读目录', tool:'mcp__reader__index', status, durationMs:32, body:'hidden-body'}));
  const page = componentHarness('screens/McpCallLogScreen.tsx', 'McpCallLogScreen', {active:true}, {
    '../core/agent': {agentClient:{listMcpCalls:async () => entries}}, '../components/Header': {Header:'Header'},
    '../components/MotionPressable': {MotionPressable:'Pressable'},
  });
  page.effects.forEach(effect => effect());
  await new Promise(resolve => setImmediate(resolve));
  page.render();
  for (const label of ['成功','已拒绝','失败','mcp__reader__index']) assert.ok(page.text().includes(label));
  assert.ok(!page.text().includes('hidden-body'));
});
