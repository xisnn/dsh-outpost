/**
 * Rurea × CDS 产品级 UI 与连通测试回归用例（归入 test:agentChain）：
 *
 * 覆盖：
 *   1. 纯逻辑（src/core/agentUi.ts）：
 *      - 9 个模型服务商预设均严格使用 HTTPS（除 custom），推荐模型列表一致；
 *      - detectProviderPreset 精确识别与自定义地址回退；
 *      - 11 个原生工具中文视觉元信息、审批动作摘要、执行时间线摘要、模型徽标；
 *   2. CDS UI 组件（AgentApprovalCard / AgentExecutionTimeline / AgentWelcomeCanvas）：
 *      - 审批卡默认折叠 JSON 参数/摘要、展开审阅、过期禁用、三主题色板兼容；
 *      - 执行时间线运行中/完成态折叠切换、无障碍错误恢复快捷入口；
 *      - 首页欢迎画布未配置 3 步上手引导 vs 已配置就绪状态与示例任务；
 *   3. 跨层接线与安全边界：
 *      - AgentSettingsStore.resolveProbeConfig（同域名边界校验）与 AgentModule.testModelConnection；
 *      - RureaApp 暖白默认 + ThemeHydrator 持久化回填；
 *      - 全部 Rurea 页面与新建组件均保持无 dsh AppContext 耦合。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const tokens = loadSource('design/tokens.ts');
const agentUi = loadSource('core/agentUi.ts');
const {
  AGENT_TOOL_META,
  MODEL_PROVIDER_PRESETS,
  RUREA_STARTER_PROMPTS,
  describeAgentTool,
  detectProviderPreset,
  formatModelBadge,
  summarizeApprovalAction,
  summarizeTimelineSteps,
} = agentUi;

test('MODEL_PROVIDER_PRESETS enforce HTTPS and resolve accurately via detectProviderPreset', () => {
  assert.equal(MODEL_PROVIDER_PRESETS.length, 9);
  for (const preset of MODEL_PROVIDER_PRESETS) {
    if (preset.id === 'custom') {
      assert.equal(preset.baseUrl, '');
      continue;
    }
    assert.ok(preset.baseUrl.startsWith('https://'), `${preset.id} baseUrl must be HTTPS`);
    assert.ok(preset.models.includes(preset.defaultModel), `${preset.id} defaultModel missing from models`);
  }

  assert.equal(detectProviderPreset('OPENAI_COMPAT', 'https://api.deepseek.com/v1/'), 'deepseek');
  assert.equal(detectProviderPreset('OPENAI_RESPONSES', 'https://api.openai.com/v1'), 'openai');
  assert.equal(detectProviderPreset('ANTHROPIC', 'https://api.anthropic.com'), 'anthropic');
  assert.equal(detectProviderPreset('GEMINI', 'https://generativelanguage.googleapis.com'), 'gemini');
  assert.equal(detectProviderPreset('OPENAI_COMPAT', 'https://dashscope.aliyuncs.com/compatible-mode/v1'), 'qwen');
  assert.equal(detectProviderPreset('OPENAI_COMPAT', 'https://open.bigmodel.cn/api/paas/v4'), 'zhipu');
  assert.equal(detectProviderPreset('OPENAI_COMPAT', 'https://api.siliconflow.cn/v1'), 'siliconflow');
  assert.equal(detectProviderPreset('OPENAI_COMPAT', 'https://openrouter.ai/api/v1'), 'openrouter');
  assert.equal(detectProviderPreset('OPENAI_COMPAT', 'https://relay.example.com/v1'), 'custom');
  assert.equal(detectProviderPreset('OPENAI_COMPAT', ''), 'custom');
});

test('describeAgentTool, summarizeApprovalAction, summarizeTimelineSteps, and formatModelBadge map all 11 tools', () => {
  const expectedTools = [
    'phone_screen',
    'phone_apps',
    'phone_open',
    'phone_tap',
    'phone_type',
    'phone_scroll',
    'phone_key',
    'phone_handoff',
    'workspace_list',
    'workspace_read',
    'workspace_write',
  ];
  for (const tool of expectedTools) {
    assert.ok(AGENT_TOOL_META[tool], `missing AGENT_TOOL_META for ${tool}`);
    const meta = describeAgentTool(tool);
    assert.ok(meta.title.length >= 3);
  }
  assert.equal(describeAgentTool('unknown_custom').title, 'unknown_custom');

  const openApproval = summarizeApprovalAction({
    toolName: 'phone_open',
    risk: 'phone',
    arguments: { package: 'com.android.settings', reason: 'check wifi' },
  });
  assert.equal(openApproval.toolTitle, '打开应用');
  assert.equal(openApproval.riskLabel, '手机操作');
  assert.match(openApproval.headline, /打开应用.*com\.android\.settings/);
  assert.equal(openApproval.previewArgs.length, 2);

  const dangerous = summarizeApprovalAction({
    toolName: 'workspace_write',
    risk: 'dangerous',
    arguments: { path: 'a.txt', content: 'hi', mode: 'overwrite' },
  });
  assert.equal(dangerous.riskLabel, '高风险操作');
  assert.equal(dangerous.riskTone, 'danger');
  assert.equal(dangerous.previewArgs.length, 2);

  const runningSummary = summarizeTimelineSteps(
    [{ seq: 1, type: 'tool_started', toolName: 'phone_screen', status: null, detail: '', at: 1 }],
    true,
  );
  assert.equal(runningSummary.stepCount, 1);
  assert.equal(runningSummary.statusTone, 'brand');
  assert.match(runningSummary.title, /正在读取当前屏幕/);

  const doneSummary = summarizeTimelineSteps(
    [
      { seq: 1, type: 'tool_started', toolName: 'workspace_list', status: null, detail: '', at: 1 },
      { seq: 2, type: 'tool_finished', toolName: 'workspace_list', status: 'OK', detail: '', at: 2 },
    ],
    false,
  );
  assert.equal(doneSummary.statusTone, 'success');
  assert.equal(doneSummary.hasAlerts, false);

  const errorSummary = summarizeTimelineSteps(
    [{ seq: 1, type: 'tool_finished', toolName: 'phone_screen', status: 'ERROR', detail: 'ACCESSIBILITY_NOT_CONNECTED', at: 1 }],
    false,
  );
  assert.equal(errorSummary.statusTone, 'danger');
  assert.equal(errorSummary.hasAlerts, true);

  assert.equal(formatModelBadge({ model: 'deepseek-chat', hasKey: true }).ready, true);
  assert.equal(formatModelBadge({ model: 'deepseek-chat', hasKey: false }).ready, false);
  assert.equal(formatModelBadge(null).text, '配置模型');
  assert.equal(RUREA_STARTER_PROMPTS.length, 4);
});

test('AgentApprovalCard folds raw parameters/digest by default, disables allow on expiry, and supports all palettes', () => {
  let allowed = 0;
  let rejected = 0;
  const approval = {
    callId: 'c-1',
    toolName: 'phone_tap',
    digest: 'abcdef1234567890',
    reason: '点击确认按钮',
    arguments: { nodeId: 'e12', secretExtra: 'trace-detail' },
    risk: 'phone',
    backgroundLost: false,
  };

  const h = componentHarness('components/AgentApprovalCard.tsx', 'AgentApprovalCard', {
    approval,
    busy: false,
    allowDisabled: false,
    approvalExpired: false,
    allowBlocked: false,
    countdownText: '剩余 4:59 后自动拒绝',
    onAllow: () => { allowed += 1; },
    onReject: () => { rejected += 1; },
  });

  // Raw JSON details stay folded behind toggle until opened.
  assert.doesNotMatch(h.text(), /校验摘要 abcdef123456/);
  assert.match(h.text(), /点击屏幕元素 · e12/);
  assert.match(h.text(), /剩余 4:59 后自动拒绝/);

  h.button('查看完整参数与校验摘要').props.onPress();
  h.render();
  assert.match(h.text(), /校验摘要 abcdef123456/);
  assert.match(h.text(), /trace-detail/);

  h.button('允许一次').props.onPress();
  h.button('拒绝').props.onPress();
  assert.equal(allowed, 1);
  assert.equal(rejected, 1);

  h.render({
    approvalExpired: true,
    allowDisabled: true,
    countdownText: '审批已超时失效',
  });
  assert.equal(h.button('允许一次（已超时失效）').props.disabled, true);
  assert.match(h.text(), /审批已超时失效，本次操作不会执行。/);

  for (const colors of [tokens.lightPalette, tokens.warmPalette, tokens.darkPalette]) {
    h.theme.colors = colors;
    h.render();
    assert.ok(h.text().length > 0);
  }
});

test('AgentExecutionTimeline toggles collapsed finished runs and exposes accessibility shortcut on error', () => {
  let openedA11y = 0;
  const okEvents = [
    { seq: 1, type: 'tool_started', toolName: 'workspace_list', status: null, detail: '', at: 1 },
    { seq: 2, type: 'tool_finished', toolName: 'workspace_list', status: 'OK', detail: 'ok', at: 2 },
  ];

  const h = componentHarness('components/AgentExecutionTimeline.tsx', 'AgentExecutionTimeline', {
    events: okEvents,
    running: false,
    onOpenAccessibility: () => { openedA11y += 1; },
  });

  // Finished without errors starts collapsed; toggling expands timeline rows.
  assert.ok(h.button('展开执行步骤'));
  assert.equal(h.button('打开无障碍设置'), undefined);
  h.button('展开执行步骤').props.onPress();
  h.render();
  assert.ok(h.button('收起执行步骤'));
  assert.match(h.text(), /列出工作区文件/);

  // Accessibility error surfaces recovery shortcut cleanly.
  h.render({
    events: [
      { seq: 1, type: 'tool_finished', toolName: 'phone_screen', status: 'ERROR', detail: 'ACCESSIBILITY_NOT_CONNECTED', at: 3 },
    ],
    running: false,
  });
  const a11yBtn = h.button('打开无障碍设置');
  assert.ok(a11yBtn);
  a11yBtn.props.onPress();
  assert.equal(openedA11y, 1);
});

test('AgentWelcomeCanvas switches between 3-step onboarding and ready prompt grid', () => {
  let settingsCalls = 0;
  let promptGoal = null;
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    settings: { supported: true, protocol: 'OPENAI_COMPAT', baseUrl: 'https://api.deepseek.com/v1', model: '', hasKey: false },
    phone: { supported: true, accessibilityEnabled: false, accessibilityConnected: false, overlayAllowed: false, screenLocked: false },
    configured: false,
    onOpenSettings: () => { settingsCalls += 1; },
    onOpenAccessibility: () => undefined,
    onSelectPrompt: (goal) => { promptGoal = goal; },
  });

  assert.match(h.text(), /3 步开始使用/);
  h.button('配置 API Key 开始使用').props.onPress();
  assert.equal(settingsCalls, 1);

  h.render({
    configured: true,
    settings: { supported: true, protocol: 'OPENAI_COMPAT', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hasKey: true },
    phone: { supported: true, accessibilityEnabled: true, accessibilityConnected: true, overlayAllowed: true, screenLocked: false },
  });
  assert.match(h.text(), /deepseek-chat/);
  assert.match(h.text(), /无障碍已连接/);
  assert.match(h.text(), /悬浮控制已就绪/);
  h.button('尝试任务：查看工作区').props.onPress();
  assert.match(promptGoal, /工作区/);
});

test('CDS tokens, native probe endpoint guard, theme hydration, and Rurea shell isolation hold across layers', () => {
  for (const palette of [tokens.lightPalette, tokens.warmPalette, tokens.darkPalette]) {
    for (const key of ['brand', 'brandHover', 'brandWash', 'onBrand', 'surfaceElevated', 'fillControl']) {
      assert.equal(typeof palette[key], 'string', `missing token ${key}`);
      assert.ok(palette[key].length > 0, `empty token ${key}`);
    }
  }

  const settingsStore = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentSettingsStore.kt', import.meta.url),
    'utf8',
  );
  assert.match(settingsStore, /fun resolveProbeConfig\(/);
  assert.match(settingsStore, /savedEndpoint == null \|\| savedEndpoint != probeEndpoint/);

  const agentModule = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentModule.kt', import.meta.url),
    'utf8',
  );
  assert.match(agentModule, /fun testModelConnection\(/);
  assert.match(agentModule, /CloudModelClient\(config\)/);

  const agentTs = fs.readFileSync(new URL('../src/core/agent.ts', import.meta.url), 'utf8');
  assert.match(agentTs, /testModelConnection:/);

  const rureaApp = fs.readFileSync(new URL('../src/rurea/RureaApp.tsx', import.meta.url), 'utf8');
  assert.match(rureaApp, /rurea_theme_v1/);
  assert.match(rureaApp, /initial="warm"/);
  assert.match(rureaApp, /ThemeHydrator/);

  for (const rel of [
    '../src/screens/AgentSettingsScreen.tsx',
    '../src/screens/AgentButlerScreen.tsx',
    '../src/screens/AgentHistoryScreen.tsx',
    '../src/screens/AgentMemoryScreen.tsx',
    '../src/components/AgentApprovalCard.tsx',
    '../src/components/AgentExecutionTimeline.tsx',
    '../src/components/AgentWelcomeCanvas.tsx',
    '../src/components/AgentRecoveryCard.tsx',
    '../src/components/AgentStreamingBubble.tsx',
  ]) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /useApp\(/, `${rel} must remain isolated from dsh AppContext`);
  }
});
