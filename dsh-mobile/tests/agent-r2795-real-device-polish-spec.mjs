import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import * as agentPip from '../src/core/agentPip.ts';
import * as pipPhysics from '../src/core/pipPhysics.ts';
import { componentHarness } from './support/component-harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// 1. 发送消息后去掉主聊天输入框内的「暂停/打断」按钮（保留会话流停止与旧版 ChatComposer 默认契约）
test('1. ChatComposer supports showStopButton=false for AgentButlerScreen while keeping default contract', () => {
  const composerSrc = read('src/components/ChatComposer.tsx');
  assert.match(composerSrc, /showStopButton\s*=\s*true/);
  assert.match(composerSrc, /\{running && showStopButton \?/);

  const butlerSrc = read('src/screens/AgentButlerScreen.tsx');
  assert.match(butlerSrc, /<ChatComposer[\s\S]*?showStopButton=\{false\}/);
  // 会话流内停止入口完整保留
  assert.match(butlerSrc, /<AgentStreamingReply[\s\S]*?onStop=\{stop\}/);

  const baseProps = {
    value: '',
    attachments: [],
    sending: false,
    uploading: false,
    running: true,
    maxLength: 4000,
    onChangeText: () => {},
    onAddAttachment: () => {},
    onRemoveAttachment: () => {},
    onSend: () => {},
    onStop: () => {},
  };
  const hiddenStop = componentHarness('components/ChatComposer.tsx', 'ChatComposer', {
    ...baseProps,
    showStopButton: false,
  });
  assert.equal(hiddenStop.button('打断当前回复'), undefined);

  const defaultStop = componentHarness('components/ChatComposer.tsx', 'ChatComposer', baseProps);
  assert.ok(defaultStop.button('打断当前回复'));
});

// 2. 会话页顶部人物头像框持续旋转根治（归零重启 + AppState/visible 恢复 + 与 active 解耦 + Reduce Motion）
test('2. RureaLiveAvatar resets loop drivers to 0 before restarting, handles AppState/visible resume, and decouples hero orbit from active', () => {
  const avatarSrc = read('src/components/RureaLiveAvatar.tsx');
  assert.match(avatarSrc, /AppState\.addEventListener\('change'/);
  assert.match(avatarSrc, /visible\s*=\s*true/);
  assert.match(avatarSrc, /orbitDriver\.setValue\(0\)/);
  assert.match(avatarSrc, /floatDriver\.setValue\(0\)/);
  assert.match(avatarSrc, /sparkDriver\.setValue\(0\)/);
  assert.match(avatarSrc, /petalDriver\.setValue\(0\)/);
  assert.match(avatarSrc, /resetBeforeIteration:\s*true/);
  assert.match(avatarSrc, /isInteraction:\s*false/);
  // Hero 动画 useEffect 依赖不含 active，避免发送/完成切换 running 时中断光环旋转
  const heroEffectBlock = avatarSrc.slice(
    avatarSrc.indexOf('// Hero 持续循环'),
    avatarSrc.indexOf('// Compact 头像脉动'),
  );
  assert.match(heroEffectBlock, /orbitDriver\.setValue\(0\)/);
  assert.doesNotMatch(heroEffectBlock, /,\s*active\b|\[\s*active\b/);

  const butlerSrc = read('src/screens/AgentButlerScreen.tsx');
  assert.match(butlerSrc, /<RureaLiveAvatar[\s\S]*?visible=\{visible\}/);
});

// 3. 「手机与副屏」：修复默认数字助理「打开系统设置」跳转 + 删除已废弃「弧形快捷盘」
test('3a. openAssistantSettings drops silent-fail createRequestRoleIntent and resolves prioritized Settings intents', () => {
  const moduleKt = read('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  const fnStart = moduleKt.indexOf('fun openAssistantSettings(');
  const fnEnd = moduleKt.indexOf('private val personaDocuments', fnStart);
  const fnBody = moduleKt.slice(fnStart, fnEnd);
  const fnCode = fnBody.replace(/\/\/[^\n]*/g, '');

  assert.doesNotMatch(fnCode, /createRequestRoleIntent/);
  assert.match(fnCode, /resolveActivity\(/);
  const idxVoice = fnBody.indexOf('Settings.ACTION_VOICE_INPUT_SETTINGS');
  const idxDefaultApps = fnBody.indexOf('Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS');
  const idxAppDetails = fnBody.indexOf('Settings.ACTION_APPLICATION_DETAILS_SETTINGS');
  assert.ok(idxVoice > 0 && idxDefaultApps > idxVoice && idxAppDetails > idxDefaultApps);

  // 完整保留语音助理服务声明与能力
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /RureaAssistantService/);
});

test('3b. AppAccessPanel removes deprecated 弧形快捷盘 toggle and slot editor completely', () => {
  const panelSrc = read('src/components/AppAccessPanel.tsx');
  assert.doesNotMatch(panelSrc, /弧形快捷盘|setCapsuleArc|capsuleArc|arcTitles/);
  assert.match(panelSrc, /全局悬浮胶囊/);
});

// 4. 「远程 MCP 服务」右上角「扫码」与「添加」统一为 34dp OpticalCapsule
test('4. AgentNodesScreen top bar uses equal-height 34dp OpticalCapsule for 扫码 and 添加', () => {
  const nodesSrc = read('src/screens/AgentNodesScreen.tsx');
  assert.match(nodesSrc, /import \{ OpticalCapsule \} from '\.\.\/components\/OpticalCapsule'/);
  const headerBlock = nodesSrc.slice(nodesSrc.indexOf('<Header'), nodesSrc.indexOf('<ScrollView'));
  const capsuleMatches = headerBlock.match(/<OpticalCapsule\b/g) ?? [];
  assert.equal(capsuleMatches.length, 2, 'Header right must render two OpticalCapsule buttons');
  assert.match(headerBlock, /label="扫码"[\s\S]*?height=\{34\}/);
  assert.match(headerBlock, /label=\{formOpen \? '收起' : '添加'\}[\s\S]*?height=\{34\}/);
  assert.match(headerBlock, /hitSlop=\{\{\s*top:\s*5,\s*bottom:\s*5/);
  assert.match(nodesSrc, /headerCapsuleTinted:\s*\{\s*backgroundColor:\s*C\.brandWash\s*\}/);
  assert.match(nodesSrc, /headerCapsuleNeutral:\s*\{\s*backgroundColor:\s*C\.fillControl\s*\}/);
});

// 5. 手机工作台定时提醒按钮文案瘦身为「创建」（忙碌态「创建中…」）
test('5. AgentWorkspaceScreen reminder submit CTA is slimmed to 创建 / 创建中… with comfortable HIG padding', () => {
  const wsSrc = read('src/screens/AgentWorkspaceScreen.tsx');
  assert.doesNotMatch(wsSrc, /创建本地通知提醒/);
  assert.match(wsSrc, /reminderBusy \? '创建中…' : '创建'/);
  assert.match(wsSrc, /primaryBtn:\s*\{[\s\S]*?minHeight:\s*44[\s\S]*?paddingHorizontal:\s*22/);
});

// 6. 外观与品牌「聊天显示」统一改用主题化 Switch
test('6. BrandSettingsPanel replaces custom fake switches with themed <Switch {...switchColors(C, value)} />', () => {
  const panelSrc = read('src/components/BrandSettingsPanel.tsx');
  assert.match(panelSrc, /import \{ switchColors \} from '\.\.\/design\/switchColors'/);
  assert.doesNotMatch(panelSrc, /switchTrack|switchThumb/);
  assert.match(panelSrc, /<Switch[\s\S]*?testID="chat-floating-avatar"[\s\S]*?accessibilityLabel="聊天页悬浮人物头像"[\s\S]*?\{\.\.\.switchColors\(C,\s*floatingAvatar\)\}/);
  assert.match(panelSrc, /<Switch[\s\S]*?testID="chat-compact-mode"[\s\S]*?accessibilityLabel="精简模式"[\s\S]*?\{\.\.\.switchColors\(C,\s*compactMode\)\}/);
});

// 7. 副屏小窗缩小后的「显示画面」胶囊支持自由拖动 + 双向原位锚定
test('7. AgentFloatingPip minimized capsule shares corner anchor bidirectionally and drags across corners', () => {
  const viewport = { width: 400, height: 860, top: 88, bottom: 120 };
  const capsuleBounds = pipPhysics.resolveClosedCapsuleBounds({
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    top: viewport.top,
    bottom: viewport.bottom,
    margin: agentPip.PIP_EDGE_MARGIN,
    capsuleWidth: 108,
    capsuleHeight: 38,
  });
  const topStartPos = pipPhysics.cornerPosition('topStart', capsuleBounds);
  const bottomStartPos = pipPhysics.cornerPosition('bottomStart', capsuleBounds);
  assert.equal(topStartPos.x, agentPip.PIP_EDGE_MARGIN);
  assert.equal(topStartPos.y, viewport.top + agentPip.PIP_EDGE_MARGIN);
  assert.equal(bottomStartPos.x, agentPip.PIP_EDGE_MARGIN);
  assert.ok(bottomStartPos.y > topStartPos.y + 400);

  const corners = [];
  const modes = [];
  const baseBg = {
    supported: true,
    installed: false,
    shizukuRunning: false,
    permissionGranted: true,
    connected: true,
    displayId: 9,
    frameAvailable: true,
    state: 'running',
    error: null,
  };
  const h = componentHarness(
    'components/AgentFloatingPip.tsx',
    'AgentFloatingPip',
    {
      model: agentPip.resolveAgentPipViewModel({ background: baseBg, mode: 'hidden', running: true, runBackgroundDisplayId: 9 }),
      frame: 'QUFBQQ==',
      corner: 'topStart',
      viewport,
      onChangeCorner: (next) => corners.push(next),
      onChangeMode: (next) => modes.push(next),
      onOpenSettings: () => {},
      onStop: () => {},
    },
    { '../core/agentPip': agentPip, '../core/pipPhysics': pipPhysics },
  );

  // 最小化胶囊在 topStart 原位出现，并支持拖拽到 bottomStart
  const anchorNode = h.nodes().find((node) => node.props?.testID === 'pip-closed-capsule-anchor');
  assert.ok(anchorNode, 'Minimized capsule must render inside shared draggable Animated anchor');
  assert.equal(anchorNode.props.onMoveShouldSetPanResponder({}, { dx: 2, dy: 2 }), false);
  assert.equal(anchorNode.props.onMoveShouldSetPanResponder({}, { dx: 0, dy: 24 }), true);

  anchorNode.props.onPanResponderGrant({ nativeEvent: {} }, { dx: 0, dy: 0 });
  anchorNode.props.onPanResponderMove({ nativeEvent: {} }, { dx: 0, dy: 620 });
  anchorNode.props.onPanResponderRelease({ nativeEvent: {} }, { dx: 0, dy: 620, vx: 0, vy: 0.4 });
  assert.deepEqual(corners, ['bottomStart']);

  // 轻点胶囊原位展开小窗
  h.button('显示画面，重新打开副屏小窗').props.onPress();
  assert.deepEqual(modes, ['compact']);
});

// 8. 桌面悬浮小圆点：写条消息带截图进草稿 + Android 14+ BAL 合规拉起/通知兜底 + 按住说话与教 Rurea 根治
test('8. Global floating capsule carries tray screenshots on 写条消息, uses BAL-compliant PendingIntent + fallback notification, and fixes voice/teach', () => {
  const controllerKt = read('android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt');
  // 8.1 写条消息在有收集篮素材时走 dispatch("", draft = true)，并移除重复的「带素材进草稿」
  assert.doesNotMatch(controllerKt, /"带素材进草稿"/);
  assert.match(controllerKt, /if \(running\) "快捷插话" else "写条消息"[\s\S]*?if \(tray\.items\.isNotEmpty\(\)\) dispatch\("", draft = true\) else open\("compose"\)/);

  // 8.2 & 8.4 RureaOverlayInbox 使用 Android 14+ PendingIntent + MODE_BACKGROUND_ACTIVITY_START_ALLOWED + 前台校验与高优可点击通知兜底
  const inboxKt = read('android/app/src/main/java/com/dshpocket/agent/RureaOverlayInbox.kt');
  assert.match(inboxKt, /PendingIntent\.getActivity/);
  assert.match(inboxKt, /MODE_BACKGROUND_ACTIVITY_START_ALLOWED/);
  assert.match(inboxKt, /RuntimeSupervisor\.isAppForeground\(\)/);
  assert.match(inboxKt, /postFallbackNotification/);
  assert.match(inboxKt, /后台弹出界面/);
  assert.match(inboxKt, /onLaunchBlocked/);
  assert.match(controllerKt, /onLaunchBlocked\s*=\s*\{/);

  // 8.3 按住说话短按提示、识别中提示、空转写不静默关闭、缺权限/缺识别服务有清晰引导
  assert.match(controllerKt, /请按住「按住说话」不松手说话/);
  assert.match(controllerKt, /正在识别语音…/);
  assert.match(controllerKt, /未识别到语音/);
  assert.match(controllerKt, /open\("voice_permission"/);

  const routerKt = read('android/app/src/main/java/com/dshpocket/agent/VoiceRecognitionRouter.kt');
  assert.match(routerKt, /hasFallback/);
  assert.match(routerKt, /error\(NEEDS_PACK\)/);

  const mainActivityKt = read('android/app/src/main/java/com/dshpocket/MainActivity.kt');
  assert.match(mainActivityKt, /EXTRA_OVERLAY_ROUTE/);

  const butlerSrc = read('src/screens/AgentButlerScreen.tsx');
  assert.match(butlerSrc, /next\.route === 'voice_permission'/);
  assert.match(butlerSrc, /next\.route === 'teach'/);
});

// 9. 安全红线与零外部参考名审计
test('9. R27.9.5 touched files contain zero Alert.alert and zero external reference identifiers', () => {
  const touched = [
    'src/components/ChatComposer.tsx',
    'src/components/RureaLiveAvatar.tsx',
    'src/components/AppAccessPanel.tsx',
    'src/components/BrandSettingsPanel.tsx',
    'src/components/AgentFloatingPip.tsx',
    'src/core/pipPhysics.ts',
    'src/core/rureaR21.ts',
    'src/screens/AgentButlerScreen.tsx',
    'src/screens/AgentNodesScreen.tsx',
    'src/screens/AgentWorkspaceScreen.tsx',
    'android/app/src/main/java/com/dshpocket/MainActivity.kt',
    'android/app/src/main/java/com/dshpocket/agent/AgentModule.kt',
    'android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt',
    'android/app/src/main/java/com/dshpocket/agent/RureaOverlayInbox.kt',
    'android/app/src/main/java/com/dshpocket/agent/VoiceRecognitionRouter.kt',
  ];
  const forbidden = new RegExp(['open' + 'claw', 'claw' + 'dbot', 'auto' + 'glm'].join('|'), 'i');
  for (const rel of touched) {
    const text = read(rel);
    assert.doesNotMatch(text, forbidden, `${rel} must not contain external reference names`);
    if (rel.endsWith('.ts') || rel.endsWith('.tsx')) {
      assert.doesNotMatch(text, /\bAlert\s*\.\s*alert\b/, `${rel} must not use Alert.alert`);
    }
  }
});
