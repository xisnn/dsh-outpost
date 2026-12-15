/**
 * Rurea Phase R5（参考 Pi & Hermes：上下文压缩、工具与模型错误恢复、检查点持久化与模型切换）回归测试：
 *
 * 覆盖：
 *   1. 纯逻辑（src/core/agentR5.ts & agentStream.ts）：
 *      - 上下文窗口标签格式化、上下文占用仪表计算与阈值分级（ok/warning/danger）；
 *      - 切换模型小窗口预警（willSwitchShrinkContext）、检查点摘要（formatCheckpointSummary）；
 *      - 失败/中断任务备用模型故障转移资格判定（shouldOfferFailoverResume）；
 *      - applyStreamEvent 对 compactionNotice / retryNotice 的流式合并与切 run 清空。
 *   2. CDS 组件行为（componentHarness）：
 *      - AgentModelEffortSheet 上下文占用条渲染、小窗口预警提示、备用模型续跑文案、
 *        一键压缩回调与三主题适配。
 *   3. 跨层接线与安全边界（agent-core / app Kotlin / RN / App isolation）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const tokens = loadSource('design/tokens.ts');
const agentR5 = loadSource('core/agentR5.ts');
const agentStream = loadSource('core/agentStream.ts');

const {
  formatContextWindowLabel,
  computeContextMeter,
  willSwitchShrinkContext,
  formatCheckpointSummary,
  shouldOfferFailoverResume,
} = agentR5;

const { applyStreamEvent } = agentStream;

test('agentR5 computes context window labels, meters, shrink warnings, checkpoints, and failover eligibility', () => {
  assert.equal(formatContextWindowLabel(null), '32K');
  assert.equal(formatContextWindowLabel(0), '32K');
  assert.equal(formatContextWindowLabel(32000), '32K');
  assert.equal(formatContextWindowLabel(128000), '128K');
  assert.equal(formatContextWindowLabel(1000000), '1M');
  assert.equal(formatContextWindowLabel(1500000), '1.5M');

  assert.equal(computeContextMeter(20000, 0), null);
  assert.deepEqual({ ...computeContextMeter(20000, 128000) }, {
    label: '上下文约 20.0K / 128K (16%)',
    percent: 16,
    tone: 'ok',
  });
  assert.deepEqual({ ...computeContextMeter(80000, 128000) }, {
    label: '上下文约 80.0K / 128K (63%)',
    percent: 63,
    tone: 'warning',
  });
  assert.deepEqual({ ...computeContextMeter(105000, 128000) }, {
    label: '上下文约 105.0K / 128K (82%)',
    percent: 82,
    tone: 'danger',
  });

  assert.equal(willSwitchShrinkContext(30000, 32000), true);
  assert.equal(willSwitchShrinkContext(30000, 128000), false);
  assert.equal(willSwitchShrinkContext(0, 32000), false);

  assert.equal(formatCheckpointSummary(null), null);
  assert.equal(formatCheckpointSummary({ step: 0, summaryLines: ['x'] }), null);
  assert.equal(
    formatCheckpointSummary({
      step: 3,
      modelName: 'deepseek-chat',
      summaryLines: ['read file', 'verified output'],
    }),
    '检查点第 3 步 · deepseek-chat · verified output',
  );

  assert.equal(
    shouldOfferFailoverResume({
      phase: 'failed',
      error: 'http-429 rate limit exceeded',
      resumable: true,
      profileCount: 2,
    }),
    true,
  );
  assert.equal(
    shouldOfferFailoverResume({
      phase: 'interrupted',
      error: null,
      resumable: true,
      profileCount: 2,
    }),
    true,
  );
  assert.equal(
    shouldOfferFailoverResume({
      phase: 'failed',
      error: 'http-429',
      resumable: false,
      profileCount: 2,
    }),
    false,
  );
  assert.equal(
    shouldOfferFailoverResume({
      phase: 'failed',
      error: 'http-429',
      resumable: true,
      profileCount: 1,
    }),
    false,
  );
  assert.equal(
    shouldOfferFailoverResume({
      phase: 'completed',
      error: null,
      resumable: true,
      profileCount: 3,
    }),
    false,
  );
});

test('applyStreamEvent merges compactionNotice and retryNotice and resets them when runId changes', () => {
  const base = {
    supported: true,
    ok: true,
    runId: 'run-a',
    phase: 'running',
    step: 1,
    paused: false,
    backgroundLost: false,
    streamText: null,
    compactionNotice: null,
    retryNotice: null,
    backgroundDisplayId: null,
    events: [],
    text: null,
    error: null,
    output: null,
    pendingApproval: null,
    pendingHandoff: null,
    queue: [],
    recovery: null,
  };

  const withNotices = applyStreamEvent(base, {
    runId: 'run-a',
    phase: 'running',
    step: 2,
    streamText: '继续分析…',
    compactionNotice: '归档 4 条历史并压缩（约 28000 → 12000 tokens）',
    retryNotice: '连接波动（http-503），正在第 1 次自动重试…',
  });
  assert.equal(withNotices.compactionNotice, '归档 4 条历史并压缩（约 28000 → 12000 tokens）');
  assert.equal(withNotices.retryNotice, '连接波动（http-503），正在第 1 次自动重试…');

  const finishedRun = applyStreamEvent(withNotices, {
    runId: 'run-a',
    phase: 'completed',
    step: 2,
    streamText: '已完成',
  });

  const nextRun = applyStreamEvent(finishedRun, {
    runId: 'run-b',
    phase: 'running',
    step: 1,
    streamText: '新任务开始',
  });
  assert.equal(nextRun.runId, 'run-b');
  assert.equal(nextRun.compactionNotice, null);
  assert.equal(nextRun.retryNotice, null);
});

test('AgentModelEffortSheet displays context meter, small-window shrink warning, failover hint, and fires compaction', () => {
  let compacts = 0;

  const h = componentHarness(
    'components/AgentModelEffortSheet.tsx',
    'AgentModelEffortSheet',
    {
      visible: true,
      estimatedTokens: 30000,
      resumeHint: '切换备用模型并从最近断点续跑',
      profilesState: {
        supported: true,
        activeProfileId: 'p1',
        thinkingEffort: 'medium',
        approvalMode: 'balanced',
        profiles: [
          {
            id: 'p1',
            name: 'Gemini 大窗',
            protocol: 'GEMINI',
            baseUrl: 'https://generativelanguage.googleapis.com',
            model: 'gemini-2.5-pro',
            thinkingEffort: 'medium',
            contextWindow: 1000000,
            hasKey: true,
          },
          {
            id: 'p2',
            name: 'DeepSeek 紧凑',
            protocol: 'OPENAI_COMPAT',
            baseUrl: 'https://api.deepseek.com/v1',
            model: 'deepseek-chat',
            thinkingEffort: 'auto',
            contextWindow: 32000,
            hasKey: true,
          },
        ],
      },
      onSelectProfile: () => {},
      onSelectEffort: () => {},
      onCompactSession: () => { compacts += 1; },
      onOpenSettings: () => {},
      onClose: () => {},
    },
    {
      './MotionModal': {
        MotionModal: ({ visible, children }) => (visible ? { type: 'Modal', props: {}, children } : null),
      },
    },
  );

  const rendered = h.text();
  assert.match(rendered, /选择备用模型并续跑/);
  assert.match(rendered, /上下文约 30\.0K \/ 1M/);
  assert.match(rendered, /窗口较小，将自动压缩/);

  h.button('一键压缩上下文').props.onPress();
  assert.equal(compacts, 1);

  for (const colors of [tokens.lightPalette, tokens.warmPalette, tokens.darkPalette]) {
    h.theme.colors = colors;
    h.render();
    assert.ok(h.text().length > 0);
  }
});

test('Phase R5 cross-layer wiring and isolation invariants hold across Kotlin and RN', () => {
  const readRel = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

  const compactor = readRel('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ContextCompactor.kt');
  assert.match(compactor, /object ModelWindowCatalog/);
  assert.match(compactor, /object TokenEstimator/);
  assert.match(compactor, /fun compactForRequest\(/);
  assert.match(compactor, /omitted to fit the context window/);
  assert.match(compactor, /turn_summary/);
  assert.match(compactor, /fun buildManualCompactionRequest\(/);

  const recoveryPolicy = readRel('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ToolRecoveryPolicy.kt');
  assert.match(recoveryPolicy, /enum class ToolErrorCategory/);
  assert.match(recoveryPolicy, /fun suggestSimilarTools\(/);
  assert.match(recoveryPolicy, /fun formatToolFeedback\(/);

  const loop = readRel('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/AgentLoop.kt');
  assert.match(loop, /const val RECENT_TOOL_RESULTS = 4/);
  assert.match(loop, /ContextCompactor\.compactForRequest\(/);
  assert.match(loop, /LOOP_GUARD/);
  assert.match(loop, /saveCheckpoint\(/);

  const runRecovery = readRel('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/RunRecovery.kt');
  assert.match(runRecovery, /fun isResumable\(/);
  assert.match(runRecovery, /fun buildResumeContext\(/);
  assert.match(runRecovery, /requiresReconciliation/);

  const migrator = readRel('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/StorageMigrator.kt');
  assert.match(migrator, /CURRENT_SCHEMA_VERSION = 2/);

  const settingsStore = readRel('../android/app/src/main/java/com/dshpocket/agent/AgentSettingsStore.kt');
  assert.match(settingsStore, /fun resolveProbeConfig\(/);
  assert.match(settingsStore, /fun setProfileContextWindow\(/);

  const threadStore = readRel('../android/app/src/main/java/com/dshpocket/agent/AgentThreadStore.kt');
  assert.match(threadStore, /compactedSummary/);
  assert.match(threadStore, /preferredProfileId/);
  assert.match(threadStore, /fun applyCompactionSummary\(/);

  const runtime = readRel('../android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  assert.match(runtime, /fun compactActiveSession\(/);
  assert.match(runtime, /fun resumeRun\(/);
  assert.match(runtime, /fun setSessionProfile\(/);
  assert.match(runtime, /onContextCompacted/);
  assert.match(runtime, /onModelRetry/);

  const agentModule = readRel('../android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  assert.match(agentModule, /fun resumeRun\(/);
  assert.match(agentModule, /fun compactSession\(/);
  assert.match(agentModule, /fun setSessionProfile\(/);
  assert.match(agentModule, /fun setProfileContextWindow\(/);

  const butler = readRel('../src/screens/AgentButlerScreen.tsx');
  const butlerFeed = readRel('../src/screens/AgentButlerFeed.tsx');
  const butlerOverlays = readRel('../src/screens/AgentButlerOverlays.tsx');
  const butlerActions = readRel('../src/screens/useAgentButlerActions.ts');
  const sidebar = readRel('../src/components/AgentSidebarDrawer.tsx');
  const butlerUi = `${butler}\n${butlerFeed}\n${butlerOverlays}\n${butlerActions}\n${sidebar}`;
  assert.match(butlerUi, /resumeFromCheckpoint/);
  assert.match(butlerUi, /compactActiveSession/);
  assert.match(butlerUi, /切换备用模型并从断点续跑/);
  assert.match(butlerUi, /已压缩/);

  const history = readRel('../src/screens/AgentHistoryScreen.tsx');
  assert.match(history, /从断点续跑/);

  for (const rel of [
    '../src/components/AgentThinkingAccordion.tsx',
    '../src/components/AgentModelEffortSheet.tsx',
    '../src/components/AgentHealthChecklistCard.tsx',
    '../src/components/AgentApprovalPrompt.tsx',
    '../src/components/AgentBackgroundRecoveryNotice.tsx',
    '../src/components/AgentButlerStyles.ts',
    '../src/components/AgentSidebarDrawer.tsx',
    '../src/components/AgentStreamingReply.tsx',
    '../src/components/AgentThreadMessageRow.tsx',
    '../src/screens/AgentButlerScreen.tsx',
    '../src/screens/AgentHistoryScreen.tsx',
    '../src/screens/AgentSettingsScreen.tsx',
    '../src/screens/AgentWorkspaceScreen.tsx',
    '../src/rurea/RureaSplashOverlay.tsx',
  ]) {
    const src = readRel(rel);
    assert.doesNotMatch(src, /useApp\(/, `${rel} must remain isolated from dsh AppContext`);
  }
});

test('rureaSplash timing helpers and RureaSplashOverlay tap-to-dismiss work without AppContext', () => {
  const {
    RUREA_SPLASH_PALETTE,
    resolveRureaSplashWhisper,
    shouldDismissRureaSplash,
  } = loadSource('core/rureaSplash.ts');

  assert.equal(RUREA_SPLASH_PALETTE.bg, '#F9EFF0');
  assert.equal(resolveRureaSplashWhisper(false), '萤火轻燃中…');
  assert.equal(resolveRureaSplashWhisper(true), '微光已至，随时出发');
  assert.equal(shouldDismissRureaSplash(900, true), false);
  assert.equal(shouldDismissRureaSplash(1200, true), true);
  assert.equal(shouldDismissRureaSplash(1200, false), false);
  assert.equal(shouldDismissRureaSplash(1700, false), true);

  let finishedCount = 0;
  const splashArt = Symbol('rurea splash art');
  const fakeRn = {
    ActivityIndicator: 'ActivityIndicator',
    Image: 'Image',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    Text: 'Text',
    View: 'View',
    StyleSheet: {
      create: (v) => v,
      hairlineWidth: 1,
      absoluteFillObject: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
    },
    Platform: { OS: 'android', select: (v) => v.android ?? v.default },
    Easing: { out: () => () => 0, inOut: () => () => 0, cubic: () => 0, sin: () => 0 },
    Animated: {
      Value: class {
        interpolate() { return 0; }
        setValue() {}
      },
      View: 'Animated.View',
      timing: () => ({ start: (cb) => cb?.({ finished: true }), stop: () => {} }),
      parallel: (arr) => ({
        start: (cb) => {
          arr.forEach((a) => a.start?.());
          cb?.({ finished: true });
        },
        stop: () => {},
      }),
      sequence: () => ({ start: () => {}, stop: () => {} }),
      loop: () => ({ start: () => {}, stop: () => {} }),
    },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };

  const h = componentHarness(
    'rurea/RureaSplashOverlay.tsx',
    'RureaSplashOverlay',
    {
      ready: false,
      onFinished: () => { finishedCount += 1; },
    },
    {
      'react-native': fakeRn,
      './assets/rurea-splash.jpg': splashArt,
      // 开屏层现在按品牌取主视觉与显示名
      '../core/brandArt': {brandArt: {rurea: {splash: splashArt}, hotaru: {splash: Symbol('hotaru splash art')}}},
      '../core/useBrand': {
        useBrandIdentity: () => ({brand: 'rurea', customName: null, customIcon: null}),
        useDisplayName: () => 'Rurea',
      },
      '../design/theme': {useTheme: () => ({isDark: false})},
    },
  );

  const art = h.find(node => node.type === 'Image');
  assert.equal(art.props.source, splashArt);
  assert.equal(art.props.resizeMode, 'contain');

  const rendered = h.text();
  assert.match(rendered, /萤火微明 · 并肩随行/);
  assert.match(rendered, /萤火轻燃中…/);

  h.button('Rurea 开屏动画，轻触跳过').props.onPress();
  assert.equal(finishedCount, 1);
});

test('Rurea brand icons, Android SplashActivity theme, and RN splash overlay assets are wired intact', () => {
  const readRel = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
  const assertNonEmpty = (rel) => {
    const stat = fs.statSync(new URL(rel, import.meta.url));
    assert.ok(stat.isFile() && stat.size > 0, `Missing or empty asset: ${rel}`);
  };

  const strings = readRel('../android/app/src/main/res/values/strings.xml');
  assert.match(strings, /<string name="app_name">Rurea<\/string>/);
  const colors = readRel('../android/app/src/main/res/values/colors.xml');
  assert.match(colors, /<color name="ic_launcher_background">#FAF0F1<\/color>/);
  assert.match(colors, /<color name="splash_background">#F9EFF0<\/color>/);

  for (const styleRel of [
    '../android/app/src/main/res/values/styles.xml',
    '../android/app/src/main/res/values-v31/styles.xml',
  ]) {
    const styleXml = readRel(styleRel);
    assert.match(styleXml, /windowLightStatusBar">true/);
    assert.match(styleXml, /windowLightNavigationBar">true/);
  }

  const splashAct = readRel('../android/app/src/main/java/com/dshpocket/SplashActivity.kt');
  assert.match(splashAct, /setImageResource\(R\.drawable\.splash\)/);
  assert.match(splashAct, /FIT_CENTER/);
  assert.match(splashAct, /ShareInbox\.isShare/);
  assert.match(splashAct, /override fun onNewIntent\(intent: Intent\?\)/);
  assert.match(splashAct, /if \(intent == null\) return/);

  const rureaApp = readRel('../src/rurea/RureaApp.tsx');
  assert.match(rureaApp, /RureaSplashOverlay/);
  assert.match(rureaApp, /themeHydrated/);

  for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
    assertNonEmpty(`../android/app/src/main/res/mipmap-${density}/ic_launcher.png`);
    assertNonEmpty(`../android/app/src/main/res/mipmap-${density}/ic_launcher_round.png`);
  }
  assertNonEmpty('../android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png');
  assertNonEmpty('../src/rurea/assets/rurea-splash.jpg');

  const drawable = new URL('../android/app/src/main/res/drawable-nodpi/', import.meta.url);
  assert.equal(fs.existsSync(new URL('splash.png', drawable)), false, 'duplicate splash drawable');
  const splash = fs.readFileSync(new URL('splash.webp', drawable));
  assert.ok(splash.length > 25 && splash.length <= 750 * 1024, 'native splash must fit its size budget');
  assert.equal(splash.toString('ascii', 0, 4), 'RIFF');
  assert.equal(splash.readUInt32LE(4) + 8, splash.length);
  assert.equal(splash.toString('ascii', 8, 16), 'WEBPVP8L');
  assert.equal(splash[20], 0x2f);
  // The lossless bitstream packs width - 1 and height - 1 into 14 bits each.
  const dimensions = splash.readUInt32LE(21);
  assert.equal((dimensions & 0x3fff) + 1, 960);
  assert.equal(((dimensions >>> 14) & 0x3fff) + 1, 960);
});
