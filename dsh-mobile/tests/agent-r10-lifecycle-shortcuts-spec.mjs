import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadSource } from './support/component-harness.mjs';
import { hookHarness } from './support/hook-harness.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const android = (file) => read(`android/app/src/main/java/com/dshpocket/agent/${file}.kt`);
const turn = () => new Promise((resolve) => setImmediate(resolve));

function nodes(node) {
  if (!node || typeof node !== 'object') return [];
  if (typeof node.type === 'function') return nodes(node.type(node.props));
  return [node, ...node.children.flat(Infinity).flatMap(nodes)];
}

function labeled(tree, label) {
  const match = nodes(tree).find(({ props }) => props.accessibilityLabel === label);
  assert.ok(match, label);
  return match.props;
}

function visibleText(tree) {
  return nodes(tree).filter(({ type }) => type === 'Text').map(({ children }) => children.join('')).join('\n');
}

test('stale state and version are visible and HTTPS shortcuts can be edited or removed', async () => {
  const first = 'https://example.org/guide';
  const second = 'https://example.org/articles';
  const replacement = 'https://example.org/trails';
  let book = {
    packageName: 'app.example', appName: '出行', appVersion: '1.2', source: 'user', updatedAt: 1,
    summary: '浏览路线', keywords: [], entryHints: [], pitfalls: [], shortcuts: [first, second], pinned: true, stale: true,
  };
  const patches = [];
  const bridge = {
    listAppPlaybooks: async () => [book],
    saveAppPlaybook: async (patch) => {
      patches.push(patch);
      book = { ...book, ...patch, appVersion: '2.0', stale: false };
      return book;
    },
  };
  const theme = loadSource('design/tokens.ts');
  const harness = hookHarness((react) => loadSource('screens/AgentPlaybooksScreen.tsx', {
    react,
    'react-native': {
      NativeModules: { OutpostAgent: bridge }, Platform: { OS: 'android' },
      StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
      ...Object.fromEntries(['Text', 'TextInput', 'View', 'ScrollView', 'ActivityIndicator'].map((key) => [key, key])),
      FlatList: ({ data, renderItem, ListHeaderComponent }) => ({
        type: 'FlatList', props: {}, children: [ListHeaderComponent, ...data.map((item) => renderItem({ item }))],
      }),
    },
    '../components/Header': { Header: 'Header' },
    '../components/AppPlaybookIcon': { AppPlaybookIcon: 'AppPlaybookIcon' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/CollapsibleDrawer': { CollapsibleDrawer: 'CollapsibleDrawer' },
    '../components/SlideSegmented': { SlideSegmented: 'SlideSegmented' },
    '../design/theme': { useTheme: () => ({ ...theme, colors: theme.lightPalette }) },
  }).AgentPlaybooksScreen);
  await turn();
  const original = harness.render();
  assert.match(visibleText(original), /手册记录版本 1\.2\n已过期/);
  assert.ok(visibleText(original).includes(`${first}\n${second}`));
  labeled(original, '编辑手册 出行').onPress();
  const input = labeled(harness.render(), '快捷路径');
  assert.equal(input.value, `${first}\n${second}`);
  assert.equal(input.multiline, true);
  input.onChangeText(`${second}\n${replacement}`);
  labeled(harness.render(), '保存手册').onPress();
  await turn();
  assert.deepEqual(Array.from(patches[0].shortcuts), [second, replacement]);
  const edited = visibleText(harness.render());
  assert.match(edited, /已锁定\n手动编辑\n手册记录版本 2\.0/);
  assert.doesNotMatch(edited, /已过期/);
  assert.ok(edited.includes(`${second}\n${replacement}`));
  assert.ok(!edited.includes(first));
  labeled(harness.render(), '编辑手册 出行').onPress();
  labeled(harness.render(), '快捷路径').onChangeText('');
  labeled(harness.render(), '保存手册').onPress();
  await turn();
  assert.deepEqual(Array.from(patches[1].shortcuts), []);
  harness.unmount();
});

test('shortcut launch stays bound to the validated Android package and display', () => {
  const tools = android('PhoneTools');
  assert.match(tools, /AppShortcutOpenTool\(context, handoff, appPlaybooks\)/);
  assert.match(tools, /name = "app_shortcut_open"[\s\S]+validate\(call, packageName\)[\s\S]+isDeviceLocked\(context\)[\s\S]+openScreenSensitive\(context, before\)[\s\S]+PhoneBridge\.openShortcut\(context, shortcut, before.displayId\)/);
  assert.match(android('AgentRuntime'), /ON_DEMAND_DISPLAY_TOOLS = BackgroundKeepAlivePolicy\.visionTools \+ setOf\([^)]*"app_shortcut_open"/);
  const bridge = android('PhoneBridge');
  assert.match(bridge, /AppShortcutPolicy\.isShellSafe\(packageName, validatedUri\)[\s\S]+Intent\(Intent\.ACTION_VIEW, Uri\.parse\(validatedUri\)\)\s*\.setPackage\(packageName\)[\s\S]+\.resolveActivity\(intent, PackageManager\.MATCH_DEFAULT_ONLY\)[\s\S]+activity\?\.packageName != packageName/);
  const display = android('background/BackgroundDisplayController');
  assert.match(display, /fun openShortcut[\s\S]+isShellSafe\(packageName, validatedUri\)[\s\S]+displayId == expectedDisplayId[\s\S]+remote\.openShortcut\(expectedDisplayId, packageName, validatedUri\)/);
  const service = android('background/BackgroundDisplayUserService');
  assert.match(service, /override fun openShortcut[\s\S]+isShellSafe\(packageName, validatedUri\)[\s\S]+ProcessBuilder\(\s*"\/system\/bin\/am", "start", "--display", displayId\.toString\(\),[\s\S]+"android\.intent\.action\.VIEW"[\s\S]+"-d", validatedUri, "-p", packageName,/);
});

test('verified first screens load version-aware hints and only completed runs distill tool receipts', () => {
  const tools = android('PhoneTools');
  assert.match(tools, /openedAppResult\(context, handoff, appPlaybooks, packageName, shortcutFrom = before, shortcutHint = shortcutHint\)/);
  assert.match(tools, /fun openedAppResult[\s\S]+waitForPackage\(packageName, previousFingerprint = previousFingerprint[\s\S]+openScreenSensitive\(context, screen\)[\s\S]+screen\.packageName != packageName[\s\S]+fingerprintOf\(screen\) == previousFingerprint[\s\S]+appPlaybooks::getInstalled[\s\S]+book\?\.renderForPrompt\(\)/);
  const runtime = android('AgentRuntime');
  assert.match(runtime, /override fun onToolFinished[^\n]+\n\s*toolLoopRunning = false\s+playbookRunTracker\.record\(result\)/);
  assert.match(runtime, /if \(!unattended && runResult\.phase == RunPhase\.COMPLETED && !isRunStopped\(\) && !PhoneBridge\.isCancelled\(\)\) \{\s+val learned = playbookRunTracker\.finish/);
  assert.match(runtime, /appendEvent\(id, "playbook_lifecycle"/);
  assert.match(android('AgentModule'), /shortcuts = fields\.optionalPlaybookStrings\("shortcuts"\)/);
  for (const field of ['stale', 'appVersion', 'shortcuts']) {
    assert.ok(android('AgentModule').includes(`"${field}" to ${field}`), field);
  }
});

test('Agent React Native screens stay isolated from DSH app state', () => {
  function walk(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? walk(path) : /^Agent.*\.tsx$/.test(entry.name) ? [path] : [];
    });
  }
  const files = walk(fileURLToPath(new URL('../src/', import.meta.url)));
  assert.ok(files.some((path) => path.endsWith('AgentPlaybooksScreen.tsx')));
  for (const path of files) assert.doesNotMatch(readFileSync(path, 'utf8'), /\b(?:useApp|AppContext)\b/, path);
});
