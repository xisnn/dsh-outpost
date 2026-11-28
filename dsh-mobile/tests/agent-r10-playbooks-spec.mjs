import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { componentHarness, loadSource } from './support/component-harness.mjs';
import { hookHarness } from './support/hook-harness.mjs';

const screen = 'screens/AgentPlaybooksScreen.tsx';
const tokens = loadSource('design/tokens.ts');
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const afterSearch = () => new Promise((resolve) => setTimeout(resolve, 220));
const readMobile = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const learnedBook = {
  packageName: 'test.notes', appName: '本机笔记', appVersion: '2.0', summary: '整理离线笔记',
  entryHints: ['点底部笔记', '打开搜索'], pitfalls: ['先退出编辑状态'], shortcuts: ['首页 → 最近打开'],
  keywords: ['备忘录'], pinned: false, stale: true, source: 'auto', updatedAt: 20,
};
const pinnedBook = {
  ...learnedBook, packageName: 'test.files', appName: '本机文件', summary: '浏览文件',
  pinned: true, source: 'user', stale: false, updatedAt: 10,
};
const mapApp = {
  packageName: 'test.map', label: '本机地图', category: '出行与地图', summary: '查公交与路线',
  keywords: ['公交', '路线'], source: 'builtin', paymentRestricted: false, updatedAt: 0, hasPlaybook: false,
};
const bankApp = {
  ...mapApp, packageName: 'test.bank', label: '本机银行', category: '支付与银行',
  summary: '查询账户', keywords: [], paymentRestricted: true,
};

function nodes(node) {
  if (!node || typeof node !== 'object') return [];
  if (typeof node.type === 'function') return nodes(node.type(node.props));
  return [node, ...node.children.flat(Infinity).flatMap(nodes)];
}

function text(tree) {
  return nodes(tree).filter((node) => node.type === 'Text').map((node) => node.children.join('')).join('\n');
}

function control(tree, label, type) {
  const node = nodes(tree).find((item) => item.props.accessibilityLabel === label);
  assert.equal(node?.type, type, label);
  return node.props;
}

function press(tree, label) {
  const props = control(tree, label, 'Pressable');
  assert.equal(props.accessibilityRole, 'button');
  assert.equal(props.disabled, false);
  props.onPress();
}

function change(tree, label, value) {
  control(tree, label, 'TextInput').onChangeText(value);
}

function playbooksHarness(bridge, initial = {}) {
  const theme = { ...tokens, colors: tokens.lightPalette };
  const alerts = [];
  const h = hookHarness((react) => {
    const native = {
      ...Object.fromEntries(['ActivityIndicator', 'ScrollView', 'Text', 'TextInput', 'View'].map((name) => [name, name])),
      Alert: { alert: (...args) => alerts.push(args) },
      FlatList: ({ data, renderItem, keyExtractor, ListHeaderComponent, ListEmptyComponent }) => ({
        type: 'FlatList', props: {}, children: [
          ListHeaderComponent,
          data?.length ? data.map((item, index) => {
            assert.equal(keyExtractor(item), item.packageName);
            return renderItem({ item, index });
          }) : ListEmptyComponent,
        ],
      }),
      StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
      NativeModules: { OutpostAgent: bridge },
      Platform: { OS: 'android' },
    };
    return loadSource(screen, {
      react, 'react-native': native,
      '../components/Header': { Header: 'Header' },
      '../components/MotionPressable': { MotionPressable: 'Pressable' },
      '../components/SlideSegmented': { SlideSegmented: 'SlideSegmented' },
      '../design/theme': { useTheme: () => ({ ...theme }) },
    }).AgentPlaybooksScreen;
  }, initial);
  return { ...h, theme, alerts };
}

test('learned manuals render their sources, hints, pitfalls and pin state in all CDS palettes', async () => {
  let loads = 0;
  const h = playbooksHarness({
    listAppPlaybooks: async () => { loads += 1; return [learnedBook, pinnedBook]; },
    listAppCatalog: () => assert.fail('Catalog should only load when selected'),
  }, { active: false });
  assert.equal(loads, 0);
  h.render({ active: true });
  await nextTurn();
  assert.equal(loads, 1);
  for (const colors of [tokens.lightPalette, tokens.warmPalette, tokens.darkPalette]) {
    h.theme.colors = colors;
    const tree = h.render();
    assert.equal(tree.props.style.backgroundColor, colors.bg);
    assert.ok(nodes(tree).some((node) => node.props.style?.backgroundColor === colors.bgRaised));
    const tabs = control(tree, '应用手册视图', 'SlideSegmented');
    assert.equal(tabs.options.map(({ label }) => label).join(' / '), '已学手册 / 应用能力地图');
    assert.equal(tabs.value, 'playbooks');
    const visible = text(tree);
    assert.match(visible, /本机文件\ntest\.files\n手动编辑 · 已锁定/);
    assert.match(visible, /本机笔记\ntest\.notes\n自动沉淀 · 未锁定[\s\S]*入口提示\n点底部笔记\n打开搜索\n常见陷阱\n先退出编辑状态/);
    assert.match(visible, /可能已过期/);
    assert.ok(visible.indexOf('本机文件') < visible.indexOf('本机笔记'));
  }
  h.unmount();
});

test('the catalog searches installed apps through native and blocks creation on payment rows', async () => {
  const queries = [];
  let finishOldSearch;
  const bridge = {
    listAppPlaybooks: async () => [],
    listAppCatalog: async (query) => {
      queries.push(query);
      if (query === '旧查询') return new Promise((resolve) => { finishOldSearch = resolve; });
      if (query === '公交') return [mapApp];
      return query === null ? [mapApp, bankApp] : [];
    },
  };
  const { agentClient } = loadSource('core/agent.ts', {
    'react-native': { NativeModules: { OutpostAgent: bridge }, Platform: { OS: 'android' } },
  });
  assert.equal((await agentClient.listAppCatalog()).length, 2);
  assert.deepEqual(queries.splice(0), [null]);
  const h = playbooksHarness(bridge);
  await nextTurn();
  assert.match(text(h.render()), /暂无已学手册/);
  press(h.render(), '查找应用并新建手册');
  h.render();
  await nextTurn();
  let tree = h.render();
  assert.match(text(tree), /本机地图\ntest\.map\n出行与地图 · 系统内置\n查公交与路线\n公交 · 路线/);
  assert.match(text(tree), /本机银行[\s\S]*支付限制 · 无法创建手册/);
  assert.ok(!nodes(tree).some((node) => node.type === 'Pressable' && node.props.accessibilityLabel.includes('本机银行')));
  assert.deepEqual(queries, [null]);

  change(tree, '搜索已安装应用', '旧查询');
  h.render();
  await afterSearch();
  change(h.render(), '搜索已安装应用', ' 公交 ');
  h.render();
  await afterSearch();
  assert.deepEqual(queries, [null, '旧查询', '公交']);
  finishOldSearch([bankApp]);
  await nextTurn();
  assert.match(text(h.render()), /本机地图/);
  assert.doesNotMatch(text(h.render()), /本机银行/);

  change(h.render(), '搜索已安装应用', '没有结果');
  h.render();
  await afterSearch();
  assert.match(text(h.render()), /没有匹配的已安装应用/);
  h.unmount();
});

test('create, edit, lock, unlock and delete manuals through the actual screen and native bridge', async () => {
  const calls = [];
  let book;
  let saveError = 'PLAYBOOK_PAYMENT_RESTRICTED';
  const h = playbooksHarness({
    listAppPlaybooks: async () => book ? [book] : [],
    listAppCatalog: async () => [{ ...mapApp, hasPlaybook: Boolean(book) }],
    saveAppPlaybook: async (payload) => {
      calls.push(['save', payload]);
      if (saveError) throw new Error(saveError);
      book = { ...payload, appName: mapApp.label, pinned: book?.pinned ?? false, stale: false, source: 'user', updatedAt: 25 };
      return book;
    },
    setAppPlaybookPinned: async (packageName, pinned) => {
      calls.push(['pin', packageName, pinned]);
      book = { ...book, pinned };
      return book;
    },
    deleteAppPlaybook: async (packageName) => {
      calls.push(['delete', packageName]);
      book = undefined;
      return true;
    },
  });
  await nextTurn();
  press(h.render(), '查找应用并新建手册');
  h.render();
  await nextTurn();
  press(h.render(), '新建手册 本机地图');
  assert.match(text(h.render()), /本机地图\ntest\.map/);
  change(h.render(), '入口提示', ' 首页 → 路线 \n\n 切换公交 ');
  change(h.render(), '常见陷阱', '避免误点打车');
  change(h.render(), '快捷路径', '首页 → 地点');
  change(h.render(), '搜索关键词', '交通');
  press(h.render(), '保存手册');
  await nextTurn();
  assert.ok(nodes(h.render()).some((node) => node.props.accessibilityRole === 'alert' && node.children.includes(saveError)));
  assert.equal(control(h.render(), '常见陷阱', 'TextInput').value, '避免误点打车');

  saveError = null;
  const saveButton = control(h.render(), '保存手册', 'Pressable');
  saveButton.onPress();
  saveButton.onPress();
  await nextTurn();
  h.render();
  await nextTurn();
  assert.equal(calls.length, 2, 'A second tap during the same save cannot duplicate the mutation');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), ['save', {
    packageName: mapApp.packageName, summary: '', entryHints: ['首页 → 路线', '切换公交'],
    pitfalls: ['避免误点打车'], shortcuts: ['首页 → 地点'], keywords: ['交通'],
  }]);
  assert.match(text(h.render()), /手动编辑 · 未锁定[\s\S]*切换公交/);

  press(h.render(), '锁定手册 本机地图');
  await nextTurn();
  assert.match(text(h.render()), /已锁定/);
  assert.deepEqual(calls.at(-1), ['pin', mapApp.packageName, true]);
  press(h.render(), '编辑手册 本机地图');
  assert.equal(control(h.render(), '搜索关键词', 'TextInput').value, '交通');
  change(h.render(), '能力摘要', ' 查看路线换乘 ');
  change(h.render(), '搜索关键词', '');
  press(h.render(), '保存手册');
  await nextTurn();
  assert.match(text(h.render()), /已锁定\n(?:手册记录版本[^\n]*\n)?查看路线换乘/);
  assert.equal(calls.at(-1)[1].summary, '查看路线换乘');
  assert.equal(calls.at(-1)[1].keywords.length, 0);
  assert.equal(Object.hasOwn(calls.at(-1)[1], 'pinned'), false);

  press(h.render(), '解除锁定 本机地图');
  await nextTurn();
  assert.match(text(h.render()), /未锁定/);
  assert.deepEqual(calls.at(-1), ['pin', mapApp.packageName, false]);
  press(h.render(), '锁定手册 本机地图');
  await nextTurn();
  press(h.render(), '删除手册 本机地图');
  const [title, name, buttons] = h.alerts.at(-1);
  assert.equal(title, '删除应用手册？');
  assert.equal(name, mapApp.label);
  assert.equal(buttons[0].style, 'cancel');
  assert.deepEqual(calls.at(-1), ['pin', mapApp.packageName, true]);
  buttons[1].onPress();
  await nextTurn();
  assert.deepEqual(calls.at(-1), ['delete', mapApp.packageName]);
  assert.match(text(h.render()), /暂无已学手册/);
  await nextTurn();
  h.unmount();
});

test('the workbench menu opens the playbook route in the standalone and legacy shells', () => {
  const menuCalls = [];
  const menu = componentHarness('components/AgentMoreMenuSheet.tsx', 'AgentMoreMenuSheet', {
    styles: {}, tv: { colors: tokens.lightPalette }, visible: true,
    onClose: () => menuCalls.push('close'), onOpenPlaybooks: () => menuCalls.push('playbooks'),
  }, {
    './MotionModal': { MotionModal: 'Modal' }, './RureaLiveAvatar': { RureaLiveAvatar: 'Avatar' },
    './SlideSegmented': { SlideSegmented: 'SlideSegmented' },
  });
  menu.button('打开应用手册').props.onPress();
  assert.deepEqual(menuCalls, ['close', 'playbooks']);

  let nav;
  const react = {
    createElement(type, props, ...children) {
      if (type === 'NavHost') nav = props;
      return { type, props: props ?? {}, children };
    },
    useState: (value) => [value, () => {}], useCallback: (fn) => fn,
  };
  const screenModules = Object.fromEntries([
    'AgentButlerScreen', 'AgentDemoScreen', 'AgentSettingsScreen', 'AgentMemoryScreen',
    'AgentHistoryScreen', 'AgentNodesScreen', 'AgentWorkspaceScreen', 'BackgroundDisplayScreen',
  ].map((name) => [`../screens/${name}`, { [name]: name }]));
  let loads = 0;
  const { default: RureaApp } = loadSource('rurea/RureaApp.tsx', {
    ...screenModules, react: { ...react, default: react },
    'react-native': { StatusBar: 'StatusBar' },
    'react-native-gesture-handler': { GestureHandlerRootView: 'GestureHandlerRootView' },
    'react-native-safe-area-context': { SafeAreaProvider: 'SafeAreaProvider' },
    '@gorhom/bottom-sheet': { BottomSheetModalProvider: 'BottomSheetModalProvider' },
    '@react-native-async-storage/async-storage': {},
    '../design/theme': { ThemeProvider: 'ThemeProvider' }, '../design/motion': { MotionProvider: 'MotionProvider' },
    '../core/agent': {}, '../nav/NavHost': { NavHost: 'NavHost' },
    './RureaSplashOverlay': { RureaSplashOverlay: 'RureaSplashOverlay' },
    get '../screens/AgentPlaybooksScreen'() { loads += 1; return { AgentPlaybooksScreen: 'AgentPlaybooksScreen' }; },
  });
  RureaApp();
  assert.equal(loads, 0);
  const route = nav.render({ name: 'AgentPlaybooks' }, false);
  assert.equal(route.type, 'AgentPlaybooksScreen');
  assert.equal(route.props.active, false);
  assert.equal(loads, 1);
  assert.match(readMobile('src/screens/AgentButlerScreen.tsx'), /onOpenPlaybooks=\{\(\) => nav\.push\('AgentPlaybooks'\)\}/);
  assert.match(readMobile('src/App.tsx'), /case 'AgentPlaybooks':[\s\S]*?return <AgentPlaybooksScreen active=\{active\} \/>/);
});

test('PhoneOpenTool reads playbooks only on the successful phone_open path', () => {
  const nativePath = 'android/app/src/main/java/com/dshpocket/agent';
  const runtime = readMobile(`${nativePath}/AgentRuntime.kt`);
  const tools = readMobile(`${nativePath}/PhoneTools.kt`);
  assert.match(runtime, /val appPlaybooks by lazy\s*\{/);
  assert.match(runtime, /PhoneTools\(app,\s*::installedApps,\s*appPlaybooks,\s*workspaceDocuments\)\s*\{[^}]*\}\.all\(\)/);
  assert.match(tools, /PhoneOpenTool\(context,\s*handoff,\s*appPlaybooks\)/);
  const open = tools.slice(tools.indexOf('private class PhoneOpenTool'), tools.indexOf('internal class AppShortcutOpenTool'));
  assert.match(open, /name = "phone_open"[\s\S]*?"required" to listOf\("package"\)/);
  assert.doesNotMatch(open, /appPlaybooks\.(?:get|checkVersionStaleness)/);
  assert.match(open, /PhoneOpenPolicy\.preLaunchRefusal[\s\S]+PhoneBridge\.openApp\(context, packageName\)[\s\S]+if \(result != "OK"\)[\s\S]+openedAppResult\(context, handoff, appPlaybooks, packageName\)/);
  const result = tools.slice(tools.indexOf('private fun openedAppResult'), tools.indexOf('private class PhoneTapTool'));
  const gates = [
    'PhoneBridge.waitForPackage(packageName', 'PhoneBridge.isCancelled()', 'screen.locked',
    'AppCatalog::isPaymentRestricted', 'openScreenSensitive(context, screen)', 'screen.error != null', 'screen.packageName != packageName',
    'appPlaybooks.checkVersionStaleness(packageName', 'book?.renderForPrompt()', 'PhoneBridge.screenJson(screen)',
  ];
  let index = -1;
  for (const gate of gates) {
    const next = result.indexOf(gate, index + 1);
    assert.ok(next > index, `first-screen verification must encounter ${gate} in order`);
    index = next;
  }
  assert.match(result, /"OPENED \$packageName\\n" \+ PhoneBridge\.screenJson\(screen\)/);
  assert.match(result, /if \(playbook\.isNullOrBlank\(\)\) screenContent else "\$screenContent\\n\\n\$playbook"/);
});

test('all tracked React Native Agent files stay isolated from dsh app state', () => {
  const root = new URL('../../', import.meta.url);
  const tracked = execFileSync('git', ['ls-files', '-z', '--', 'dsh-mobile/src'], {
    cwd: fileURLToPath(root), encoding: 'utf8',
  }).split('\0');
  const agentFiles = new Set(tracked.filter((file) => /^Agent.*\.[cm]?[jt]sx?$/i.test(posix.basename(file))));
  assert.ok(agentFiles.size > 0);
  agentFiles.add(`dsh-mobile/src/${screen}`);
  for (const file of agentFiles) {
    const code = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(code, /\b(?:useApp|AppContext)\b/, file);
  }
  for (const file of [`src/${screen}`, 'src/core/agent.ts']) {
    assert.doesNotMatch(readMobile(file), /\bstructuredClone\b/, file);
  }
});
