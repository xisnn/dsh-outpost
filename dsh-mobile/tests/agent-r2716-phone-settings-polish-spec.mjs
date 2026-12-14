import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const { HOME_MASTER_SWITCH } = loadSource('core/settingsHome.ts');

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const flattenStyle = style => Array.isArray(style)
  ? Object.assign({}, ...style.map(flattenStyle))
  : style && typeof style === 'object' ? style : {};

test('R27.16 phone settings are grouped, compact, and keep the full secondary-display surface reachable', () => {
  const screen = `${read('src/screens/AgentSettingsScreen.tsx')}\n${read('src/screens/AgentSettingsSubpages.tsx')}`;
  const common = screen.indexOf("settingsText('group.phoneCommon')");
  const preferences = screen.indexOf("settingsText('group.phonePreferences')");
  const diagnostics = screen.indexOf("settingsText('group.phoneDiagnostics')");
  assert.ok(common >= 0 && common < preferences && preferences < diagnostics);
  assert.match(screen, /title=\{settingsText\('item\.accessibility'\)\}/);
  assert.match(screen, /title=\{settingsText\('item\.background'\)\}/);
  assert.match(screen, /nav\.push\('BackgroundDisplay'\)/);
  assert.match(screen, /<AppAccessPanel section="phone"/);
  assert.match(screen, /<PhoneHealthChecklist/);
  assert.doesNotMatch(screen, /<BackgroundDisplayScreen embedded|<AgentHealthChecklistCard/);

  const background = read('src/screens/BackgroundDisplayScreen.tsx');
  for (const entry of ['SystemAssistantCard', 'RunPowerPreferences', 'BackgroundScreenFullscreenModal', 'StableFrameImage', 'pairCode', 'connectPortInput', 'setAutoStart', 'AgentTouchFeedbackOverlay']) {
    assert.ok(background.includes(entry), `secondary-display entry must remain reachable: ${entry}`);
  }
  assert.match(background, /const \[advancedOpen, setAdvancedOpen\] = useState\(diagnostics\)/);

  const access = read('src/components/AppAccessPanel.tsx');
  assert.match(access, /<SettingsCard>[\s\S]*lowrisk\.capsule\.title[\s\S]*lowrisk\.mute\.title/);
  assert.match(access, /<DangerSwitchCard[\s\S]*danger\.repair\.title/);
  assert.doesNotMatch(access, /打开 Android 无障碍设置/);

  const health = read('src/components/PhoneHealthChecklist.tsx');
  assert.match(health, /useState\(false\)/);
  assert.match(health, /buildHealthChecklist/);
  assert.match(health, /expanded=\{expanded\}/);
  assert.match(health, /title="刷新自检结果"/);
});

test('R27.16 pause uses a two-stroke vector at the shared settings icon size', () => {
  assert.equal(HOME_MASTER_SWITCH.icon, 'pause');
  const rows = read('src/components/SettingsRows.tsx');
  assert.match(rows, /<PauseGlyph size=\{SETTINGS_ICON_GLYPH\} color=\{tv\.colors\.textSecondary\}/);
  assert.doesNotMatch(read('src/core/settingsHome.ts'), /⏸/);

  const h = componentHarness('components/VectorGlyphs.tsx', 'PauseGlyph', { size: 18, color: '#666666' });
  const bars = h.nodes().filter(node => flattenStyle(node.props?.style).backgroundColor === '#666666');
  assert.equal(bars.length, 2);
  const styles = bars.map(bar => flattenStyle(bar.props.style));
  assert.equal(styles[0].width, styles[1].width);
  assert.ok(styles[0].width >= 1.4);
  assert.equal(styles[0].height, 12);
  assert.equal(styles[0].borderRadius, styles[0].width / 2);
});

test('R27.16 attention is only a seven-dp gold dot and disappears without replacement copy', () => {
  const h = componentHarness('components/SettingsRows.tsx', 'SettingsRow', {
    title: '默认数字助理', trailing: 'arrow', attention: true,
  });
  const dot = h.find(node => node.props?.importantForAccessibility === 'no');
  assert.ok(dot);
  const style = flattenStyle(dot.props.style);
  assert.equal(style.width, 7);
  assert.equal(style.height, 7);
  assert.equal(style.backgroundColor, h.theme.colors.gold);
  assert.equal(h.text().includes('未设置'), false);
  assert.equal(h.text().includes('尚未'), false);

  h.render({ attention: false });
  assert.equal(h.find(node => node.props?.importantForAccessibility === 'no'), undefined);
  assert.equal(h.text().includes('已设置'), false);
});

test('settings consume native assistant and background receipts independently', async () => {
  const listeners = new Map();
  const pushed = [];
  let openedAssistant = 0;
  let accessState = true;
  let selected = false;
  let assistantRead;
  let backgroundRead;
  let poll;
  const appState = {
    currentState: 'active',
    addEventListener(type, fn) {
      const callbacks = listeners.get(type) ?? new Set();
      callbacks.add(fn);
      listeners.set(type, callbacks);
      return { remove: () => callbacks.delete(fn) };
    },
  };
  function emit(type, value) {
    if (type === 'change') appState.currentState = value;
    for (const listener of listeners.get(type) ?? []) listener(value);
  }
  const receipt = {
    supported: true, connected: false, displayId: -1, permissionGranted: false,
    builtinPaired: true, builtinAvailable: false, state: 'idle',
  };
  let background = receipt;
  const model = {
    supported: true, protocol: 'OPENAI_COMPAT', model: 'test', hasKey: true, baseUrl: 'https://example.invalid/v1',
  };
  const bridge = {
    getModelSettings: async () => JSON.stringify(model),
    getRureaPaused: async () => false,
    getPhoneCapabilities: async () => JSON.stringify({ supported: true, accessibilityEnabled: accessState, accessibilityConnected: accessState, notificationsEnabled: false }),
    openAssistantSettings: async () => { openedAssistant += 1; },
    isDefaultAssistant: () => assistantRead?.() ?? Promise.resolve(selected),
    backgroundStatus: async () => JSON.stringify(await (backgroundRead?.() ?? Promise.resolve(background))),
  };
  const component = componentHarness('screens/AgentSettingsScreen.tsx', 'AgentSettingsScreen', {}, {
    '../nav/NavHost': { useNav: () => ({ canGoBack: true, pop() {}, push: (...args) => pushed.push(args) }) },
    '../nav/SettingsPageNavigator': { SettingsPageNavigator: ({ page, children }) => children[0](page) },
    '../components/LocalConfigurationPanel': { LocalConfigurationPanel: 'local-configuration' },
    '../components/AppAccessPanel': { AppAccessPanel: 'access' },
    '../components/PhoneHealthChecklist': { PhoneHealthChecklist: 'health' },
    '../components/AgentScreenOffNotice': { AgentScreenOffNotice: () => null },
    '../components/AgentRecoveryCard': { AgentRecoveryCard: () => null },
    '../components/Header': { Header: 'header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/ui': { SectionLabel: 'section-label' },
    '../core/agentScreenRefresh': { startAgentScreenPoll: refresh => { poll = refresh; return () => { if (poll === refresh) poll = undefined; }; } },
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', ScrollView: 'ScrollView', Switch: 'Switch',
      NativeModules: { OutpostAgent: bridge },
      NativeEventEmitter: class { addListener() { return { remove() {} }; } },
      Platform: { OS: 'android', Version: 36, select: values => values.android ?? values.default },
      AppState: appState, Keyboard: { dismiss() {} },
      BackHandler: { addEventListener: () => ({ remove() {} }) },
      StyleSheet: { create: value => value, hairlineWidth: 1, absoluteFill: {} },
      Animated: { Value: class { interpolate() { return 0; } }, View: 'animated-view' },
    },
  });
  let cleanups = component.effects.map(effect => effect());
  await tick(); component.render();
  const status = () => component.text();
  const phone = () => component.button('手机与副屏');
  const selectPhone = async () => {
    phone().props.onPress();
    cleanups.forEach(fn => fn?.());
    component.render();
    cleanups = component.effects.map(effect => effect());
    await tick(); component.render();
  };
  const hasAttention = () => component.nodes().some(node => node.props.importantForAccessibility === 'no' && flattenStyle(node.props.style).backgroundColor === component.theme.colors.gold);
  assert.match(status(), /均衡模式/);
  assert.doesNotMatch(status(), /均衡模式（/);
  assert.match(status(), /通知总开关关着/);
  assert.doesNotMatch(status(), /内置助手|后台副屏需要配对/);
  assert.equal(hasAttention(), true);
  await selectPhone();
  assert.equal(hasAttention(), true);
  component.button('打开系统默认助理设置').props.onPress();
  await tick();
  assert.equal(openedAssistant, 1);
  selected = true;
  emit('change', 'background'); emit('change', 'active'); emit('focus');
  await tick(); component.render();
  assert.equal(hasAttention(), false);
  component.find(node => node.type === 'header').props.onBack();
  cleanups.forEach(fn => fn?.());
  component.render(); cleanups = component.effects.map(effect => effect());
  await tick(); component.render();
  assert.equal(hasAttention(), false);

  background = { ...receipt, builtinPaired: false, state: 'wireless_setup_required' };
  await poll(); component.render();
  assert.match(status(), /后台副屏需要配对/);
  component.button('去处理').props.onPress();
  assert.equal(pushed.at(-1)[0], 'BackgroundDisplay');
  assert.equal(openedAssistant, 1);
  background = { ...receipt, state: 'wireless_connect_required' };
  await poll(); component.render();
  assert.match(status(), /后台副屏暂未连接/);

  let initialBackground;
  backgroundRead = () => new Promise(resolve => { initialBackground = resolve; });
  emit('focus');
  backgroundRead = undefined;
  background = { ...receipt, connected: true, displayId: 12, state: 'running' };
  await poll(); component.render();
  initialBackground({ ...receipt, state: 'permission_revoked' });
  await tick(); component.render();
  assert.match(status(), /通知总开关关着/);

  let staleBackground;
  let staleAssistant;
  backgroundRead = () => new Promise(resolve => { staleBackground = resolve; });
  assistantRead = () => new Promise(resolve => { staleAssistant = resolve; });
  emit('change', 'active');
  backgroundRead = undefined; assistantRead = undefined;
  background = { ...receipt, connected: true, displayId: 12, state: 'running' };
  emit('change', 'background'); emit('change', 'active'); emit('focus');
  await tick();
  staleBackground({ ...receipt, state: 'permission_revoked' }); staleAssistant(false);
  await tick(); component.render();
  assert.match(status(), /通知总开关关着/);
  assert.equal(hasAttention(), false);
  backgroundRead = async () => { throw Error('status unavailable'); };
  assistantRead = async () => { throw Error('role state unavailable'); };
  emit('change', 'background'); emit('change', 'active'); emit('focus');
  await tick(); component.render();
  assert.match(status(), /通知总开关关着/);
  assert.equal(hasAttention(), false);
  cleanups.forEach(fn => fn?.());
  assert.ok([...listeners.values()].every(callbacks => callbacks.size === 0));
  assert.equal(poll, undefined);
});

test('settings search opens the same background screen as the phone row and retains the query for return', () => {
  const pushed = [];
  const screen = componentHarness('screens/AgentSettingsScreen.tsx', 'AgentSettingsScreen', {}, {
    '../nav/NavHost': { useNav: () => ({ canGoBack: true, pop() {}, push: (...args) => pushed.push(args) }) },
    '../nav/SettingsPageNavigator': { SettingsPageNavigator: ({ page, children }) => children[0](page) },
    '../components/AppAccessPanel': { AppAccessPanel: 'access' },
    '../components/PhoneHealthChecklist': { PhoneHealthChecklist: 'health' },
    '../components/AgentScreenOffNotice': { AgentScreenOffNotice: () => null },
    '../components/Header': { Header: 'header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', ScrollView: 'ScrollView', Switch: 'Switch',
      NativeModules: { OutpostAgent: { setFloatingCapsule() {} } },
      Platform: { OS: 'android', Version: 36, select: values => values.android ?? values.default },
      Keyboard: { dismiss() {} },
      StyleSheet: { create: value => value, hairlineWidth: 1, absoluteFill: {} },
      Animated: { Value: class { interpolate() { return 0; } }, View: 'animated-view' },
    },
  });
  const search = () => screen.find(node => node.type === 'TextInput');
  search().props.onChangeText('后台副屏');
  screen.render();
  screen.find(node => node.props.accessibilityLabel?.startsWith('后台副屏，')).props.onPress();
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0][0], 'BackgroundDisplay');
  screen.render({ active: false });
  screen.render({ active: true });
  assert.equal(search().props.value, '后台副屏');
  search().props.onChangeText('悬浮球');
  screen.render();
  screen.find(node => node.props.accessibilityLabel?.startsWith('全局悬浮胶囊，')).props.onPress();
  screen.render();
  assert.equal(screen.find(node => node.type === 'header').props.title, '手机与副屏');
  screen.button('后台副屏').props.onPress();
  assert.equal(pushed.length, 2);
  assert.equal(pushed[1][0], 'BackgroundDisplay');
});

test('the capsule search focus key is on the switch that persists the native setting', async () => {
  const writes = [];
  const { FOCUS_KEYS } = loadSource('core/settingsFocus.ts');
  const panel = componentHarness('components/AppAccessPanel.tsx', 'AppAccessPanel', { section: 'phone' }, {
    './SettingsRows': { SettingsCard: 'card', SettingsRow: 'settings-row', DangerSwitchCard: 'danger-card' },
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', StyleSheet: { create: value => value },
      NativeModules: { OutpostAgent: { setFloatingCapsule: async value => { writes.push(value); return true; } } },
    },
  });
  const capsule = () => panel.button('全局悬浮胶囊');
  assert.equal(capsule().props.focusKey, FOCUS_KEYS.FLOATING_CAPSULE);
  assert.equal(capsule().props.trailing, 'switch');
  capsule().props.onValueChange(true);
  await tick(); panel.render();
  assert.deepEqual(writes, [true]);
  assert.equal(capsule().props.checked, true);
});

test('background pairing reuses the native guide and retries without claiming an unavailable launch succeeded', async () => {
  const calls = [];
  const launchResults = [{ opened: false, guideShown: true }, { opened: true, guideShown: false }, { opened: false }];
  let preparation = { action: 'proceed' };
  const screen = componentHarness('screens/BackgroundDisplayScreen.tsx', 'BackgroundDisplayScreen', { guideOnly: true }, {
    '../core/agent': { agentClient: {
      prepareSystemAuthorization: async () => preparation,
      backgroundStartPairingGuide: async () => { calls.push('notifications'); return null; },
      openWirelessDebuggingSettings: async () => { calls.push('system-entry'); return launchResults.shift(); },
    } },
    '../core/agentCapabilities': {},
    '../core/agentRecovery': { canStopBackgroundDisplay: () => false, isBackgroundFailureState: () => false },
    '../core/agentTouchFeedback': { useAgentTouchFeedback: () => [] },
    '../components/Header': { Header: 'Header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/StableFrameImage': { StableFrameImage: 'Image' },
    '../components/AgentTouchFeedbackOverlay': { AgentTouchFeedbackOverlay: 'Overlay' },
    '../components/BackgroundScreenFullscreenModal': { BackgroundScreenFullscreenModal: 'Modal' },
    '../components/SystemAssistantCard': { SystemAssistantCard: 'SystemAssistantCard' },
  });
  assert.ok(screen.button('设置悬浮窗权限'));
  assert.equal(screen.button('无线调试 6 位配对码'), undefined);
  screen.button('手填配对码').props.onPress();
  screen.render();
  assert.equal(screen.button('无线调试 6 位配对码').props.maxLength, 6);
  assert.equal(screen.button('无线调试配对端口').props.maxLength, 5);
  assert.deepEqual(calls, []);
  const press = async () => {
    screen.button('开始通知栏配对并打开无线调试').props.onPress();
    await tick(); screen.render();
  };
  for (let step = 0; step < 2; step++) {
    await press();
    assert.doesNotMatch(screen.text(), /暂时无法打开/);
  }
  await press();
  assert.match(screen.text(), /暂时无法打开/);
  preparation = { action: 'blocked', hint: '请先停止任务' };
  await press();
  assert.deepEqual(calls, ['notifications', 'system-entry', 'notifications', 'system-entry', 'notifications', 'system-entry']);
});

test('R27.16 leaves no legacy default-assistant status copy in the mobile source', () => {
  for (const file of [
    'src/components/AssistantSettings.tsx',
    'src/components/SettingsRows.tsx',
    'src/screens/AgentSettingsScreen.tsx',
    'src/core/settingsStrings.ts',
  ]) {
    assert.doesNotMatch(read(file), /尚未设为默认助理|尚未设置为默认助手|尚未设置成默认助手|Rurea 是当前默认助理/);
  }
});


test('R27.19 system assistant uses the background page card style and retains its switch', async () => {
  const tokens = loadSource('design/tokens.ts');
  for (const palette of [tokens.lightPalette, tokens.darkPalette]) {
    const theme = { ...tokens, colors: palette };
    const modules = { '../design/theme': { useTheme: () => theme } };
    const screen = componentHarness('screens/BackgroundDisplayScreen.tsx', 'BackgroundDisplayScreen', {}, {
      ...modules,
      '../core/agent': { agentClient: {} },
      '../core/agentCapabilities': {},
      '../core/agentRecovery': { canStopBackgroundDisplay: () => false, isBackgroundFailureState: () => false },
      '../core/agentTouchFeedback': { useAgentTouchFeedback: () => [] },
      '../components/Header': { Header: 'Header' },
      '../components/MotionPressable': { MotionPressable: 'Pressable' },
      '../components/StableFrameImage': { StableFrameImage: 'Image' },
      '../components/AgentTouchFeedbackOverlay': { AgentTouchFeedbackOverlay: 'Overlay' },
      '../components/BackgroundScreenFullscreenModal': { BackgroundScreenFullscreenModal: 'Modal' },
      '../components/SystemAssistantCard': { SystemAssistantCard: 'SystemAssistantCard' },
    });
    const shared = screen.find(node => node.type === 'SystemAssistantCard').props.style;
    const contents = screen.find(node => node.type === 'ScrollView').props.contentContainerStyle;
    assert.equal(contents.padding, theme.layout.screenPadding);
    const dailyCard = screen.find(node => node.type === 'View' && node.children.some(child =>
      child?.type === 'Text' && child.children.includes('\u65e5\u5e38\u504f\u597d')));
    assert.equal(shared, dailyCard.props.style);
    assert.equal(shared.padding, theme.space.lg);
    assert.equal(shared.borderRadius, theme.radius.xl);
    assert.equal(shared.backgroundColor, palette.surfaceElevated);

    let saved = null;
    const card = componentHarness('components/SystemAssistantCard.tsx', 'SystemAssistantCard', { active: true, style: shared }, {
      ...modules,
      'react-native': {
        NativeModules: { OutpostAgent: {
          getSystemAssistantStatus: async () => JSON.stringify({ detected: true }),
          setSystemAssistantEnabled: async enabled => { saved = enabled; return enabled; },
        } },
        Platform: { OS: 'android' },
        StyleSheet: { create: styles => styles, hairlineWidth: 1 },
        View: 'View', Text: 'Text', Switch: 'Switch',
      },
    });
    card.effects[0]();
    await tick();
    const root = card.render();
    assert.equal(flattenStyle(root.props.style).marginHorizontal, undefined);
    assert.equal(flattenStyle(root.props.style).padding, shared.padding);
    const titleRow = card.find(node => node.type === 'View' && node.children.some(child =>
      child?.type === 'Text' && child.children.includes('\u672c\u673a\u7cfb\u7edf\u52a9\u624b MCP')));
    assert.equal(titleRow.children[0].type, 'Text');
    const enabled = card.find(node => node.type === 'Switch');
    assert.equal(enabled.props.disabled, false);
    enabled.props.onValueChange(true);
    await tick();
    assert.equal(saved, true);
    const standalone = card.render({ style: undefined });
    assert.equal(flattenStyle(standalone.props.style).marginHorizontal, theme.layout.screenPadding);
  }
});

test('R27.19 idle compact avatar hides the online dot and keeps active and setup indicators', () => {
  const mark = '#01845f';
  let taps = 0;
  const avatar = componentHarness('components/RureaLiveAvatar.tsx', 'RureaLiveAvatar', {
    variant: 'compact', reduceMotionOverride: true, statusDotColor: mark, onTap: () => { taps++; },
  }, {
    '../core/useBrand': { useBrandAvatar: () => ({ source: 1, live: 1, blink: null }), useDisplayName: () => 'Rurea' },
    './BuddyAvatar': { avatars: {}, BuddyAvatar: 'Image', resolveBuddyAvatarSource: () => undefined },
  });
  const dot = () => avatar.find(node => flattenStyle(node.props.style).backgroundColor === mark);
  assert.equal(dot(), undefined);
  avatar.render({ active: true });
  assert.ok(dot());
  avatar.render({ active: false, unconfigured: true });
  assert.ok(dot());
  avatar.render({ variant: 'hero', unconfigured: false });
  avatar.find(node => node.type === 'Pressable').props.onPress();
  assert.equal(taps, 1);
});

test('drawer highlights the group, exposes content on toggle and respects reduced motion', () => {
  const h = componentHarness('components/CollapsibleDrawer.tsx', 'CollapsibleDrawer', {
    title: '文件', open: false, onToggle() {}, children: '内容',
  });
  assert.equal(h.button('文件').props.accessibilityState.expanded, false);
  assert.equal(h.find(n => n.props.collapsable === false), undefined);
  h.button('文件').props.onPressIn();
  assert.equal(flattenStyle(h.render().props.style).backgroundColor, h.theme.colors.fillControl);
  h.button('文件').props.onPressOut();
  assert.equal(flattenStyle(h.render({open: true}).props.style).backgroundColor, h.theme.colors.brandWash);
  assert.equal(h.button('文件').props.accessibilityState.expanded, true);
  const body = h.find(n => n.props.collapsable === false);
  assert.ok(body);
  // Dynamic content resize adapts cleanly while ignoring transient 0-height collapse
  body.props.onLayout({ nativeEvent: { layout: { height: 180 } } });
  body.props.onLayout({ nativeEvent: { layout: { height: 0 } } });
  body.props.onLayout({ nativeEvent: { layout: { height: 96 } } });
  assert.ok(h.render({open: true}));
  h.render({open: false});
  assert.equal(h.find(n => n.props.collapsable === false), undefined);
});

test('home approval capsule keeps its intrinsic width and checklist reveals all five checks', () => {
  const h = componentHarness('components/SettingsRows.tsx', 'SettingsRow', {
    title: '安全与审批', trailing: 'capsule', capsule: { label: '均衡模式', tone: 'neutral' },
  });
  const capsule = h.find(n => n.type === 'View' && n.children[0]?.children?.includes('均衡模式'));
  assert.equal(flattenStyle(capsule.props.style).flexShrink, 0);
  assert.equal(capsule.children[0].props.numberOfLines, 1);
  const phone = componentHarness('components/PhoneHealthChecklist.tsx', 'PhoneHealthChecklist', {
    modelConfigured: false, phone: null, onAction() {},
  });
  const count = () => phone.nodes().filter(n => n.props.accessibilityRole === 'button').length;
  assert.equal(count(), 1);
  phone.button('展开本机自检').props.onPress();
  phone.render();
  assert.equal(phone.button('收起本机自检').props.accessibilityState.expanded, true);
  assert.equal(count(), 6);
  phone.button('收起本机自检').props.onPress();
  phone.render();
  assert.equal(count(), 1);
});

test('package filter is scoped to the open drawer and empty results reach the bottom edge', async () => {
  const apps = [{ name: '地图', packageName: 'org.maps', blocked: false, recommended: false }];
  const native = { getAppAccess: async () => JSON.stringify({ apps }) };
  const panel = componentHarness('components/AppAccessPanel.tsx', 'AppAccessPanel', {}, {
    '../core/outpostBridge': { getOutpostAgentNative: () => native },
    '../core/agent': { supportsFloatingCapsule: () => false },
  });
  panel.effects.forEach(effect => effect());
  await tick(); panel.render();
  panel.button('展开高级包名筛选').props.onPress(); panel.render();
  assert.match(panel.text(), /org.maps/);
  panel.find(n => n.props.accessibilityLabel === '按包名筛选').props.onChangeText('no.match');
  panel.render();
  assert.doesNotMatch(panel.text(), /org.maps/);
  const group = panel.find(n => flattenStyle(n.props.style).marginHorizontal === -16);
  assert.equal(flattenStyle(group.props.style).marginBottom, -16);
  panel.button('收起高级包名筛选').props.onPress(); panel.render();
  assert.match(panel.text(), /地图/);
  assert.doesNotMatch(panel.text(), /org.maps/);
});
