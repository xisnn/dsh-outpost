import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {componentHarness, loadSource} from './support/component-harness.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const ui = {
  '../components/Header': {Header: 'Header'},
  '../components/MotionPressable': {MotionPressable: 'Pressable'},
  '../components/OpticalCapsule': {OpticalCapsule: 'Capsule'},
  '../components/SlideSegmented': {SlideSegmented: 'Segment'},
};
const native = {
  Text: 'Text', View: 'View', TextInput: 'Input', ScrollView: 'ScrollView', Switch: 'Switch',
  StyleSheet: {create: s => s, hairlineWidth: 1, absoluteFill: {}},
  AppState: {currentState: 'active', addEventListener: () => ({remove() {}})},
  Platform: {OS: 'android', Version: 36, select: values => values.android ?? values.default},
  Keyboard: {dismiss() {}},
  Animated: {Value: class { interpolate() { return 0; } }, View: 'animated-view'},
  NativeEventEmitter: class { addListener() { return {remove() {}}; } },
};

function settingsHarness(page, dev, onBack = () => {}) {
  return componentHarness('screens/AgentSettingsScreen.tsx', 'AgentSettingsScreen', {page}, {
    ...ui, __DEV__: dev,
    '../nav/NavHost': {useNav: () => ({canGoBack: true, pop: assert.fail})},
    '../nav/SettingsPageNavigator': {SettingsPageNavigator: ({page, children}) => children[0](page)},
    '../components/LocalConfigurationPanel': {LocalConfigurationPanel: 'Local'},
    '../components/AppAccessPanel': {AppAccessPanel: 'Access'},
    '../components/PhoneDataPermissions': {PhoneDataPermissions: 'Permissions'},
    '../components/PhoneHealthChecklist': {PhoneHealthChecklist: 'Checklist'},
    '../components/AgentScreenOffNotice': {AgentScreenOffNotice: () => null},
    '../components/AgentRecoveryCard': {AgentRecoveryCard: () => null},
    '../components/ui': {SectionLabel: 'Section'},
    '../core/agentScreenRefresh': {startAgentScreenPoll: () => () => {}},
    'react-native': {
      ...native,
      NativeModules: {OutpostAgent: {
        getModelSettings: async () => JSON.stringify({baseUrl: 'https://example.invalid', protocol: 'OPENAI_COMPAT', model: 'test', hasKey: true, supported: true}), getRureaPaused: async () => false,
        getPhoneCapabilities: async () => JSON.stringify({supported: true, phoneData: {contacts: false}}),
        isDefaultAssistant: async () => false, backgroundStatus: async () => '{}',
      }},
      BackHandler: {addEventListener: (_, fn) => { onBack(fn); return {remove() {}}; }},
    },
  });
}

for (const dev of [false, true]) test('advanced settings gate the Agent demo, dev=' + dev, () => {
  const settings = settingsHarness('advanced', dev);
  assert.ok(settings.button('打开本地 Linux 沙箱'));
  assert.equal(Boolean(settings.button('打开 Agent 内核自检')), dev);
});

test('phoneData returns directly to settings home via header and system back', async () => {
  let hardwareBack;
  const settings = settingsHarness('home', false, fn => { hardwareBack = fn; });
  let cleanups = [];
  const refresh = async () => {
    cleanups.forEach(fn => fn?.());
    settings.render();
    cleanups = settings.effects.map(fn => fn());
    await tick();
    settings.render();
  };
  await refresh();
  for (const back of ['header', 'system']) {
    settings.button('手机数据权限').props.onPress();
    await refresh();
    assert.ok(settings.find(n => n.type === 'Permissions'));
    if (back === 'header') settings.find(n => n.type === 'Header').props.onBack();
    else assert.equal(hardwareBack(), true);
    await refresh();
    assert.ok(settings.button('手机数据权限'));
    assert.ok(settings.button('手机与副屏'));
  }
  cleanups.forEach(fn => fn?.());
});

test('saving one speech card sends its own credentials and preserves the other draft', async () => {
  const saved = [];
  const snapshot = {selected: 'rurea-natural-voice', profiles: [
    {id: 'rurea-natural-voice', mode: 'compatible', voice: 'nova'},
    {id: 'rurea-realtime-voice', mode: 'realtime', voice: 'echo'},
  ], systemAsrAvailable: true, reusableModels: []};
  let consent;
  const h = componentHarness('rurea/SpeechSettingsScreen.tsx', 'SpeechSettingsScreen', {active: true}, {
    ...ui,
    'react-native': {...native, NativeModules: {RureaSpeechSettings: {
      snapshot: async () => JSON.stringify(snapshot), endPreview() {},
      saveAndSelect: async (json, key, headers, reuse, confirmed) => {
        const {mode, voice} = JSON.parse(json);
        saved.push({mode, voice, key, headers, reuse, confirmed});
        return true;
      },
    }}},
    '../components/RureaDialog': {useDialog: () => (_title, _message, buttons) => {
      consent = buttons.find(b => b.text === '同意并启用').onPress;
    }},
  });
  for (let i = 0; i < 2; i++) {
    h.effects.forEach(fn => fn());
    await tick(); h.render();
  }
  const press = label => { h.button(label).props.onPress(); h.render(); };
  assert.equal(h.button('收起拟人好听音色设置').props.accessibilityState.expanded, true);
  press('展开拟人音色高级参数');
  press('展开低延迟实时通话设置');
  press('展开实时通话高级参数');
  const fields = () => h.nodes().filter(n => n.type === 'Input' && n.props.secureTextEntry);
  assert.equal(fields().length, 4);
  const values = ['natural-key', 'X-Test: natural', 'realtime-key', 'X-Test: realtime'];
  fields().forEach((field, i) => field.props.onChangeText(values[i]));
  h.render();
  assert.deepEqual(fields().map(n => n.props.value), values);
  press('启用低延迟实时通话');
  assert.equal(saved.length, 0);
  consent(); await tick(); h.render();
  assert.deepEqual(fields().map(n => n.props.value), [...values.slice(0, 2), '', '']);
  press('保存并应用音色');
  consent(); await tick(); h.render();
  assert.deepEqual(saved, [
    {mode: 'realtime', voice: 'echo', key: values[2], headers: values[3], reuse: null, confirmed: true},
    {mode: 'compatible', voice: 'nova', key: values[0], headers: values[1], reuse: null, confirmed: true},
  ]);
  assert.deepEqual(fields().map(n => n.props.value), ['', '', '', '']);
});

for (const dev of [false, true]) test('workspace rejects hidden tools and gates both quick tests, dev=' + dev, () => {
  const h = componentHarness('screens/AgentWorkspaceScreen.tsx', 'AgentWorkspaceScreen', {initialTab: 'tools'}, {
    ...ui, __DEV__: dev,
    'react-native': {...native, NativeModules: {}},
    '../nav/NavHost': {useNav: () => ({})},
    '../core/agent': {agentClient: {}}, '../core/agentCapabilities': {},
    '../components/BuddyFileLibrary': {BuddyFileLibrary: 'Library'},
    '../components/AgentDeliverableCard': {AgentDeliverableCard: 'Card'},
    '../components/AgentHealthChecklistCard': {AgentHealthChecklistCard: 'Health'},
    '../components/AgentScheduledTasksPanel': {AgentScheduledTasksPanel: 'Scheduled'},
    '../components/MarkdownView': {MarkdownView: 'Markdown'},
    // Expose even closed modal contents so the skill timer is checked independently.
    '../components/MotionModal': {MotionModal: 'Sheet', SheetPanel: 'Panel', SheetScrim: 'Scrim', SheetContentScrollView: 'Scroll'},
    '../components/clipboard': {},
  });
  const tabs = () => h.button('切换工作台标签').props;
  assert.equal(tabs().options.some(o => o.value === 'tools'), dev);
  assert.equal(tabs().value, dev ? 'tools' : 'files');
  assert.equal(Boolean(h.button('直测查看手机状态')), dev);
  tabs().onChange('reminders'); h.render();
  assert.ok(h.button('选择提醒时间 5 分钟'));
  assert.ok(h.button('确认保存技能定时'));
  assert.equal(Boolean(h.button('选择提醒时间 10 秒测试')), dev);
  assert.equal(Boolean(h.button('10 秒后测试技能通知')), dev);
  tabs().onChange('tools'); h.render();
  assert.equal(tabs().value, dev ? 'tools' : 'reminders');
});

test('Hotaru and Rurea switch in the same mounted panel with no launcher calls or restart prompt', async () => {
  const notifications = [], changes = [], unexpected = [];
  const agent = {
    syncDisplayName: async name => notifications.push(name),
    activeLauncherBrand: async () => unexpected.push('query'),
    switchLauncherBrand: async () => unexpected.push('launcher'),
    requestPinnedShortcut: async () => unexpected.push('shortcut'),
  };
  const brand = loadSource('core/brand.ts', {'react-native': {NativeModules: {OutpostAgent: agent}}});
  await brand.hydrateBrand();
  const tokens = loadSource('design/tokens.ts');
  const art = loadSource('core/brandArt.ts').brandArt;
  const unsubscribe = brand.subscribeBrand(() => {
    const id = brand.getBrandSnapshot().brand;
    changes.push([id, tokens.paletteOf('warm', 'light', id).bg, art[id].callBackground]);
  });
  const h = componentHarness('components/BrandSettingsPanel.tsx', 'BrandSettingsPanel', {}, {
    '../core/brand': brand, '../core/useBrand': {useBrandIdentity: brand.getBrandSnapshot},
    './SettingsRows': {useFocusHighlight: () => ({})}, './ui': {SectionLabel: 'Section'},
    './RureaDialog': {useDialog: () => () => unexpected.push('dialog')},
    '../design/haptics': {haptic() {}},
  });
  for (const name of ['Hotaru', 'Rurea']) {
    const label = '切换到 ' + name + ' 主题';
    await h.button(label).props.onPress();
    h.render();
    assert.equal(h.button(label).props.accessibilityState.selected, true);
  }
  unsubscribe();
  assert.deepEqual(changes.map(change => change[0]), ['hotaru', 'rurea']);
  assert.notEqual(changes[0][1], changes[1][1]);
  assert.notEqual(changes[0][2], changes[1][2]);
  assert.deepEqual(notifications, ['Hotaru', 'Rurea']);
  assert.deepEqual(unexpected, []);
});

test('Metro and Gradle default to the single registered Rurea shell', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const index = read('index.js');
  assert.ok(index.includes("import RureaApp from './src/rurea/RureaApp'"));
  assert.ok(index.includes("registerComponent('DshPocket', () => RureaApp)"));
  assert.equal(index.match(/registerComponent\(/g).length, 1);
  assert.doesNotMatch(read('metro.config.js') + read('android/app/build.gradle'), /index\.rurea|DSH_RUREA_ENTRY/);
});
