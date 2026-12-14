/**
 * Rurea Built-in Shizuku-free Background Display regression tests (agent-r6).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const agentRecovery = loadSource('core/agentRecovery.ts');
const agentPip = loadSource('core/agentPip.ts');
const {
  classifyAgentFailure,
  canStopBackgroundDisplay,
  isBackgroundFailureState,
} = agentRecovery;
const {
  COMPACT_PIP_DIMENSIONS,
  EXPANDED_PIP_DIMENSIONS,
  HIDDEN_PIP_DIMENSIONS,
  framePollIntervalForPip,
  hasActiveScreenControlEvent,
  isScreenControlToolName,
  nextPipModeOnToggleZoom,
  resolveAgentPipViewModel,
} = agentPip;

test('Gradle & native :adb-pairing module configuration matches BoringSSL Prefab requirements', () => {
  const settingsGradle = read('android/settings.gradle');
  assert.match(settingsGradle, /include\s+':adb-pairing'/);

  const pairingBuild = read('android/adb-pairing/build.gradle');
  assert.match(pairingBuild, /id\s+'com\.android\.library'/);
  assert.match(pairingBuild, /prefab\s+true/);
  assert.match(pairingBuild, /path\s+'src\/main\/cpp\/CMakeLists\.txt'/);
  assert.match(pairingBuild, /io\.github\.vvb2060\.ndk:boringssl:/);

  const cmake = read('android/adb-pairing/src/main/cpp/CMakeLists.txt');
  assert.match(cmake, /find_package\(boringssl\s+REQUIRED\s+CONFIG\)/);
  assert.match(cmake, /add_library\(dsh-adb-pairing\s+SHARED/);
  assert.match(cmake, /boringssl::crypto_static/);

  const cpp = read('android/adb-pairing/src/main/cpp/adb_pairing.cpp');
  for (const symbol of [
    'SPAKE2_CTX_new',
    'SPAKE2_generate_msg',
    'SPAKE2_process_msg',
    'HKDF',
    'EVP_aead_aes_128_gcm',
    'OPENSSL_cleanse',
  ]) {
    assert.ok(cpp.includes(symbol), `Expected BoringSSL symbol ${symbol} in adb_pairing.cpp`);
  }

  for (const rel of [
    'android/adb-pairing/src/main/java/com/dshpocket/adbpairing/AdbPairingContext.kt',
    'android/adb-pairing/src/main/java/com/dshpocket/adbpairing/AdbPublicKeyEncoder.kt',
    'android/adb-pairing/src/main/java/com/dshpocket/adbpairing/X509SelfSignedCert.kt',
    'android/adb-pairing/src/main/java/com/dshpocket/adbpairing/AdbWireProtocol.kt',
  ]) {
    assert.ok(fs.existsSync(path.join(repoRoot, rel)), `Missing ${rel}`);
  }
});

test('App dependencies, Manifest provider, and ProGuard keep rules are wired safely', () => {
  const appBuild = read('android/app/build.gradle');
  assert.match(appBuild, /implementation\s+project\(':adb-pairing'\)/);
  assert.match(appBuild, /org\.conscrypt:conscrypt-android:/);

  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /com\.dshpocket\.agent\.background\.BackgroundDisplayBinderProvider/);
  assert.match(manifest, /\$\{applicationId\}\.rurea\.bgdisplay/);
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
  assert.doesNotMatch(manifest, /android:usesCleartextTraffic="true"/);

  const proguard = read('android/app/proguard-rules.pro');
  assert.match(proguard, /com\.dshpocket\.agent\.background\.BackgroundDisplayDaemon/);
  assert.match(proguard, /com\.dshpocket\.agent\.background\.BackgroundDisplayUserService/);
  assert.match(proguard, /com\.dshpocket\.agent\.background\.BackgroundDisplayBinderProvider/);
});

test('BackgroundDisplayBinderProvider enforces UID gate, constant-time token compare, and single-use consumption', () => {
  const provider = read(
    'android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayBinderProvider.kt',
  );
  assert.match(provider, /Binder\.getCallingUid\(\)/);
  assert.match(provider, /Process\.SHELL_UID/);
  assert.match(provider, /callerUid\s*!=\s*0/);
  assert.match(provider, /MessageDigest\.isEqual\(/);
  assert.match(provider, /pendingSession\s*=\s*null/);
  assert.match(provider, /SecurityException/);
});

test('Minimal-privilege daemon, ADB key storage, pairing client, and mDNS discovery are complete', () => {
  const daemon = read(
    'android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayDaemon.kt',
  );
  assert.match(daemon, /com\.android\.shell/);
  assert.match(daemon, /BackgroundDisplayUserService/);
  assert.match(daemon, /METHOD_REGISTER_BINDER/);
  assert.match(daemon, /linkToDeath/);

  const adbKey = read(
    'android/app/src/main/java/com/dshpocket/agent/background/adb/AdbKey.kt',
  );
  assert.match(adbKey, /AndroidKeyStore/);
  assert.match(adbKey, /BLOCK_MODE_GCM/);
  assert.match(adbKey, /Conscrypt\.newProvider/);

  const pairing = read(
    'android/app/src/main/java/com/dshpocket/agent/background/adb/AdbPairingClient.kt',
  );
  assert.match(pairing, /Conscrypt\.exportKeyingMaterial/);
  assert.match(pairing, /adb-label\\u0000/);
  assert.match(pairing, /AdbPairingContext\.createClient/);

  const discovery = read(
    'android/app/src/main/java/com/dshpocket/agent/background/adb/AdbMdnsDiscovery.kt',
  );
  assert.match(discovery, /_adb-tls-pairing\._tcp/);
  assert.match(discovery, /_adb-tls-connect\._tcp/);
  assert.match(discovery, /registerServiceInfoCallback/);
});

test('Controller, RN bridge, TypeScript types, and UI isolate useApp() while preserving C4 controls', () => {
  const controller = read(
    'android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayController.kt',
  );
  for (const field of [
    '"backend"',
    '"builtinAvailable"',
    '"builtinPaired"',
    '"pairingPort"',
    '"connectPort"',
    '"discovering"',
  ]) {
    assert.ok(controller.includes(field), `Controller status() missing ${field}`);
  }
  assert.match(controller, /BackendMode\.BUILTIN/);
  assert.match(controller, /BackendMode\.SHIZUKU/);
  assert.match(controller, /remote\.destroy\(\)/);

  const moduleKt = read('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  const agentTs = read('src/core/agent.ts');
  for (const fn of [
    'backgroundStartDiscovery',
    'backgroundStopDiscovery',
    'backgroundPairWireless',
    'backgroundConnectBuiltin',
    'openWirelessDebuggingSettings',
  ]) {
    assert.ok(moduleKt.includes(fn), `AgentModule missing ${fn}`);
    assert.ok(agentTs.includes(fn), `src/core/agent.ts missing ${fn}`);
  }

  const screenTsx = read('src/screens/BackgroundDisplayScreen.tsx');
  assert.doesNotMatch(screenTsx, /\buseApp\b/);
  assert.ok(screenTsx.includes('canStopBackgroundDisplay(status)'));
  assert.ok(screenTsx.includes('agentClient.backgroundRetry()'));
  assert.ok(screenTsx.includes('取消连接'));
  assert.ok(screenTsx.includes('停止并释放'));
  assert.ok(screenTsx.includes('完成配对'));
  assert.ok(screenTsx.includes('唤醒后台虚拟屏'));
  assert.ok(screenTsx.includes('打开无线调试设置'));
  assert.ok(screenTsx.includes('backgroundStartDiscovery'));
  assert.ok(screenTsx.includes('backgroundStopDiscovery'));
});

test('Shizuku status reads cached snapshots and delegates probes and teardown to the bind worker', () => {
  const controller = read('android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayController.kt');
  const status = controller.slice(controller.indexOf('    fun status()'), controller.indexOf('    fun setTcpKeepaliveEnabled('));
  assert.match(status, /val shizuku = shizukuStatus/);
  assert.match(status, /maybeRefreshShizukuAsync\(\)/);
  assert.doesNotMatch(status, /Shizuku\.|packageManager|\.getSystemService\(|refreshShizukuStatus\(/);
  assert.match(controller, /addBinderReceivedListenerSticky\(binderReceived, bindHandler\)/);
  assert.match(controller, /addBinderDeadListener\(binderDead, bindHandler\)/);
  assert.match(controller, /addRequestPermissionResultListener\(permissionResult, bindHandler\)/);
  assert.match(controller, /bindHandler\.postDelayed\(runnable, delayMs\)[\s\S]*private fun cancelPermissionWatch/);
  assert.match(controller, /if \(permissionLost\) "permission_revoked"/);
  assert.equal(canStopBackgroundDisplay({ connected: false, state: 'starting' }), true);
});

test('R6 gates 5555 promotion and connection on the preference while still reporting a listening port', () => {
  const native = 'android/app/src/main/java/com/dshpocket/agent/background/';
  const store = read(`${native}BackgroundModeStore.kt`);
  const controller = read(`${native}BackgroundDisplayController.kt`);
  const adb = read(`${native}adb/AdbClient.kt`);
  assert.match(store, /prefs\.getBoolean\(KEY_TCP_KEEPALIVE_ENABLED, true\)/);
  assert.match(store, /fun setTcpKeepaliveEnabled[\s\S]*synchronized\(tcpKeepaliveLock\)[\s\S]*putBoolean\(KEY_TCP_KEEPALIVE_ENABLED, value\)/);
  assert.match(store, /fun sendIfTcpKeepaliveEnabled[^\n]+synchronized\(tcpKeepaliveLock\)[\s\S]*if \(!tcpKeepaliveEnabled\(\)\) return@synchronized false\s+send\(\)/);
  assert.match(controller, /if \(modeStore\.tcpKeepaliveEnabled\(\) && endpoint\.port != 5555 && !probeTcpKeepalive\(\)\) \{[\s\S]*client\.enableTcpip\(5555, 4_000, modeStore::sendIfTcpKeepaliveEnabled\)/);
  assert.match(adb, /val sent = sendIfEnabled \{\s*writePacket\([\s\S]*tcpip:\$tcpPort[\s\S]*if \(!sent\) return false/);
  assert.match(controller, /eligibleEndpoint\(mdnsStatus\.connect\) \?: eligibleEndpoint\(cachedFallbackEndpoint\)/);
  assert.match(controller, /client\.connect\(8_000, requireTls = !modeStore\.tcpKeepaliveEnabled\(\)\)/);
  assert.match(adb, /check\(!requireTls \|\| tlsActive\)/);
  assert.match(controller, /endpoint\?\.takeIf \{ it\.port != 5555 \|\| modeStore\.tcpKeepaliveEnabled\(\) \}/);
  assert.match(controller, /\.put\("tcpKeepaliveActive", tcpKeepaliveActive\)/);
  assert.match(controller, /\.put\("tcpKeepaliveEnabled", keepaliveEnabled\)/);
});

test('R6 switch shows saved preference separately from an already-listening port', async () => {
  const calls = [];
  const background = {
    supported: true, installed: false, shizukuRunning: false, permissionGranted: false,
    connected: false, displayId: -1, frameAvailable: false, state: 'idle', error: null,
    wifiConnected: false, tcpKeepaliveActive: true, builtinPaired: true,
  };
  const agentClient = {
    getBackgroundAutoStart: async () => ({ enabled: false }),
    backgroundStartDiscovery: async () => undefined,
    backgroundStatus: async () => background,
    backgroundStart: async () => ({ ...background, tcpKeepaliveEnabled: true }),
    async setBackgroundTcpKeepalive(enabled) {
      calls.push(enabled);
      return { ...background, tcpKeepaliveEnabled: enabled };
    },
  };
  const h = componentHarness('screens/BackgroundDisplayScreen.tsx', 'BackgroundDisplayScreen', {}, {
    '../components/Header': { Header: 'Header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/ui': { SectionLabel: 'SectionLabel' },
    '../core/agent': { agentClient },
    '../core/agentCapabilities': {},
    '../core/agentRecovery': agentRecovery,
  });
  const keepaliveSwitch = () => h.nodes().find((node) => node.type === 'Switch' && node.props.accessibilityLabel === '离开 Wi-Fi 后继续使用副屏');
  assert.equal(keepaliveSwitch().props.disabled, true);
  h.effects[0]();
  const cleanup = h.effects[1]();
  await new Promise((resolve) => setImmediate(resolve));
  cleanup();
  h.render();
  const start = h.button('唤醒后台虚拟屏');
  assert.ok(start);
  start.props.onPress();
  await new Promise((resolve) => setImmediate(resolve));
  h.render();
  assert.equal(keepaliveSwitch().props.disabled, false);
  assert.equal(keepaliveSwitch().props.value, true);
  assert.match(h.text(), /移动数据可用/);
  assert.match(h.text(), /公共网络.*其他设备可能发现此连接/);

  await keepaliveSwitch().props.onValueChange(false);
  h.render();
  assert.equal(keepaliveSwitch().props.value, false);
  assert.match(h.text(), /已停止自动开启。已有连接会在重启手机或关闭无线调试后彻底关闭/);
  assert.doesNotMatch(h.text(), /移动数据可用/);

  await keepaliveSwitch().props.onValueChange(true);
  h.render();
  assert.equal(keepaliveSwitch().props.value, true);
  assert.doesNotMatch(h.text(), /已停止自动开启/);
  assert.deepEqual(calls, [false, true]);
});

test('background poll retains a manual pairing failure until built-in pairing recovers', async () => {
  const message = 'Pairing endpoint not found';
  const waiting = {
    supported: true, installed: false, shizukuRunning: false, permissionGranted: false,
    connected: false, displayId: -1, frameAvailable: false, state: 'idle', error: null,
    backend: 'none', wifiConnected: true, builtinPaired: false,
  };
  let status = waiting;
  const agentClient = {
    backgroundStatus: async () => status,
    backgroundPairWireless: async () => { throw new Error(message); },
  };
  const h = componentHarness('screens/BackgroundDisplayScreen.tsx', 'BackgroundDisplayScreen', {}, {
    '../components/Header': { Header: 'Header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/ui': { SectionLabel: 'SectionLabel' },
    '../core/agent': { agentClient },
    '../core/agentCapabilities': {},
    '../core/agentRecovery': agentRecovery,
  });
  async function refreshOnce() {
    const cleanup = h.effects[1]();
    await new Promise((resolve) => setImmediate(resolve));
    cleanup();
    h.render();
  }

  await refreshOnce();
  h.button('展开高级选项与诊断').props.onPress();
  h.render();
  h.button('无线调试 6 位配对码').props.onChangeText('123456');
  h.render();
  await h.button('完成无线调试配对').props.onPress();
  await refreshOnce();
  assert.match(h.text(), /Pairing endpoint not found/);

  status = { ...waiting, backend: 'builtin', builtinPaired: true };
  await refreshOnce();
  assert.match(h.text(), /Pairing endpoint not found/);

  status = { ...status, connected: true, displayId: 2, state: 'running' };
  await refreshOnce();
  assert.doesNotMatch(h.text(), /Pairing endpoint not found/);
  assert.match(h.text(), /running/);

  status = { ...status, error: 'New backend failure' };
  await refreshOnce();
  assert.match(h.text(), /New backend failure/);
});

test('agentRecovery classifies built-in setup states without regressing C4 Shizuku rules', () => {
  assert.equal(isBackgroundFailureState('wireless_setup_required'), true);
  assert.equal(isBackgroundFailureState('wireless_connect_required'), true);
  assert.equal(
    canStopBackgroundDisplay({ connected: false, state: 'wireless_setup_required' }),
    true,
  );

  const setupPlan = classifyAgentFailure({
    raw: 'BACKGROUND_NOT_READY',
    source: 'action',
    background: {
      supported: true,
      installed: false,
      shizukuRunning: false,
      permissionGranted: false,
      connected: false,
      displayId: -1,
      frameAvailable: false,
      state: 'wireless_setup_required',
      error: null,
    },
  });
  assert.equal(setupPlan.category, 'background_display');
  assert.equal(setupPlan.title, '需要完成内置无线调试配对');
  assert.equal(setupPlan.actions[0].id, 'open_background');

  const connectPlan = classifyAgentFailure({
    raw: 'BACKGROUND_NOT_READY',
    source: 'action',
    background: {
      supported: true,
      installed: false,
      shizukuRunning: false,
      permissionGranted: false,
      connected: false,
      displayId: -1,
      frameAvailable: false,
      state: 'wireless_connect_required',
      error: null,
    },
  });
  assert.equal(connectPlan.category, 'background_display');
  assert.equal(connectPlan.title, '需要开启无线调试开关');
  assert.equal(connectPlan.actions[0].id, 'retry_background');

  // Legacy C4 invariant: uninstalled Shizuku with state 'shizuku_not_running' unchanged.
  const legacyPlan = classifyAgentFailure({
    raw: 'BACKGROUND_NOT_READY',
    source: 'action',
    background: {
      supported: true,
      installed: false,
      shizukuRunning: false,
      permissionGranted: false,
      connected: false,
      displayId: -1,
      frameAvailable: false,
      state: 'shizuku_not_running',
      error: null,
    },
  });
  assert.equal(legacyPlan.title, '未安装 Shizuku');
});

test('agentPip models on-demand visibility, compact/expanded/hidden modes, and frame polling', () => {
  assert.equal(isScreenControlToolName('phone_open'), true);
  assert.equal(isScreenControlToolName('phone_tap'), true);
  assert.equal(isScreenControlToolName('workspace_read'), false);
  assert.equal(isScreenControlToolName('memory_save'), false);

  assert.equal(
    hasActiveScreenControlEvent([
      { seq: 1, type: 'tool_started', toolName: 'workspace_read', status: null, detail: '', at: 1 },
    ]),
    false,
  );
  assert.equal(
    hasActiveScreenControlEvent([
      { seq: 1, type: 'tool_started', toolName: 'phone_open', status: null, detail: '', at: 1 },
    ]),
    true,
  );

  // Idle normal chat -> floating PiP is completely hidden.
  const idleVm = resolveAgentPipViewModel({
    background: {
      supported: true,
      installed: false,
      shizukuRunning: false,
      permissionGranted: false,
      connected: false,
      displayId: -1,
      frameAvailable: false,
      state: 'idle',
      error: null,
    },
    mode: 'compact',
    running: true,
  });
  assert.equal(idleVm.visible, false);
  assert.equal(
    framePollIntervalForPip({
      visible: idleVm.visible,
      connected: idleVm.connected,
      mode: idleVm.mode,
      isAgentOperating: idleVm.isAgentOperating,
    }),
    null,
  );

  // Active on-demand virtual display in compact mode (frameless 96dp / 220dp dimensions).
  assert.equal(COMPACT_PIP_DIMENSIONS.cardWidth, COMPACT_PIP_DIMENSIONS.viewportWidth);
  assert.equal(EXPANDED_PIP_DIMENSIONS.cardWidth, EXPANDED_PIP_DIMENSIONS.viewportWidth);
  assert.equal(COMPACT_PIP_DIMENSIONS.cardWidth, 96);
  assert.equal(EXPANDED_PIP_DIMENSIONS.cardWidth, 220);

  const compactVm = resolveAgentPipViewModel({
    background: {
      supported: true,
      installed: false,
      shizukuRunning: false,
      permissionGranted: true,
      connected: true,
      displayId: 7,
      frameAvailable: true,
      state: 'running',
      error: null,
    },
    mode: 'compact',
    running: true,
    runBackgroundDisplayId: 7,
    latestEventLabel: '打开应用 com.android.settings',
    screenAspectRatio: 2408 / 1080,
  });
  assert.equal(compactVm.visible, true);
  assert.equal(compactVm.isAgentOperating, true);
  assert.equal(compactVm.title, '副屏 #7');
  assert.match(compactVm.statusLabel, /执行中/);
  assert.deepEqual({ ...compactVm.dimensions }, {
    cardWidth: 96,
    viewportWidth: 96,
    viewportHeight: 214,
  });
  assert.equal(nextPipModeOnToggleZoom('compact'), 'expanded');
  assert.equal(nextPipModeOnToggleZoom('expanded'), 'compact');

  const expandedVm = resolveAgentPipViewModel({
    background: {
      supported: true,
      installed: false,
      shizukuRunning: false,
      permissionGranted: true,
      connected: true,
      displayId: 7,
      frameAvailable: true,
      state: 'running',
      error: null,
    },
    mode: 'expanded',
    running: false,
  });
  assert.deepEqual(expandedVm.dimensions, EXPANDED_PIP_DIMENSIONS);
  assert.equal(
    framePollIntervalForPip({
      visible: expandedVm.visible,
      connected: expandedVm.connected,
      mode: expandedVm.mode,
      isAgentOperating: expandedVm.isAgentOperating,
    }),
    650,
  );

  const hiddenVm = resolveAgentPipViewModel({
    background: {
      supported: true,
      installed: false,
      shizukuRunning: false,
      permissionGranted: true,
      connected: true,
      displayId: 7,
      frameAvailable: true,
      state: 'running',
      error: null,
    },
    mode: 'hidden',
    running: true,
    runBackgroundDisplayId: 7,
  });
  assert.deepEqual(hiddenVm.dimensions, HIDDEN_PIP_DIMENSIONS);
  assert.equal(
    framePollIntervalForPip({
      visible: hiddenVm.visible,
      connected: hiddenVm.connected,
      mode: hiddenVm.mode,
      isAgentOperating: hiddenVm.isAgentOperating,
    }),
    null,
  );
});

test('AgentFloatingPip switches between compact, expanded, and hidden modes and triggers stop/settings', () => {
  const modeHistory = [];
  let settingsOpened = 0;
  let stopped = 0;

  const baseBg = {
    supported: true,
    installed: false,
    shizukuRunning: false,
    permissionGranted: true,
    connected: true,
    displayId: 7,
    frameAvailable: true,
    state: 'running',
    error: null,
  };

  const compactModel = resolveAgentPipViewModel({
    background: baseBg,
    mode: 'compact',
    running: true,
    runBackgroundDisplayId: 7,
    latestEventLabel: '打开设置',
  });

  const h = componentHarness(
    'components/AgentFloatingPip.tsx',
    'AgentFloatingPip',
    {
      model: compactModel,
      frame: 'QUFBQQ==',
      busy: false,
      onChangeMode: (m) => modeHistory.push(m),
      onOpenSettings: () => { settingsOpened += 1; },
      onStop: () => { stopped += 1; },
    },
    { '../core/agentPip': agentPip },
  );

  // Compact mode -> pure live screen with zero buttons and zero text badges.
  assert.equal(h.text(), '');
  assert.equal(h.button('关闭小窗'), undefined);
  assert.equal(h.button('停止后台屏'), undefined);

  // Compact idle mode -> still zero overlay clutter text when screenshot is present.
  const compactIdleModel = resolveAgentPipViewModel({
    background: baseBg,
    mode: 'compact',
    running: false,
  });
  h.render({ model: compactIdleModel });
  assert.equal(h.text(), '');

  // Restore operating compact mode and test tap-to-expand.
  h.render({ model: compactModel });
  h.render({ model: { ...compactModel, visible: false, connected: false, displayId: -1 } });
  h.render({ model: compactModel });

  // Tap compact 96dp PiP -> expanded
  const compactSurface = h.button('副屏小窗，轻点展开或拖动吸附到四角');
  assert.ok(compactSurface);
  compactSurface.props.onPanResponderGrant({ nativeEvent: { touches: [{ pageX: 1, pageY: 1 }] } });
  compactSurface.props.onPanResponderRelease({ nativeEvent: {} }, { dx: 0, dy: 0, vx: 0, vy: 0 });
  assert.deepEqual(modeHistory, ['expanded']);

  // Re-render in expanded mode -> controls appear only when expanded
  const expandedModel = resolveAgentPipViewModel({
    background: baseBg,
    mode: 'expanded',
    running: false,
  });
  h.render({ model: expandedModel });

  const hideBtn = h.button('关闭小窗');
  assert.ok(hideBtn);
  hideBtn.props.onPress();
  assert.deepEqual(modeHistory, ['expanded', 'hidden']);

  const collapseBtn = h.button('收起小窗');
  assert.ok(collapseBtn);
  collapseBtn.props.onPress();
  assert.equal(modeHistory[modeHistory.length - 1], 'compact');

  const fullscreenBtn = h.button('全屏查看后台屏');
  assert.ok(fullscreenBtn);
  fullscreenBtn.props.onPress();
  assert.equal(settingsOpened, 1);

  const stopBtn = h.button('停止后台屏');
  assert.ok(stopBtn);
  stopBtn.props.onPress();
  assert.equal(stopped, 1);

  // Re-render in hidden pill mode -> bottom-right glass capsule 「显示画面」 restores compact
  const hiddenModel = resolveAgentPipViewModel({
    background: baseBg,
    mode: 'hidden',
    running: true,
    runBackgroundDisplayId: 7,
  });
  h.render({ model: hiddenModel });
  assert.match(h.text(), /显示画面/);
  const restoreBtn = h.button('显示画面，重新打开副屏小窗');
  assert.ok(restoreBtn);
  restoreBtn.props.onPress();
  assert.equal(modeHistory[modeHistory.length - 1], 'compact');

  // Re-render when idle -> nothing rendered
  const idleModel = resolveAgentPipViewModel({
    background: { ...baseBg, connected: false, displayId: -1, state: 'idle' },
    mode: 'compact',
    running: false,
  });
  h.render({ model: idleModel });
  assert.equal(h.text(), '');
});

test('On-demand lazy background display activation is wired in AgentRuntime and AgentButlerScreen', () => {
  const runtimeKt = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  assert.match(runtimeKt, /ON_DEMAND_DISPLAY_TOOLS/);
  assert.match(runtimeKt, /BackgroundDisplayController\.get\(app\)\s*\.startAndWait\(/);
  const preApproval = runtimeKt.slice(runtimeKt.indexOf('preApproval = preApproval@'), runtimeKt.indexOf('preExecute ='));
  assert.match(preApproval, /call\.name in ON_DEMAND_DISPLAY_TOOLS && PhoneBridge\.runBackgroundLost\(\)[\s\S]*?return@preApproval ToolOutput\(ToolStatus\.ERROR, "BACKGROUND_DISPLAY_LOST"\)[\s\S]*?\.startAndWait\(/);
  assert.match(runtimeKt, /override fun beforeTool\(call: ToolCall\): Boolean \{[\s\S]+?acquirePhone\(id, call, backgroundExpected\)[\s\S]+?return this@AgentRuntime\.beforeStep\(reportBackgroundLoss = call\.name in ON_DEMAND_DISPLAY_TOOLS\)/);
  assert.match(runtimeKt, /if \(scheduler\.owns\(runId\) && PhoneBridge\.runBackgroundLost\(\)\) \{\s*if \(activeUnattended\) return true\s*backgroundLost = true[\s\S]*?if \(reportBackgroundLoss\) return true/);

  const butlerTsx = read('src/screens/AgentButlerScreen.tsx');
  assert.match(butlerTsx, /<AgentFloatingPip\b/);
  assert.doesNotMatch(butlerTsx, /agentClient\.backgroundArm\(\)/);
  assert.doesNotMatch(butlerTsx, /\buseApp\b/);

  const pipTsx = read('src/components/AgentFloatingPip.tsx');
  assert.doesNotMatch(pipTsx, /\buseApp\b/);
  assert.match(pipTsx, /resizeMode="contain"/);
  assert.doesNotMatch(pipTsx, /borderWidth:\s*1\b/);
  assert.doesNotMatch(pipTsx, /rgba\(15,\s*23,\s*42/);

  // Native Dynamic Island overlay + RN theme sync across warm / light / dark palettes.
  const overlayKt = read('android/app/src/main/java/com/dshpocket/agent/AgentOverlayController.kt');
  assert.match(overlayKt, /WARM_PALETTE/);
  assert.match(overlayKt, /LIGHT_PALETTE/);
  assert.match(overlayKt, /DARK_PALETTE/);
  assert.match(overlayKt, /fun saveThemeMode\(/);
  assert.match(overlayKt, /fun resolveThemeMode\(/);
  assert.match(overlayKt, /removeViewImmediate\(/);
  assert.match(overlayKt, /RureaOverlayNoAnimation/);

  const moduleKt = read('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  assert.match(moduleKt, /fun setOverlayTheme\(/);

  const rureaApp = read('src/rurea/RureaApp.tsx');
  assert.match(rureaApp, /setOverlayTheme\(tv\.resolvedMode\)/);
  assert.doesNotMatch(rureaApp, /context\/AppContext/);
});

test('Zero-PC notification-shade RemoteInput pairing and local 5555 5G keepalive are wired end-to-end', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android\.permission\.ACCESS_NETWORK_STATE/);
  assert.match(manifest, /com\.dshpocket\.agent\.background\.BackgroundPairingReceiver/);

  const pairingNotif = read(
    'android/app/src/main/java/com/dshpocket/agent/background/BackgroundPairingNotification.kt',
  );
  assert.match(pairingNotif, /RemoteInput\.Builder\(/);
  assert.match(pairingNotif, /PendingIntent\.FLAG_MUTABLE/);
  assert.match(pairingNotif, /ACTION_SUBMIT_PAIR_CODE/);
  assert.match(pairingNotif, /submitNotificationPairCode/);

  const adbClient = read(
    'android/app/src/main/java/com/dshpocket/agent/background/adb/AdbClient.kt',
  );
  assert.match(adbClient, /fun enableTcpip\(/);
  assert.match(adbClient, /tcpip:\$tcpPort\\u0000/);

  const controller = read(
    'android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayController.kt',
  );
  for (const field of [
    '"wifiConnected"',
    '"tcpKeepaliveActive"',
    '"pairingGuideActive"',
    '"notificationsEnabled"',
  ]) {
    assert.ok(controller.includes(field), `Controller status() missing ${field}`);
  }
  assert.match(controller, /client\.enableTcpip\(5555/);
  assert.match(controller, /fun startPairingGuide\(\)/);
  assert.match(controller, /fun stopPairingGuide\(\)/);
  assert.match(controller, /fun submitNotificationPairCode\(/);

  const moduleKt = read('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  const agentTs = read('src/core/agent.ts');
  for (const fn of [
    'backgroundStartPairingGuide',
    'backgroundStopPairingGuide',
    'openWifiSettings',
  ]) {
    assert.ok(moduleKt.includes(fn), `AgentModule missing ${fn}`);
    assert.ok(agentTs.includes(fn), `src/core/agent.ts missing ${fn}`);
  }

  const screenTsx = read('src/screens/BackgroundDisplayScreen.tsx');
  assert.ok(screenTsx.includes('去连接 Wi-Fi'));
  assert.ok(screenTsx.includes('开始通知栏配对并打开无线调试'));
  assert.ok(screenTsx.includes('5G 保活'));

  // Wi-Fi-off recovery plans give explicit zero-PC Wi-Fi + 5G keepalive guidance without breaking titles.
  const wifiOffSetup = classifyAgentFailure({
    raw: 'BACKGROUND_NOT_READY',
    source: 'action',
    background: {
      supported: true,
      installed: false,
      shizukuRunning: false,
      permissionGranted: false,
      connected: false,
      displayId: -1,
      frameAvailable: false,
      state: 'wireless_setup_required',
      error: null,
      wifiConnected: false,
      tcpKeepaliveActive: false,
    },
  });
  assert.equal(wifiOffSetup.title, '需要完成内置无线调试配对');
  assert.match(wifiOffSetup.hint, /Wi-Fi/);
  assert.match(wifiOffSetup.hint, /5G/);

  const wifiOffConnect = classifyAgentFailure({
    raw: 'BACKGROUND_NOT_READY',
    source: 'action',
    autoStartEnabled: true,
    background: {
      supported: true,
      installed: false,
      shizukuRunning: false,
      permissionGranted: false,
      connected: false,
      displayId: -1,
      frameAvailable: false,
      state: 'wireless_connect_required',
      error: null,
      wifiConnected: false,
      tcpKeepaliveActive: false,
    },
  });
  assert.equal(wifiOffConnect.title, '需要开启无线调试开关');
  assert.match(wifiOffConnect.hint, /无线调试.*移动数据/);
  assert.ok(wifiOffConnect.actions.some((a) => a.id === 'disable_auto_start'));
});
