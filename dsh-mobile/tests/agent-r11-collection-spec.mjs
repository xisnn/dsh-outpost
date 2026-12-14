import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { componentHarness } from './support/component-harness.mjs';

const label = '允许自动发送到微信文件传输助手';
const turn = () => new Promise((resolve) => setImmediate(resolve));
const read = (path) => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('WeChat opt-in defaults off and renders native preference and saved toggle values', async () => {
  let preference;
  const writes = [];
  const bridge = {
    getModelSettings: async () => JSON.stringify({
      supported: true, protocol: 'OPENAI_COMPAT', baseUrl: 'https://api.openai.com/v1', model: '', hasKey: false,
      allowWeChatFileTransfer: preference,
    }),
    listModelProfiles: async () => JSON.stringify({ profiles: [], approvalMode: 'strict' }),
    getWebSearchSettings: async () => JSON.stringify({ mode: 'off', provider: 'free_auto' }),
    setWeChatFileTransferAllowed: async (allowed) => {
      writes.push(allowed);
      preference = allowed;
      return allowed;
    },
  };
  const components = {
    '../components/LocalConfigurationPanel': { LocalConfigurationPanel: 'LocalConfigurationPanel' },
    '../components/AgentHealthChecklistCard': { AgentHealthChecklistCard: 'AgentHealthChecklistCard' },
    '../components/AgentRecoveryCard': { AgentRecoveryCard: 'AgentRecoveryCard' },
    '../components/Header': { Header: 'Header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/SlideSegmented': { SlideSegmented: 'SlideSegmented' },
    '../components/ui': { SectionLabel: 'SectionLabel' },
    '../nav/NavHost': { useNav: () => ({ push() {} }) },
    '../nav/SettingsPageNavigator': { SettingsPageNavigator: ({ page, children }) => children[0](page) },
    '../core/agentCapabilities': { subscribeLivePhoneCapabilities: () => () => {} },
  };
  function openSettings() {
    return componentHarness('screens/AgentSettingsScreen.tsx', 'AgentSettingsScreen', { page: 'safety' }, {
      './BackgroundDisplayScreen': { BackgroundDisplayScreen: 'BackgroundDisplayScreen' },
      ...components,
      'react-native': {
        NativeModules: { OutpostAgent: bridge }, Platform: { OS: 'android' },
        AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
        BackHandler: { addEventListener: () => ({ remove() {} }) },
        StyleSheet: {
          create: (styles) => styles,
          hairlineWidth: 1,
          absoluteFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
        },
        // 设置行骨架（components/SettingsRows）里的页内定位高亮要用到这几个动画原语。
        Animated: {
          Value: class {
            constructor(value = 0) { this._value = value; }
            setValue(value) { this._value = value; }
            interpolate() { return 0; }
          },
          View: 'Animated.View',
          timing: () => ({ start: (cb) => cb?.({ finished: true }), stop: () => undefined }),
          sequence: () => ({ start: (cb) => cb?.({ finished: true }), stop: () => undefined }),
          delay: () => 0,
        },
        ...Object.fromEntries(['ScrollView', 'Switch', 'Text', 'TextInput', 'View'].map((name) => [name, name])),
      },
    });
  }
  async function load(harness) {
    harness.effects.forEach(effect => effect());
    await turn();
    harness.render();
    const toggle = harness.button(label);
    assert.equal(toggle.type, 'Switch');
    assert.match(toggle.props.accessibilityHint, /唯一收件人/);
    return toggle.props;
  }
  const settings = openSettings();
  const off = await load(settings);
  assert.equal(off.value, false);
  off.onValueChange(true);
  await turn();
  settings.render();
  assert.equal(settings.button(label).props.value, true);
  const reopened = openSettings();
  const on = await load(reopened);
  assert.equal(on.value, true);
  on.onValueChange(false);
  await turn();
  reopened.render();
  assert.equal(reopened.button(label).props.value, false);
  assert.deepEqual(writes, [true, false]);
});

test('outbound tools use MediaStore and a display-scoped FileProvider grant', () => {
  const native = read('android/app/src/main/java/com/dshpocket/agent/AgentWorkspaceDocuments.kt');
  assert.match(native, /workspace_export_public/);
  assert.match(native, /MediaStore\.Downloads\.getContentUri[\s\S]+IS_PENDING, 1[\s\S]+IS_PENDING, 0/);
  assert.match(native, /phone_share_file/);
  assert.match(native, /FileProvider\.getUriForFile[\s\S]+EXTRA_STREAM[\s\S]+FLAG_GRANT_READ_URI_PERMISSION/);
  assert.match(native, /if \(targetPackage != null\) launch\.addFlags\(Intent\.FLAG_ACTIVITY_MULTIPLE_TASK\)/);
  assert.match(native, /setPackage\(targetPackage\)[\s\S]+isActivityStartAllowedOnDisplay[\s\S]+setLaunchDisplayId\(displayId\)/);
});

test('a delayed vivo accessibility bind does not remove phone tools for an entire run', () => {
  const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  const bridge = read('android/app/src/main/java/com/dshpocket/agent/PhoneBridge.kt');
  assert.match(runtime, /PhoneBridge\.awaitConnected\(1500\)/);
  assert.match(bridge, /fun awaitConnected\(timeoutMs: Long\)[\s\S]+Thread\.sleep\(50\)[\s\S]+return isConnected\(\)/);
  assert.match(bridge, /val service = OutpostAccessibilityService\.instance[\s\S]+ACCESSIBILITY_NOT_CONNECTED/);
});

test('vivo URI grant handoff failure cannot crash the launcher', () => {
  const splash = read('android/app/src/main/java/com/dshpocket/SplashActivity.kt');
  assert.match(splash, /ShareInbox\.forwardGrants\(source, next\)/);
  assert.match(splash, /try \{[\s\S]+startActivity\(next\)[\s\S]+catch \(error: SecurityException\)/);
  assert.match(splash, /continuing without forwarded grant/);
});

test('Android 12 virtual display share falls back to explicit URI grant through shell display owner', () => {
  const docs = read('android/app/src/main/java/com/dshpocket/agent/AgentWorkspaceDocuments.kt');
  const service = read('android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayUserService.kt');
  assert.match(docs, /grantUriPermission\(targetPackage, shareUri, Intent\.FLAG_GRANT_READ_URI_PERMISSION\)/);
  assert.match(docs, /PhoneBridge\.backgroundShare\(displayId, targetPackage, shareAction, shareUri\.toString\(\), document\.mime\)/);
  assert.match(docs, /revokeUriPermission\(targetPackage, shareUri, Intent\.FLAG_GRANT_READ_URI_PERMISSION\)/);
  assert.match(service, /override fun launchShare[\s\S]+AppCatalog\.isPaymentRestricted\(packageName\)[\s\S]+PhoneBridge\.isSensitivePackage\(packageName\)/);
  assert.match(service, /ProcessBuilder\(command\)/);
});

test('AgentButlerScreen renders approval and handoff cards after timeline so scrollToEnd keeps them visible', () => {
  const screen = read('src/screens/AgentButlerFeed.tsx');
  const timelineIdx = screen.indexOf('<AgentExecutionTimeline');
  const approvalIdx = screen.indexOf('<AgentApprovalPrompt');
  assert.ok(timelineIdx > 0 && approvalIdx > timelineIdx, 'AgentApprovalPrompt should render below AgentExecutionTimeline');
});
