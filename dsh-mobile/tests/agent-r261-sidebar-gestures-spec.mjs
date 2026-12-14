/**
 * Rurea R26.1 回归测试：
 * - 全站 1:1 物理跟手手势数学（侧边抽屉、MotionModal 下拉关闭、VoiceCall 下拉收起、VoiceHold 上滑阻尼、SlideSegmented 橡皮筋、动态品牌按压高光）
 * - 顶栏极致留白布局（左 ☰ / 居中头像胶囊 / 右上角零按钮透明占位）
 * - 左侧边二级抽屉（顶栏品牌 + 新建对话、4 项高频小卡、进行中/最近聊天分层、底栏设置 + 状态）
 * - 全量系统设置收编可达性 + 零外部竞品标识 + 零 Alert.alert / 零拖拽每帧重渲染防线
 */
import assert from 'node:assert/strict';
import { containsExternalReference } from './support/reference-check.mjs';
import fs from 'node:fs';
import test from 'node:test';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

const physics = loadSource('core/gesturePhysics.ts');
const tokens = loadSource('design/tokens.ts');

test('rubberBand provides smooth asymptotic over-drag without hitting a hard wall', () => {
  assert.equal(physics.rubberBand(0, 100), 0);
  const small = physics.rubberBand(20, 100);
  const medium = physics.rubberBand(80, 100);
  const huge = physics.rubberBand(5000, 100);
  assert.ok(small > 0 && small < medium && medium < huge && huge < 100);
  assert.equal(physics.rubberBand(-40, 100), -physics.rubberBand(40, 100));
});

test('sidebar open gesture supports full-width content drag while yielding to system edges, vertical scroll, and blocked horizontal children', () => {
  const screenW = 411;
  // System back edge (< 24dp) rejected
  assert.equal(physics.isSidebarOpenGesture(12, 40, 2, screenW, false), false);
  // Right system edge (> screenW - 24dp) rejected
  assert.equal(physics.isSidebarOpenGesture(396, 40, 2, screenW, false), false);
  // Mid/right content area right-swipe accepted (R27.9.2 full-width drag)
  assert.equal(physics.isSidebarOpenGesture(240, 40, 2, screenW, false), true);
  // Blocked horizontal child (e.g. welcome card / code block) yields cleanly
  assert.equal(physics.isSidebarOpenGesture(240, 40, 2, screenW, false, true), false);
  // Vertical scroll rejected
  assert.equal(physics.isSidebarOpenGesture(48, 18, 25, screenW, false), false);
  // Already open rejected
  assert.equal(physics.isSidebarOpenGesture(48, 40, 2, screenW, true), false);
  // Left inner horizontal right swipe accepted
  assert.equal(physics.isSidebarOpenGesture(48, 24, 6, screenW, false), true);

  // Close gesture requires open state and horizontal-dominant leftward movement
  assert.equal(physics.isSidebarCloseGesture(-20, 4, false), false);
  assert.equal(physics.isSidebarCloseGesture(-20, 22, true), false);
  assert.equal(physics.isSidebarCloseGesture(20, 2, true), false);
  assert.equal(physics.isSidebarCloseGesture(-24, 6, true), true);

  // 1:1 drag progress and velocity-aware settle
  assert.equal(physics.sidebarDragProgress(0, 160, 320), 0.5);
  assert.equal(physics.sidebarDragProgress(1, -160, 320), 0.5);
  assert.equal(physics.sidebarDragProgress(0, -40, 320), 0);
  assert.equal(physics.sidebarDragProgress(1, 40, 320), 1);
  assert.equal(physics.shouldSettleSidebarOpen(0.2, 0.5, false), true);
  assert.equal(physics.shouldSettleSidebarOpen(0.85, -0.5, true), false);
  assert.equal(physics.shouldSettleSidebarOpen(0.42, 0, false), true);
  assert.equal(physics.shouldSettleSidebarOpen(0.3, 0, false), false);
  assert.equal(physics.shouldSettleSidebarOpen(0.55, 0, true), false);
  assert.equal(physics.shouldSettleSidebarOpen(0.7, 0, true), true);
});

test('MotionModal sheet drag follows 1:1 downward, rubber-bands upward, interpolates scrim, and respects ScrollView top handoff', () => {
  assert.equal(physics.sheetDragOffset(90, 400), 90);
  const up = physics.sheetDragOffset(-60, 400);
  assert.ok(up < 0 && up > -60);

  assert.equal(physics.sheetScrimOpacity(0, 400), 1);
  assert.equal(physics.sheetScrimOpacity(-20, 400), 1);
  assert.equal(physics.sheetScrimOpacity(200, 400), 0.5);
  assert.equal(physics.sheetScrimOpacity(500, 400), 0);

  // ScrollView scrolled down -> do not hijack scroll
  assert.equal(physics.canStartSheetDrag(0, 24, 15), false);
  // ScrollView at top + downward dominant -> seamless handoff
  assert.equal(physics.canStartSheetDrag(4, 18, 0), true);
  // Horizontal swipe -> do not hijack
  assert.equal(physics.canStartSheetDrag(30, 12, 0), false);

  // Dismiss by distance or downward fling velocity
  assert.equal(physics.shouldDismissSheet(130, 0, 400), true);
  assert.equal(physics.shouldDismissSheet(40, 0, 400), false);
  assert.equal(physics.shouldDismissSheet(32, 0.8, 400), true);
  assert.equal(physics.shouldDismissSheet(-10, 0.9, 400), false);
});

test('VoiceCallScreen pull-down distinguishes portrait drag from tap and header/footer buttons', () => {
  assert.equal(physics.isVoiceCallPullGesture(40, 0, 30, 90, 620), false);
  assert.equal(physics.isVoiceCallPullGesture(680, 0, 30, 90, 620), false);
  assert.equal(physics.isVoiceCallPullGesture(300, 2, 6, 90, 620), false);
  assert.equal(physics.isVoiceCallPullGesture(300, 4, 28, 90, 620), true);

  const mid = physics.voiceCallPullTransform(120, 800);
  assert.ok(mid.translateY > 0 && mid.scale < 1 && mid.opacity < 1 && mid.progress > 0);
  const overUp = physics.voiceCallPullTransform(-40, 800);
  assert.ok(overUp.translateY < 0 && overUp.scale === 1 && overUp.opacity === 1);

  assert.equal(physics.shouldCollapseVoiceCall(160, 0, 800), true);
  assert.equal(physics.shouldCollapseVoiceCall(35, 0.85, 800), true);
  assert.equal(physics.shouldCollapseVoiceCall(50, 0.1, 800), false);
});

test('VoiceHoldButton damped drag and SlideSegmented over-drag rubber-band stay continuous', () => {
  const hold = physics.voiceHoldDragOffset(90, 136);
  assert.ok(hold.buttonY < 0 && hold.feedbackY < hold.buttonY);
  assert.ok(hold.progress > 0.5 && hold.progress < 1);
  const full = physics.voiceHoldDragOffset(200, 136);
  assert.equal(full.progress, 1);

  const leftOver = physics.segmentedDragPosition(-0.5, 2);
  const rightOver = physics.segmentedDragPosition(2.5, 2);
  assert.ok(leftOver < 0 && leftOver > -0.32);
  assert.ok(rightOver > 2 && rightOver < 2.32);
  assert.equal(physics.segmentedDragPosition(1.2, 2), 1.2);
});

test('brandAlphaColor dynamically follows Rurea vs Hotaru brand accents without hardcoded wisteria bleed', () => {
  const rureaPress = physics.brandAlphaColor(tokens.warmPalette.brand, 0.12);
  const hotaruPress = physics.brandAlphaColor(tokens.hotaruLightPalette.brand, 0.12);
  assert.notEqual(rureaPress, hotaruPress);
  assert.match(rureaPress, /^rgba\(\d+,\d+,\d+,0\.12\)$/);
  assert.match(hotaruPress, /^rgba\(\d+,\d+,\d+,0\.12\)$/);

  const pressableSrc = read('src/components/MotionPressable.tsx');
  assert.match(pressableSrc, /brandAlphaColor\(/);
  assert.match(pressableSrc, /if \(styleIsFn\) setPressed\(/);
  assert.doesNotMatch(pressableSrc, /rgba\(117,\s*100,\s*151/);
});

test('AgentSidebarDrawer renders top brand + new chat, 4 shortcut cards, running/recent sections, and footer settings + status', () => {
  const calls = [];
  const fakeProgress = { interpolate: (cfg) => cfg };
  const h = componentHarness(
    'components/AgentSidebarDrawer.tsx',
    'AgentSidebarDrawer',
    {
      open: true,
      controller: {
        progress: fakeProgress,
        drawerWidth: 320,
        interactive: true,
        openPanHandlers: {},
        closePanHandlers: {},
      },
      sessions: [
        { id: 'run-1', title: '正在整理周报', messageCount: 6, updatedAt: Date.now(), runPhase: 'running' },
        { id: 'rec-1', title: '默认对话', messageCount: 2, updatedAt: Date.now(), runPhase: 'completed' },
      ],
      activeSessionId: 'rec-1',
      sessionControlsLocked: false,
      sessionBusy: false,
      downgradeBlocked: false,
      renamingSessionId: null,
      renameTitle: '',
      running: false,
      configured: true,
      modelLabel: 'DeepSeek',
      onClose: () => calls.push('close'),
      onCreate: () => calls.push('create'),
      onSelect: (id) => calls.push('select:' + id),
      onBeginRename: (s) => calls.push('rename:' + s.id),
      onRenameTitleChange: () => {},
      onCommitRename: () => {},
      onCancelRename: () => {},
      onDelete: (s) => calls.push('delete:' + s.id),
      onOpenMiniApps: () => calls.push('miniApps'),
      onOpenBrowser: () => calls.push('browser'),
      onOpenFiles: () => calls.push('files'),
      onOpenReminders: () => calls.push('reminders'),
      onOpenSettings: () => calls.push('settings'),
    },
    {
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) },
      './RureaLiveAvatar': { RureaLiveAvatar: 'RureaLiveAvatar' },
      '../core/useBrand': { useDisplayName: () => 'Hotaru' },
      '../core/gesturePhysics': physics,
      '../design/motion': { MOTION: { reducedFade: 120 }, useMotionPreference: () => false },
    },
  );

  const text = h.text();
  assert.ok(text.includes('Hotaru'));
  assert.ok(text.includes('进行中'));
  assert.ok(text.includes('对话'));
  assert.ok(text.includes('正在整理周报'));
  assert.ok(text.includes('默认对话'));
  assert.ok(text.includes('设置'));
  assert.ok(text.includes('已就绪'));

  h.button('新建对话').props.onPress();
  h.button('打开内置浏览器').props.onPress();
  h.button('打开小工具').props.onPress();
  h.button('打开产出文件库').props.onPress();
  h.button('打开定时任务').props.onPress();
  h.button('打开设置').props.onPress();
  h.button('切换到会话 正在整理周报').props.onPress();

  assert.deepEqual(calls, [
    'create',
    'close', 'browser',
    'close', 'miniApps',
    'close', 'files',
    'close', 'reminders',
    'close', 'settings',
    'select:run-1',
  ]);
});

test('AgentButlerScreen enforces minimalist top bar (zero top-right buttons), streamlined + tools, and full Settings reachability', () => {
  const butler = read('src/screens/AgentButlerScreen.tsx');
  const settings = read('src/screens/AgentSettingsScreen.tsx');
  const sidebar = read('src/components/AgentSidebarDrawer.tsx');
  const taskSheet = read('src/components/TaskDetailSheet.tsx');
  const pip = read('src/components/AgentFloatingPip.tsx');

  // Top bar: left ☰, centered avatar capsule, right transparent spacer (no top-right buttons)
  assert.match(butler, /accessibilityLabel="打开侧边栏"/);
  assert.match(butler, /accessibilityLabel="查看当前对话信息"/);
  assert.match(butler, /styles\.topBarSpacer/);
  assert.doesNotMatch(butler, /accessibilityLabel="打开功能菜单"/);
  assert.doesNotMatch(butler, /<AgentSessionsSheet\b/);
  assert.doesNotMatch(butler, /<AgentMoreMenuSheet\b/);

  // Streamlined + composer tools (only 附件 / 技能 / 教 displayName)
  const toolsBlock = butler.slice(butler.indexOf('tools={['), butler.indexOf('onChangeText={handleDraftChange}'));
  assert.match(toolsBlock, /title:\s*'附件'/);
  assert.match(toolsBlock, /title:\s*'技能'/);
  assert.doesNotMatch(toolsBlock, /title:\s*'电脑节点'/);
  assert.doesNotMatch(toolsBlock, /title:\s*'后台副屏'/);
  assert.doesNotMatch(toolsBlock, /title:\s*'快捷通过'/);

  // Full Settings reachability (zero feature loss)
  // 首页入口改成注册表驱动：屏幕里直接 push 的算可达，注册表里的首页行 + 数据驱动 push 也算可达。
  const home = read('src/core/settingsHome.ts');
  assert.match(settings, /nav\.push\(row\.target\.screen, row\.target\.params\)/);
  for (const route of [
    "nav.push('AgentMemory')",
    "nav.push('AgentPlaybooks')",
    "nav.push('AgentHistory')",
    "nav.push('AgentNodes')",
    "nav.push('AgentSandbox')",
    "nav.push('AgentWorkspace'",
    "nav.push('QuickPass')",
    "nav.push('SpeechSettings')",
    "nav.push('DshClient')",
    '<BrandSettingsPanel',
    '<SoulPersonaEditor',
    '<LocalConfigurationPanel',
    '<AssistantSettings',
  ]) {
    const screenName = route.match(/nav\.push\('([^']+)'/)?.[1];
    const reachable = settings.includes(route) || (screenName !== undefined && home.includes(`screen: '${screenName}'`));
    assert.ok(reachable, `AgentSettingsScreen must keep reachable entry: ${route}`);
  }

  // Gesture upgrades & zero-regression guards
  assert.match(taskSheet, /MotionModal/);
  assert.match(taskSheet, /SheetPanel/);
  assert.match(taskSheet, /SheetContentScrollView/);
  assert.doesNotMatch(taskSheet, /@gorhom\/bottom-sheet/);
  assert.match(pip, /dragX\.setValue\(/);
  assert.match(pip, /dragY\.setValue\(/);
  assert.doesNotMatch(butler, /Alert\.alert|LayoutAnimation/);
  assert.doesNotMatch(sidebar, /Alert\.alert|LayoutAnimation/);

  // Zero unrelated external competitor names in modified/new files
  const newAndUpdated = [
    butler,
    settings,
    sidebar,
    read('src/components/AgentSessionInfoSheet.tsx'),
    read('src/core/gesturePhysics.ts'),
    read('src/components/MotionModal.tsx'),
    read('src/components/MotionPressable.tsx'),
    read('src/components/SlideSegmented.tsx'),
    read('src/components/VoiceHoldButton.tsx'),
    read('src/rurea/VoiceCallScreen.tsx'),
    taskSheet,
    pip,
  ].join('\n');
  assert.ok(!containsExternalReference(newAndUpdated));
});
