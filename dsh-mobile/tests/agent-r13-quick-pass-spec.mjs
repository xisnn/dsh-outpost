import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { componentHarness, loadSource } from './support/component-harness.mjs';
import { hookHarness } from './support/hook-harness.mjs';

const theme = loadSource('design/tokens.ts');
const turn = () => new Promise((resolve) => setImmediate(resolve));
const templateNames = ['跳过引导', '稍后更新', '青少年与护眼提示'];
const templateIds = ['generic_skip', 'generic_update_later', 'generic_youth_notice'];
const pkg = 'dev.example.fixture';

function nodes(node) {
  if (!node || typeof node !== 'object') return [];
  return [node, ...node.children.flat(Infinity).flatMap(nodes)];
}

function text(tree) {
  return nodes(tree).filter((node) => node.type === 'Text').map((node) => node.children.join('')).join('\n');
}

function control(tree, label) {
  const item = nodes(tree).find((item) => item.props.accessibilityLabel === label);
  assert.ok(item, label);
  return item.props;
}

function press(tree, label) {
  const props = control(tree, label);
  assert.equal(props.disabled, false, label);
  props.onPress();
}

function setup(initial = {}) {
  const state = {
    enabled: false, scope: 'TASK_ONLY', todayCount: 0, accessibilityConnected: false,
    templates: templateIds.map((id, index) => ({ id, name: templateNames[index], enabled: true })),
    customRules: [], recent: [], excludedPackages: [], protectedPackages: ['android'], ...initial,
  };
  const listeners = new Set();
  const updates = [];
  const alerts = [];
  let clipboard = '';
  let settings = 0;
  const bridge = {
    async getQuickPass() { return structuredClone(state); },
    async clearQuickPassMemory() { state.splashMemory = []; },
    async updateQuickPass(enabled, scope) { updates.push([enabled, scope]); Object.assign(state, { enabled, scope }); },
    async upsertQuickPassRule(json) {
      const rule = JSON.parse(json);
      rule.id ??= 'new-rule';
      state.customRules = state.customRules.filter((prior) => prior.id !== rule.id).concat(rule);
    },
    async setQuickPassRuleEnabled(id, enabled) {
      state.templates.concat(state.customRules).find((rule) => rule.id === id).enabled = enabled;
    },
    async deleteQuickPassRule(id) { state.customRules = state.customRules.filter((rule) => rule.id !== id); },
    async setQuickPassExcluded(packageName, exclude) {
      state.excludedPackages = state.excludedPackages.filter((existing) => existing !== packageName);
      if (exclude) state.excludedPackages.push(packageName);
    },
    async exportQuickPassRules() { return JSON.stringify({ version: 1, rules: state.customRules }); },
    async importQuickPassRules(json) {
      const { rules } = JSON.parse(json);
      if (rules.some((rule) => rule.text === '确认支付')) throw new Error('规则含受保护的操作或安全敏感文字');
      state.customRules.push(...rules);
      return rules.length;
    },
  };
  const h = hookHarness((react) => loadSource('screens/QuickPassScreen.tsx', {
    react,
    'react-native': {
      ...Object.fromEntries(['ActivityIndicator', 'ScrollView', 'Switch', 'Text', 'TextInput', 'View'].map((name) => [name, name])),
      Alert: { alert: () => assert.fail('必须使用主题弹窗') },
      AppState: { addEventListener: () => ({ remove() {} }) },
      StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
      NativeModules: { OutpostAgent: bridge }, Platform: { OS: 'android' },
      NativeEventEmitter: class {
        addListener(_event, listener) { listeners.add(listener); return { remove: () => listeners.delete(listener) }; }
      },
    },
    '../components/RureaDialog': { useDialog: () => (...args) => alerts.push(args) },
    '../components/Header': { Header: 'Header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/SlideSegmented': { SlideSegmented: 'SlideSegmented' },
    '../components/clipboard': { copyTextToClipboard: (value) => { clipboard = value; return true; }, readTextFromClipboard: async () => clipboard },
    '../core/agent': { agentClient: { subscribePhoneCapabilities: () => () => {}, openAccessibilitySettings: async () => { settings++; } } },
    '../design/theme': { useTheme: () => ({ ...theme, colors: theme.lightPalette }) },
  }).QuickPassScreen, {});
  return { ...h, state, updates, alerts, listeners, settings: () => settings, clipboard: () => clipboard };
}

async function settled(h) {
  await turn();
  h.render();
  await turn();
  return h.render();
}

test('defaults to disabled in task scope and independently toggles the three templates', async () => {
  const h = setup();
  let tree = await settled(h);
  assert.equal(control(tree, '启用快捷通过').value, false);
  assert.equal(control(tree, '快捷通过作用域').value, 'TASK_ONLY');
  assert.match(text(tree), /今日自动通过 0 次/);
  press(tree, '开启无障碍服务');
  tree = await settled(h);
  assert.equal(h.settings(), 1);
  control(tree, '快捷通过作用域').onChange('ALWAYS');
  tree = await settled(h);
  control(tree, '启用快捷通过').onValueChange(true);
  tree = await settled(h);
  assert.deepEqual(h.updates, [[false, 'ALWAYS'], [true, 'ALWAYS']]);
  for (const name of templateNames) {
    assert.equal(control(tree, name).value, true);
    control(tree, name).onValueChange(false);
    tree = await settled(h);
    assert.equal(control(tree, name).value, false);
  }
  h.unmount();
  assert.equal(h.listeners.size, 0);
});

test('creates, edits, toggles and deletes rules, exports JSON and shows import results', async () => {
  const h = setup();
  let tree = await settled(h);
  press(tree, '新增规则');
  control(h.render(), '规则名称').onChangeText('关闭导览');
  control(h.render(), '目标文字').onChangeText('关闭提示');
  press(h.render(), '保存规则');
  tree = await settled(h);
  press(tree, '编辑规则 关闭导览');
  control(h.render(), '目标文字').onChangeText('关闭欢迎页');
  press(h.render(), '保存规则');
  tree = await settled(h);
  control(tree, '启用规则 关闭导览').onValueChange(false);
  tree = await settled(h);
  press(tree, '导出 JSON');
  tree = await settled(h);
  press(tree, '复制 JSON');
  assert.match(h.clipboard(), /关闭欢迎页/);
  assert.equal(JSON.parse(h.clipboard()).rules[0].enabled, false);
  press(h.render(), '导入 JSON');
  control(h.render(), '规则 JSON').onChangeText(JSON.stringify({ version: 1, rules: [{ id: 'bad', text: '确认支付' }] }));
  press(h.render(), '校验并导入');
  tree = await settled(h);
  assert.match(text(tree), /规则含受保护的操作/);
  control(tree, '规则 JSON').onChangeText(JSON.stringify({ version: 1, rules: [{ id: 'safe', name: '离线提示', text: '关闭提示', enabled: true }] }));
  press(h.render(), '校验并导入');
  tree = await settled(h);
  assert.match(text(tree), /导入成功 · 1 条规则/);
  press(tree, '删除规则 关闭导览');
  h.alerts.at(-1)[2].find((item) => item.text === '删除').onPress();
  tree = await settled(h);
  assert.deepEqual(h.state.customRules.map((rule) => rule.id), ['safe']);
  assert.match(text(tree), /离线提示/);
  h.unmount();
});

test('remembered IDs use a themed destructive confirmation and keep activity on clear', async () => {
  const id = pkg + ':id/tour_end';
  const h = setup({ splashMemory: [{ packageName: pkg, ids: [id] }], todayCount: 3 });
  let tree = await settled(h);
  assert.ok(text(tree).includes(id));
  press(tree, '清除记忆');
  const [title, , buttons] = h.alerts.at(-1);
  assert.equal(title, '清除跳过按钮记忆？');
  assert.equal(buttons[0].style, 'cancel');
  assert.equal(h.state.splashMemory.length, 1);
  buttons.find((entry) => entry.style === 'destructive').onPress();
  tree = await settled(h);
  assert.ok(text(tree).includes('尚未记住跳过按钮'));
  assert.equal(control(tree, '清除记忆').disabled, true);
  assert.equal(h.state.todayCount, 3);
  h.unmount();
});

test('refreshes trigger history, excludes its app and disables the triggering rule', async () => {
  const h = setup();
  await settled(h);
  h.state.recent.push({ timeMs: 1796000000000, packageName: pkg, appName: '合成夹具', ruleId: templateIds[0], ruleName: templateNames[0], text: '跳过 3s' });
  h.state.todayCount = 1;
  h.listeners.forEach((notify) => notify());
  let tree = await settled(h);
  assert.match(text(tree), /今日自动通过 1 次/);
  assert.match(text(tree), /合成夹具 · 跳过引导/);
  press(tree, '排除此应用');
  tree = await settled(h);
  assert.deepEqual(h.state.excludedPackages, [pkg]);
  assert.equal(control(tree, '已排除此应用').disabled, true);
  press(tree, '停用该规则');
  tree = await settled(h);
  assert.equal(control(tree, templateNames[0]).value, false);
  press(tree, '移除排除应用 ' + pkg);
  await settled(h);
  assert.deepEqual(h.state.excludedPackages, []);
  h.unmount();
});

test('the more menu displays live status and opens the screen in both application shells', async () => {
  const callbacks = [];
  let state = { enabled: false, scope: 'TASK_ONLY', todayCount: 0 };
  let refresh;
  const { quickPassSummary } = loadSource('core/quickPass.ts', { 'react-native': {} });
  const menu = componentHarness('components/AgentMoreMenuSheet.tsx', 'AgentMoreMenuSheet', {
    visible: true, styles: {}, tv: { colors: theme.lightPalette },
    onClose: () => callbacks.push('close'), onOpenQuickPass: () => callbacks.push('quick-pass'),
  }, {
    './MotionModal': { MotionModal: 'Modal' }, './RureaLiveAvatar': { RureaLiveAvatar: 'Avatar' },
    './SlideSegmented': { SlideSegmented: 'SlideSegmented' },
    '../core/quickPass': { quickPassSummary, quickPassClient: { get: async () => state, subscribe: (listener) => { refresh = listener; return () => {}; } } },
  });
  const dispose = menu.effects[0]();
  await turn();
  menu.render();
  assert.match(menu.text(), /已关闭/);
  state = { enabled: true, scope: 'ALWAYS', todayCount: 3 };
  refresh();
  await turn();
  menu.render();
  assert.match(menu.text(), /全天候 · 今日 3 次/);
  menu.button('打开快捷通过').props.onPress();
  assert.deepEqual(callbacks, ['close', 'quick-pass']);
  dispose();
  const source = (file) => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  for (const file of ['App.tsx', 'rurea/RureaApp.tsx']) assert.match(source(file), /case 'QuickPass':[\s\S]*?<QuickPassScreen active=\{active\}/);
  assert.match(source('screens/AgentButlerScreen.tsx'), /onOpenQuickPass=\{\(\) => nav.push\('QuickPass'\)\}/);
});


test('non-application overlays do not clobber QuickPass foreground epoch or departure memory', () => {
  const native = readFileSync(new URL('../android/app/src/main/java/com/dshpocket/agent/QuickPassAccessibility.kt', import.meta.url), 'utf8');
  assert.match(native, /TYPE_WINDOW_STATE_CHANGED[\s\S]*?if \(isApplicationWindow\(display, event\.windowId\)\) noteForeground\(display, pkg\)/);
  assert.match(native, /fun isApplicationWindow\(display: Int, windowId: Int\)[\s\S]*?window\.type == AccessibilityWindowInfo\.TYPE_APPLICATION/);
});
