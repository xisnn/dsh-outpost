import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {componentHarness} from './support/component-harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

async function browserComponent(name, takeover) {
  const calls = [], dialogs = [];
  const state = JSON.stringify({activeTabId: 'abc', tabs: [{id: 'abc', url: 'https://example.test/', title: '测试页', progress: 100, takeover}]});
  const native = {
    NativeModules: {RureaBrowser: {state: async () => state, command: async (...args) => { calls.push(args); return state; }}},
    View: 'View', Text: 'Text', Pressable: 'Button', ScrollView: 'ScrollView', TextInput: 'TextInput',
    StyleSheet: {create: styles => styles, hairlineWidth: 1}, requireNativeComponent: name => name,
  };
  const screen = componentHarness('screens/BrowserScreen.tsx', name, {active: true, onOpen: () => calls.push('opened')}, {
    'react-native': native, '../nav/NavHost': {useNav: () => ({pop: () => calls.push('returned')})},
    '../components/MotionPressable': {MotionPressable: 'Button'},
    'react-native-safe-area-context': {useSafeAreaInsets: () => ({top: 0, bottom: 0})},
    '../components/RureaDialog': {useDialog: () => (...args) => dialogs.push(args)},
  });
  const stop = screen.effects[0]();
  await new Promise(resolve => setImmediate(resolve));
  screen.render();
  stop();
  return {screen, calls, dialogs};
}

test('the conversation card selects the challenged tab and starts human control before navigation', async () => {
  const {screen, calls} = await browserComponent('BrowserTakeoverCard', 'required');
  assert.match(screen.text(), /需要你接管浏览器/);
  screen.button('我来处理').props.onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [[null,'select','abc',null], [null,'takeover','abc',null], 'opened']);
});

test('the browser returns human control and requires the destructive dialog choice to clear storage', async () => {
  const {screen, calls, dialogs} = await browserComponent('BrowserScreen', 'human');
  screen.button('处理好了，交还 Rurea').props.onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [[null,'handback','abc',null], 'returned']);
  screen.button('清除登录态与缓存').props.onPress();
  assert.equal(calls.length, 2);
  const buttons = dialogs[0][2];
  assert.equal(buttons[0].style, 'cancel');
  assert.equal(buttons[1].style, 'destructive');
  buttons[1].onPress();
  assert.deepEqual(calls.at(-1), [null,'clear_site_data','abc',null]);
});

test('Android registers the browser package and nine model tools', () => {
  const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  const core = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/BrowserCore.kt');
  const module = read('android/app/src/main/java/com/dshpocket/agent/RureaBrowserModule.kt');
  const app = read('android/app/src/main/java/com/dshpocket/MainApplication.kt');

  for (const name of [
    'browser_open', 'browser_read_page', 'browser_click', 'browser_type',
    'browser_scroll', 'browser_download_to_workspace',
    'browser_upload_from_workspace', 'browser_list_tabs', 'browser_close_tab',
  ]) {
    assert.match(core, new RegExp(name));

  }
  assert.match(runtime, /BrowserTools\(browserRun\)\.all\(\)/);
  assert.match(runtime, /browserRun\.verdict\(browserAction, call, voiceOrigin != null\)/);
  assert.doesNotMatch(read('android/app/src/main/java/com/dshpocket/agent/RureaBrowserManager.kt'), /outerHTML|Uri\.fromFile/);
  assert.match(module, /class RureaBrowserPackage/);
  assert.match(app, /RureaBrowserPackage\(\)/);
});

test('R25.5 WebView applies local-content and external-scheme hardening', () => {
  const manager = read('android/app/src/main/java/com/dshpocket/agent/RureaBrowserManager.kt');
  const core = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/BrowserCore.kt');
  for (const setting of [
    'allowFileAccess = false', 'allowContentAccess = false',
    'allowUniversalAccessFromFileURLs = false', 'allowFileAccessFromFileURLs = false',
  ]) assert.ok(manager.includes(setting), setting);
  for (const scheme of ['javascript', 'data', 'file', 'content', 'intent']) assert.match(core, new RegExp(scheme));
  assert.match(core, /PAYMENT_BANK_HARD_DENIED/);
  assert.match(core, /PASSWORD_FIELD_DENIED/);
});

test('R25.5 browser surface uses themed controls and takeover handoff', () => {
  const screen = read('src/screens/BrowserScreen.tsx');
  assert.match(screen, /useTheme/);
  assert.match(screen, /useDialog/);
  assert.match(screen, /ThemedTextInput/);
  assert.match(screen, /需要你接管浏览器/);
  assert.match(screen, /我来处理/);
  assert.match(screen, /处理好了，交还 Rurea/);
  assert.match(screen, /清除登录态与缓存/);
  assert.doesNotMatch(screen, /Alert\.alert/);

  const app = read('src/App.tsx');
  assert.match(app, /case ['"]Browser['"]/);
  const standalone = read('src/rurea/RureaApp.tsx');
  assert.match(standalone, /case 'DshClient'/);
  assert.match(standalone, /case 'Browser'/);
});
