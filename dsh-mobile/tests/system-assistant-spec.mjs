import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {componentHarness} from './support/component-harness.mjs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

test('default assistant status refreshes after returning from system settings', async () => {
  let selected = false, opens = 0, onState;
  const appState = {addEventListener: (_event, cb) => { onState = cb; return {remove() {}}; }};
  const bridge = {isDefaultAssistant: async () => selected, openAssistantSettings: async () => { opens++; }};
  const harness = componentHarness('components/AssistantSettings.tsx', 'AssistantSettings', {active: true}, {
    'react-native': {Text: 'Text', View: 'View', StyleSheet: {create: value => value},
      NativeModules: {OutpostAgent: bridge}, AppState: appState,
      // 设置行骨架（components/SettingsRows）里的页内定位高亮要用到这几个动画原语。
      Animated: {
        Value: class { constructor(value = 0) { this._value = value; } setValue(value) { this._value = value; } interpolate() { return 0; } },
        View: 'Animated.View',
        timing: () => ({start: cb => cb?.({finished: true}), stop: () => undefined}),
        sequence: () => ({start: cb => cb?.({finished: true}), stop: () => undefined}),
        delay: () => 0,
      }},
  });
  const cleanup = harness.effects[0]();
  await Promise.resolve(); await Promise.resolve();
  harness.render(); assert.match(harness.text(), /尚未设为默认助理/);
  harness.button('打开系统默认助理设置').props.onPress(); assert.equal(opens, 1);
  selected = true; onState('active');
  await Promise.resolve(); await Promise.resolve();
  harness.render(); assert.match(harness.text(), /Rurea 是当前默认助理/);
  cleanup();
});

test('assistant handoff populates only the composer and exposes a protected-page notice', () => {
  const code = read('src/screens/AgentButlerScreen.tsx');
  const route = code.slice(code.indexOf("next.route === 'assistant'"), code.indexOf("next.route === 'tray_draft'"));
  assert.match(route, /handleDraftChange/); assert.match(route, /页面内容未带入/);
  assert.doesNotMatch(route, /submitGoal|voiceResult/);
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android\.intent\.action\.ASSIST/);
  assert.match(manifest, /android\.permission\.BIND_VOICE_INTERACTION/);
  const service = read('android/app/src/main/java/com/dshpocket/agent/RureaAssistantService.kt');
  assert.match(service, /startAssistantActivity\(Intent\(context, RureaAssistActivity::class\.java\)/);
  assert.match(service, /conversationIntent[\s\S]*?MainActivity::class\.java[\s\S]*?FLAG_ACTIVITY_NEW_TASK/);
});

test('assistant checks visible ancestry and browser origin before collecting page text', () => {
  const source = read('android/app/src/main/java/com/dshpocket/agent/AssistantContext.kt');
  assert.match(read('android/app/src/main/java/com/dshpocket/agent/RureaAssistantService.kt'), /content[?][.]webUri/);
  const steps = [
    '!BrowserSecurityPolicy.validateUrl(webAddress).allowed) return null',
    'if (node.visibility != View.VISIBLE) continue',
    'BrowserSecurityPolicy.isPaymentHost(domain)) return null',
    'pending.addLast(node.getChildAt(it))',
    'if (isBrowser && !hasWebDomain) return null',
    'listOf(view.text, view.contentDescription, view.hint)',
  ];
  let previous = -1;
  for (const step of steps) {
    const offset = source.indexOf(step);
    assert.ok(offset > previous, step);
    previous = offset;
  }
});
