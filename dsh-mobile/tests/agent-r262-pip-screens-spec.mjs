/**
 * Rurea R26.2 回归测试：
 * - 96dp 收起态纯画面（0 按钮、0 文字角标）与 220dp 展开态尺寸、真实纵横比贴合及右下角默认定位
 * - 1:1 拖拽与甩动速度投射四角吸附物理（topStart / topEnd / bottomStart / bottomEnd）
 * - 展开态 12% 暗幕、双指捏合缩放边界（0.65×–1.8×）、按需真实静音按钮（无原生能力不伪造）
 * - 关闭后右下角毛玻璃胶囊「显示画面 / 等你处理」状态机与回到底部按钮礼让算法
 * - 侧边抽屉「进行中 → 后台屏 ›」入口可达性
 * - 全屏实时查看 1–6× 缩放/平移夹持与 Contain 归一化触点映射 + 原生安全双层硬拒接线
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

const agentPip = loadSource('core/agentPip.ts');
const pipPhysics = loadSource('core/pipPhysics.ts');
const gesturePhysics = loadSource('core/gesturePhysics.ts');

test('96dp collapsed / 220dp expanded sizing, bottom-right default dock, and JumpToBottomFab yielding', () => {
  assert.equal(agentPip.COMPACT_PIP_WIDTH, 96);
  assert.equal(agentPip.EXPANDED_PIP_WIDTH, 220);
  assert.equal(agentPip.COMPACT_PIP_DIMENSIONS.cardWidth, 96);
  assert.equal(agentPip.EXPANDED_PIP_DIMENSIONS.cardWidth, 220);

  const vp = { width: 412, height: 915, top: 72, bottom: 118 };
  const rect = agentPip.defaultPipRect(agentPip.COMPACT_PIP_DIMENSIONS, vp);
  assert.equal(rect.width, 96);
  assert.equal(rect.x + rect.width, vp.width - agentPip.PIP_EDGE_MARGIN);
  assert.equal(rect.y + rect.height, vp.height - vp.bottom - agentPip.PIP_EDGE_MARGIN);

  // Portrait & landscape fitting preserve aspect without cropping
  const portrait = agentPip.fitPipSize(96, 2.2, 388, 680, 4);
  assert.ok(Math.abs(portrait.width - 96) < 0.01);
  assert.ok(Math.abs((portrait.height - 4) / (portrait.width - 4) - 2.2) < 0.01);

  const tinyAvail = agentPip.fitPipSize(220 * 1.8, 2.2, 360, 400, 6);
  assert.ok(tinyAvail.width <= 360.01 && tinyAvail.height <= 400.01);

  // Pinch scale clamping 0.65..1.8
  assert.equal(agentPip.clampPipScale(0.1), 0.65);
  assert.equal(agentPip.clampPipScale(3.5), 1.8);
  assert.equal(agentPip.clampPipScale(Number.NaN), 1);
  assert.equal(agentPip.clampPipScale(1.25), 1.25);

  // JumpToBottomFab yields cleanly when PiP occupies bottom-right or is hidden capsule
  const idleYield = agentPip.jumpFabOffsetForPip({ pipVisible: false, pipMode: 'compact', pipCorner: 'bottomEnd' });
  assert.deepEqual({ ...idleYield }, { extraBottom: 0, rightOffset: 18 });

  const compactBottomRight = agentPip.jumpFabOffsetForPip({
    pipVisible: true,
    pipMode: 'compact',
    pipCorner: 'bottomEnd',
    pipWidth: 96,
  });
  assert.equal(compactBottomRight.extraBottom, 0);
  assert.ok(compactBottomRight.rightOffset >= 96 + 12 + 10);

  const compactTopRight = agentPip.jumpFabOffsetForPip({
    pipVisible: true,
    pipMode: 'compact',
    pipCorner: 'topEnd',
    pipWidth: 96,
  });
  assert.deepEqual({ ...compactTopRight }, { extraBottom: 0, rightOffset: 18 });

  const hiddenYield = agentPip.jumpFabOffsetForPip({
    pipVisible: true,
    pipMode: 'hidden',
    pipCorner: 'bottomEnd',
  });
  assert.equal(hiddenYield.extraBottom, 52);
  assert.equal(hiddenYield.rightOffset, 18);
});

test('4-corner fling projection physics and restingInsets interpolation', () => {
  const bounds = {
    width: 400,
    height: 840,
    pipWidth: 96,
    pipHeight: 206,
    margin: 12,
    top: 72,
    bottom: 112,
  };

  const br = pipPhysics.cornerPosition('bottomEnd', bounds);
  const bl = pipPhysics.cornerPosition('bottomStart', bounds);
  const tr = pipPhysics.cornerPosition('topEnd', bounds);
  const tl = pipPhysics.cornerPosition('topStart', bounds);
  assert.deepEqual({ ...tl }, { x: 12, y: 84 });
  assert.deepEqual({ ...tr }, { x: 400 - 96 - 12, y: 84 });
  assert.deepEqual({ ...bl }, { x: 12, y: 840 - 206 - 112 - 12 });
  assert.deepEqual({ ...br }, { x: 400 - 96 - 12, y: 840 - 206 - 112 - 12 });

  // Stationary release near each corner snaps to that corner
  assert.equal(pipPhysics.snapCorner(br.x - 10, br.y - 10, 0, 0, bounds), 'bottomEnd');
  assert.equal(pipPhysics.snapCorner(tl.x + 10, tl.y + 10, 0, 0, bounds), 'topStart');

  // Strong leftward & upward fling from bottomEnd projects to topStart
  assert.equal(pipPhysics.snapCorner(br.x, br.y, -1800, -2400, bounds), 'topStart');
  // Strong upward fling from bottomEnd projects to topEnd
  assert.equal(pipPhysics.snapCorner(br.x, br.y, 0, -2000, bounds), 'topEnd');
  // Strong leftward fling from bottomEnd projects to bottomStart
  assert.equal(pipPhysics.snapCorner(br.x, br.y, -1800, 0, bounds), 'bottomStart');

  // Resting insets interpolate between collapsed chrome insets and expanded safe insets
  assert.deepEqual({ ...pipPhysics.restingInsets(72, 112, 24, 16, 1) }, { top: 72, bottom: 112 });
  assert.deepEqual({ ...pipPhysics.restingInsets(72, 112, 24, 16, 0) }, { top: 24, bottom: 16 });
  assert.deepEqual({ ...pipPhysics.restingInsets(72, 112, 24, 16, 0.5) }, { top: 48, bottom: 64 });
});

test('fullscreen 1-6x zoom math, pan bounds, and letterbox-accurate normalized touch mapping', () => {
  assert.equal(pipPhysics.clampScreenZoom(0.4), 1);
  assert.equal(pipPhysics.clampScreenZoom(9.5), 6);
  assert.equal(pipPhysics.clampScreenZoom(2.5), 2.5);
  assert.equal(pipPhysics.stepScreenZoom(1, 2), 2);
  assert.equal(pipPhysics.stepScreenZoom(5, 2), 6);

  // At 1x pan is locked at origin
  assert.deepEqual({ ...pipPhysics.clampScreenPan(120, -80, 1, 400, 800) }, { x: 0, y: 0 });
  // At 3x max pan = ((3-1)*dim)/2 = dim
  assert.deepEqual({ ...pipPhysics.clampScreenPan(999, -999, 3, 400, 800) }, { x: 400, y: -800 });
  assert.deepEqual({ ...pipPhysics.clampScreenPan(120, -200, 3, 400, 800) }, { x: 120, y: -200 });

  // Letterbox contain mapping: 100x200 portrait frame inside 400x400 square stage -> fitted 200x400 centered at x=[100..300]
  assert.equal(pipPhysics.mapPreviewPointToNormalized(50, 200, 400, 400, 100, 200), null);
  assert.equal(pipPhysics.mapPreviewPointToNormalized(350, 200, 400, 400, 100, 200), null);
  const center = pipPhysics.mapPreviewPointToNormalized(200, 200, 400, 400, 100, 200);
  assert.ok(center && Math.abs(center.x - 0.5) < 0.001 && Math.abs(center.y - 0.5) < 0.001);
  const topLeft = pipPhysics.mapPreviewPointToNormalized(100, 0, 400, 400, 100, 200);
  assert.deepEqual({ ...topLeft }, { x: 0, y: 0 });

  assert.equal(pipPhysics.pinchDistance({ pageX: 0, pageY: 0 }, { pageX: 30, pageY: 40 }), 50);
});

test('closed capsule state machine switches cleanly between 显示画面 and 等你处理 and routes attention', () => {
  const normal = pipPhysics.resolveClosedPipCapsule({
    pipVisible: true,
    pipMode: 'hidden',
    attention: null,
  });
  assert.equal(normal.visible, true);
  assert.equal(normal.needsYou, false);
  assert.equal(normal.label, '显示画面');

  const urgent = pipPhysics.resolveClosedPipCapsule({
    pipVisible: true,
    pipMode: 'hidden',
    attention: 'approval',
  });
  assert.equal(urgent.visible, true);
  assert.equal(urgent.needsYou, true);
  assert.equal(urgent.label, '等你处理');

  const modes = [];
  let attentionOpened = 0;
  let audioToggled = 0;
  let fullscreenOpened = 0;
  const baseBg = {
    supported: true,
    installed: false,
    shizukuRunning: false,
    permissionGranted: true,
    connected: true,
    displayId: 5,
    frameAvailable: true,
    state: 'running',
    error: null,
  };

  const h = componentHarness(
    'components/AgentFloatingPip.tsx',
    'AgentFloatingPip',
    {
      model: agentPip.resolveAgentPipViewModel({ background: baseBg, mode: 'hidden', running: true, runBackgroundDisplayId: 5 }),
      frame: 'QUFBQQ==',
      attention: 'handoff',
      onOpenAttention: () => { attentionOpened += 1; },
      onChangeMode: (m) => modes.push(m),
      onOpenSettings: () => {},
      onOpenFullscreen: () => { fullscreenOpened += 1; },
      onStop: () => {},
      audioSupported: false,
      audioMuted: false,
      onToggleAudio: () => { audioToggled += 1; },
    },
    { '../core/agentPip': agentPip, '../core/pipPhysics': pipPhysics },
  );

  // Hidden + attention -> 等你处理, tap routes directly to attention card
  assert.match(h.text(), /等你处理/);
  h.button('等你处理，查看待处理卡片').props.onPress();
  assert.equal(attentionOpened, 1);

  // Expanded without native audio support -> NO fake audio button
  h.render({
    model: agentPip.resolveAgentPipViewModel({ background: baseBg, mode: 'expanded', running: true, runBackgroundDisplayId: 5 }),
    attention: null,
    audioSupported: false,
  });
  assert.equal(h.button('静音副屏'), undefined);
  assert.equal(h.button('恢复副屏声音'), undefined);
  h.button('全屏查看后台屏').props.onPress();
  assert.equal(fullscreenOpened, 1);

  // Expanded WITH native audio support -> real mute toggle rendered and wired
  h.render({ audioSupported: true, audioMuted: false });
  const muteBtn = h.button('静音副屏');
  assert.ok(muteBtn);
  muteBtn.props.onPress();
  assert.equal(audioToggled, 1);

  // Compact + attention -> tap jumps directly to attention card (zero buttons/text clutter)
  h.render({
    model: agentPip.resolveAgentPipViewModel({ background: baseBg, mode: 'compact', running: true, runBackgroundDisplayId: 5 }),
    attention: 'approval',
  });
  assert.equal(h.text(), '');
  const surface = h.button('后台屏等你处理，轻点查看待处理卡片');
  assert.ok(surface);
  surface.props.onPanResponderGrant({ nativeEvent: { touches: [{ pageX: 10, pageY: 10 }] } });
  surface.props.onPanResponderRelease({ nativeEvent: {} }, { dx: 0, dy: 0, vx: 0, vy: 0 });
  assert.equal(attentionOpened, 2);
});

test('AgentSidebarDrawer exposes 后台屏 › next to 进行中 when running or background display connected', () => {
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
      backgroundConnected: true,
      onClose: () => calls.push('close'),
      onCreate: () => calls.push('create'),
      onSelect: () => {},
      onBeginRename: () => {},
      onRenameTitleChange: () => {},
      onCommitRename: () => {},
      onCancelRename: () => {},
      onDelete: () => {},
      onOpenMiniApps: () => {},
      onOpenBrowser: () => {},
      onOpenFiles: () => {},
      onOpenReminders: () => {},
      onOpenBackgroundScreens: () => calls.push('screens'),
      onOpenSettings: () => {},
    },
    {
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) },
      './RureaLiveAvatar': { RureaLiveAvatar: 'RureaLiveAvatar' },
      '../core/useBrand': { useDisplayName: () => 'Rurea' },
      '../core/gesturePhysics': gesturePhysics,
      '../design/motion': { MOTION: { reducedFade: 120 }, useMotionPreference: () => false },
    },
  );

  assert.match(h.text(), /对话/);
  assert.match(h.text(), /后台屏[\s\S]*›/);
  const screensBtn = h.button('打开后台屏');
  assert.ok(screensBtn);
  screensBtn.props.onPress();
  assert.deepEqual(calls, ['close', 'screens']);
});

test('R26.2 native direct-input guardrails and UI wiring', () => {
  const policyKt = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/BackgroundDirectInputPolicy.kt');
  assert.match(policyKt, /PAYMENT_HARD_DENIED/);
  assert.match(policyKt, /PASSWORD_FIELD_BLOCKED/);
  assert.match(policyKt, /SELF_UI_WRITE_DENIED/);
  assert.match(policyKt, /displayId <= 0/);

  const controllerKt = read('android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayController.kt');
  assert.match(controllerKt, /fun injectDirectTap\(/);
  assert.match(controllerKt, /fun injectDirectSwipe\(/);
  assert.match(controllerKt, /fun injectDirectKey\(/);
  assert.match(controllerKt, /BackgroundDirectInputPolicy\.evaluate\(/);

  assert.doesNotMatch(read('src/components/AgentFloatingPip.tsx'), /Alert\.alert|LayoutAnimation|<Switch\b/);
  assert.doesNotMatch(read('src/components/BackgroundScreenFullscreenModal.tsx'), /Alert\.alert|LayoutAnimation|<Switch\b/);
});
