import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {loadSource} from './support/component-harness.mjs';
import {hookHarness} from './support/hook-harness.mjs';
import { clampPipRect, framePipAspectRatio, resizePip } from '../src/core/agentPip.ts';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const android = file => read(`android/app/src/main/java/com/dshpocket/agent/${file}.kt`);
const core = file => read(`android/agent-core/src/main/kotlin/com/dshpocket/agent/core/${file}.kt`);

test('R18 AIDL stays compatible and shell host is package constrained', () => {
  const aidl = read('android/app/src/main/aidl/com/dshpocket/agent/background/IBackgroundDisplayService.aidl');
  assert.match(aidl, /String moveTaskToDisplay\(int taskId, int targetDisplayId\) = 14;/);
  assert.match(aidl, /String ensureAccessibilityEnabled\(String componentName\) = 15;/);
  assert.match(aidl, /String restartAccessibility\(String componentName, long gapMs\) = 16;/);
  const service = android('background/BackgroundDisplayUserService');
  assert.match(service, /component must belong to Rurea/);
  assert.match(service, /ENABLED_ACCESSIBILITY_SERVICES/);
  assert.match(service, /BuildConfig.APPLICATION_ID/);
  assert.match(service, /ComponentName.unflattenFromString\(componentName\) != expected/);
  assert.match(service, /AccessibilityKeepalivePolicy\.evaluateShellChannel/);
  assert.match(service, /AccessibilityKeepalivePolicy\.shouldRetainDaemon/);
  assert.match(service, /if \(!priorGrantAuthorized\) return/);
  assert.doesNotMatch(service, /Settings\.Secure\.put|"pm", "grant"/);
  assert.doesNotMatch(read('android/app/src/main/AndroidManifest.xml'), /WRITE_SECURE_SETTINGS/);
});

test('R18 consent, application block and escape paths are wired', () => {
  const repair = core('AccessibilityRepairPolicy');
  assert.match(repair, /!consent \|\| !helperOnline/);
  const access = core('AppAccessPolicy');
  assert.match(access, /toolName == "phone_key" && key in setOf\("back", "home"\)/);
  assert.match(core('ActionSafetyPolicy'), /PAYMENT_HARD_DENIED[\s\S]*APP_BLOCKED/);
  assert.match(android('AgentRuntime'), /AgentSettingsStore\(app\)\.accessibilityRepairEnabled\(\)/);
  assert.match(android('PhoneTools'), /AppAccessPolicy\.blockedMessage/);
  assert.match(android('AgentModule'), /getInstalledApplications/);
  assert.match(read('src/components/AppAccessPanel.tsx'), /已禁用/);
});

test('R18 mute ledger, scroll fallback and landscape preview are wired', () => {
  assert.match(core('AudioMuteLedger'), /if \(pkg in modes\) return false/);
  assert.match(android('AgentRuntime'), /BackgroundAudioController\.restoreAll\(app\)/);
  assert.match(android('AgentRuntime'), /BackgroundAudioController\.restore\(app, it\)/);
  assert.match(android('OutpostAccessibilityService'), /ScrollFallbackPolicy\.shouldFallback/);
  assert.equal(framePipAspectRatio(1200, 800), 2 / 3);
  assert.equal(framePipAspectRatio(800, 1200), 1.5);
  for (const corner of ['bottomLeft', 'topRight']) {
    const resized = resizePip({ x: 70, y: 80, width: 200, height: 100 }, corner, 12, 0, 0.5,
      { width: 400, height: 800, top: 0, bottom: 12 });
    assert.equal(resized.rect.height / resized.rect.width, 0.5);
  }
  assert.match(read('src/screens/BackgroundDisplayScreen.tsx'), /setFrameAspect\(source.width \/ source.height\)/);
});

test('rotation and keyboard resize fit a saved PiP inside the measured chat body', () => {
  const rect = clampPipRect({x: 300, y: 400, width: 240, height: 480}, {width: 320, height: 100, top: 8, bottom: 8});
  assert.deepEqual(rect, {x: 278, y: 8, width: 42, height: 84});
});

test('main-window changes and loss of visibility reconcile audio, and failed shares revoke explicit grants', () => {
  const monitor = android('background/MainScreenSpillMonitor');
  assert.match(monitor, /eventDisplay <= 0.*onMainWindowChange/);
  assert.match(android('OutpostAccessibilityService'), /clearFrameworkBinding[\s\S]*MainScreenSpillMonitor.onMainWindowChange/);
  assert.match(monitor, /worker.execute[\s\S]*BackgroundAudioController.restoreVisible\(app\)/);
  assert.match(android('BackgroundAudioController'), /@Synchronized fun restoreVisible[\s\S]*visibleMainAppPackages\(\)[\s\S]*records.restoreVisible\(visible\)/);
  const share = android('AgentWorkspaceDocuments');
  assert.match(share, /checkAccess\(\)\s+context.grantUriPermission[\s\S]+try \{\s+checkAccess\(\)[\s\S]+context.revokeUriPermission/);
});

test('repair switch stays off when saving fails and updates on a successful retry', async () => {
  let saved = false;
  const bridge = {
    getAppAccess: async () => JSON.stringify({apps: [], repairEnabled: false, autoMute: true}),
    setAccessibilityRepair: async () => saved,
  };
  const native = {NativeModules: {OutpostAgent: bridge}, StyleSheet: {create: styles => styles},
    Switch: 'Switch', Text: 'Text', View: 'View', Pressable: 'Pressable', TextInput: 'TextInput'};
  const h = hookHarness(react => loadSource('components/AppAccessPanel.tsx', {
    react, 'react-native': native, '../design/theme': {useTheme: () => ({colors: {}})},
    './MotionPressable': {MotionPressable: 'Pressable'},
    './CollapsibleDrawer': {CollapsibleDrawer: 'CollapsibleDrawer'},
    './SettingsRows': {SettingsCard: 'SettingsCard', SettingsRow: 'SettingsRow', DangerSwitchCard: 'DangerSwitchCard'},
  }).AppAccessPanel, { section: 'phone' });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const walk = node => !node || typeof node !== 'object' ? [] : [node, ...(node.children ?? []).flatMap(walk)];
  const toggle = () => walk(h.render()).find(node => node?.props?.accessibilityLabel === '自动重连已授权的无障碍服务').props;
  await tick();
  toggle().onValueChange(true);
  await tick();
  assert.equal(toggle().checked, false);
  assert.match(JSON.stringify(h.render()), /设置保存失败/);
  saved = true;
  toggle().onValueChange(true);
  await tick();
  assert.equal(toggle().checked, true);
  h.unmount();
});

test('scroll feedback uses the successful swipe and its original display', () => {
  const service = android('OutpostAccessibilityService');
  assert.match(service, /if \(dispatched == "OK_GESTURE"\) \{\s+onSwipe\?\.invoke\(swipe\)/);
  assert.match(service, /if \(shell == "OK" \|\| shell == "OK_GESTURE"\) \{\s+onSwipe\?\.invoke\(swipe\)/);
  assert.match(android('PhoneTools'), /service.scroll\(direction, displayId\)[\s\S]*TouchFeedbackKind.SCROLL, displayId,[\s\S]*swipe.fromX, swipe.fromY, width, height, toX = swipe.toX, toY = swipe.toY/);
});
