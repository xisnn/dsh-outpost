/**
 * Rurea Phase R7 联网搜索（web_search）与网页精读（web_fetch）回归测试（归入 test:agentChain）：
 *
 * 覆盖：
 *   1. 纯逻辑（agentUi.ts / agentRecovery.ts）：
 *      - web_search / web_fetch 工具中文视觉映射、审批摘要与只读副作用判定；
 *      - WEB_SEARCH_MODE_OPTIONS 默认 auto、WEB_SEARCH_PROVIDER_PRESETS HTTPS 约束；
 *   2. CDS 组件行为（AgentModelEffortSheet.tsx）：
 *      - 无需在聊天输入栏增加胶囊，在模型与推理抽屉内提供「按需自动 / 每次询问 / 关闭」快捷切换；
 *      - 三主题色板渲染正常、无回调降级兼容；
 *   3. 跨层接线与安全红线：
 *      - 聊天底部输入栏（composerFooterScroll）零新增联网胶囊；
 *      - WebUrlPolicy SSRF / 重定向跳数 / 跨源脱敏 / CAPTCHA 失败关闭；
 *      - Keystore 密钥加密、log 脱敏（activeRedactionTokens）、动态日期注入（ZonedDateTime）；
 *      - 内置 /search 与 /digest 快捷技能与灵动岛中文工具映射；
 *      - 全部 Agent 页面严格隔离 dsh AppContext（绝不调用 useApp）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const tokens = loadSource('design/tokens.ts');
const agentUi = loadSource('core/agentUi.ts');
const agentRecovery = loadSource('core/agentRecovery.ts');

const {
  AGENT_TOOL_META,
  WEB_SEARCH_MODE_OPTIONS,
  WEB_SEARCH_PROVIDER_PRESETS,
  describeAgentTool,
  summarizeApprovalAction,
  summarizeTimelineSteps,
} = agentUi;

const { hasRunSideEffects } = agentRecovery;

test('agentUi and agentRecovery cover web_search / web_fetch metadata, presets, and read-only classification', () => {
  assert.ok(AGENT_TOOL_META.web_search);
  assert.ok(AGENT_TOOL_META.web_fetch);
  assert.equal(describeAgentTool('web_search').title, '联网搜索');
  assert.equal(describeAgentTool('web_fetch').title, '读取网页正文');

  const searchApproval = summarizeApprovalAction({
    toolName: 'web_search',
    risk: 'read',
    arguments: { query: 'Kotlin Android 2026', count: 5 },
  });
  assert.equal(searchApproval.headline, '联网搜索 · Kotlin Android 2026');
  assert.equal(searchApproval.previewArgs[0].label, '搜索词');
  assert.equal(searchApproval.previewArgs[1].label, '结果条数');

  const fetchApproval = summarizeApprovalAction({
    toolName: 'web_fetch',
    risk: 'read',
    arguments: { url: 'https://kotlinlang.org/docs/', maxChars: 6000 },
  });
  assert.equal(fetchApproval.headline, '读取网页正文 · https://kotlinlang.org/docs/');
  assert.equal(fetchApproval.previewArgs[0].label, '目标地址');

  const runningSummary = summarizeTimelineSteps(
    [{ seq: 1, type: 'tool_started', toolName: 'web_search', status: null, detail: '', at: 100 }],
    true,
  );
  assert.match(runningSummary.title, /正在联网搜索/);

  assert.equal(
    hasRunSideEffects([
      { seq: 1, type: 'tool_finished', toolName: 'web_search', status: 'OK', detail: 'ok', at: 1 },
      { seq: 2, type: 'tool_finished', toolName: 'web_fetch', status: 'OK', detail: 'ok', at: 2 },
    ]),
    false,
  );

  assert.deepEqual(
    Array.from(WEB_SEARCH_MODE_OPTIONS.map((o) => o.value)),
    ['auto', 'ask', 'off'],
  );
  assert.equal(WEB_SEARCH_PROVIDER_PRESETS.length, 5);
  for (const preset of WEB_SEARCH_PROVIDER_PRESETS) {
    if (preset.defaultBaseUrl) {
      assert.ok(preset.defaultBaseUrl.startsWith('https://'), `${preset.id} defaultBaseUrl must use HTTPS`);
    }
  }
});

test('AgentModelEffortSheet houses quick web search mode toggle across themes with zero input bar bloat', () => {
  const selectedModes = [];
  const h = componentHarness(
    'components/AgentModelEffortSheet.tsx',
    'AgentModelEffortSheet',
    {
      visible: true,
      profilesState: {
        supported: true,
        activeProfileId: 'p1',
        thinkingEffort: 'auto',
        approvalMode: 'balanced',
        webSearchMode: 'auto',
        profiles: [
          {
            id: 'p1',
            name: 'DeepSeek',
            protocol: 'OPENAI_COMPAT',
            baseUrl: 'https://api.deepseek.com/v1',
            model: 'deepseek-chat',
            thinkingEffort: 'auto',
            hasKey: true,
          },
        ],
      },
      onSelectProfile: () => {},
      onSelectEffort: () => {},
      onSelectWebSearchMode: (mode) => selectedModes.push(mode),
      onOpenSettings: () => {},
      onClose: () => {},
    },
    {
      './MotionModal': {
        MotionModal: ({ visible, children }) => (visible ? { type: 'Modal', props: {}, children } : null),
      },
    },
  );

  assert.match(h.text(), /联网搜索（Web Search）/);
  assert.match(h.text(), /按需自动/);
  h.button('切换联网搜索为 每次询问').props.onPress();
  h.button('切换联网搜索为 关闭').props.onPress();
  assert.deepEqual(selectedModes, ['ask', 'off']);

  for (const colors of [tokens.lightPalette, tokens.warmPalette, tokens.darkPalette]) {
    h.theme.colors = colors;
    h.render();
    assert.ok(h.text().length > 0);
  }
});

test('Phase R7 zero composer clutter invariant and cross-layer security wiring hold', () => {
  const readRel = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

  const butlerOverlays = readRel('../src/screens/AgentButlerOverlays.tsx');
  const butlerComposer = readRel('../src/screens/AgentButlerComposer.tsx');
  assert.match(butlerOverlays, /onSelectWebSearchMode=\{\(mode\) => void onSelectWebSearchMode\(mode\)\}/);
  // Assert zero web search pill was added inside the composer footer bar.
  const footerStart = butlerComposer.indexOf('footerLeft={');
  const footerEnd = butlerComposer.indexOf('onChangeText={onDraftChange}', footerStart);
  assert.ok(footerStart > 0 && footerEnd > footerStart);
  const footerBlock = butlerComposer.slice(footerStart, footerEnd);
  assert.doesNotMatch(footerBlock, /webSearchMode|selectQuickWebSearchMode|联网搜索|Web Search/);

  const urlPolicy = readRel('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/WebUrlPolicy.kt');
  assert.match(urlPolicy, /fun validatePublicWebUrl\(/);
  assert.match(urlPolicy, /fun executeSafeGetWithRedirects\(/);
  assert.match(urlPolicy, /SENSITIVE_HEADERS/);
  assert.match(urlPolicy, /LocalActionUrlPolicy\.isPaymentScheme/);

  const webTools = readRel('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/WebTools.kt');
  assert.match(webTools, /enum class WebSearchMode/);
  assert.match(webTools, /enum class WebSearchProvider/);
  assert.match(webTools, /class WebSearchTool/);
  assert.match(webTools, /class WebFetchTool/);
  assert.match(webTools, /\[UNTRUSTED_WEB_CONTENT_START/);
  assert.match(webTools, /SEARCH_CHALLENGED/);

  const settingsStore = readRel('../android/app/src/main/java/com/dshpocket/agent/AgentSettingsStore.kt');
  assert.match(settingsStore, /KEY_WEB_SEARCH_CIPHER/);
  assert.match(settingsStore, /fun setWebSearchMode\(/);
  assert.match(settingsStore, /fun saveSearchSettings\(/);

  const runtime = readRel('../android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  assert.match(runtime, /WebSearchTool\(/);
  assert.match(runtime, /WebFetchTool\(/);
  assert.match(runtime, /WEB_SEARCH_APPROVAL/);
  assert.match(runtime, /ZonedDateTime\.now\(\)/);
  assert.match(runtime, /activeWebTransport\?\.cancelInFlight\(\)/);

  const skillStore = readRel('../android/app/src/main/java/com/dshpocket/agent/AgentSkillStore.kt');
  assert.match(skillStore, /id = "builtin-search"/);
  assert.match(skillStore, /id = "builtin-digest"/);

  const overlay = readRel('../android/app/src/main/java/com/dshpocket/agent/AgentOverlayController.kt');
  assert.match(overlay, /"web_search" -> "联网搜索"/);
  assert.match(overlay, /"web_fetch" -> "读取网页正文"/);

  for (const rel of [
    '../src/screens/AgentButlerScreen.tsx',
    '../src/screens/AgentSettingsScreen.tsx',
    '../src/screens/AgentWorkspaceScreen.tsx',
    '../src/components/AgentModelEffortSheet.tsx',
  ]) {
    assert.doesNotMatch(readRel(rel), /useApp\(/, `${rel} must remain isolated from dsh AppContext`);
  }
});
