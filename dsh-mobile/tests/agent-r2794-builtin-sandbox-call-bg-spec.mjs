import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const mobileRoot = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(mobileRoot, '..');
const readMobile = (rel) => fs.readFileSync(path.join(mobileRoot, rel), 'utf8');
const readRepo = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

test('R27.9.4 Delivery 1: built-in dual-ABI Alpine+Python3 packs verify SHA-256, ABI-only Gradle staging, and auto-ready offline isolation', () => {
  for (const abi of ['arm64-v8a', 'x86_64']) {
    const dir = path.join(mobileRoot, 'android/app/src/main/sandbox-packs', abi);
    const manifestPath = path.join(dir, 'manifest.json');
    const zipPath = path.join(dir, 'pack.zip');
    assert.ok(fs.existsSync(manifestPath), `missing ${abi} manifest.json`);
    assert.ok(fs.existsSync(zipPath), `missing ${abi} pack.zip`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const stat = fs.statSync(zipPath);
    const digest = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
    assert.equal(manifest.id, 'alpine-python3');
    assert.equal(manifest.abi, abi);
    assert.equal(manifest.sizeBytes, stat.size, `${abi} manifest sizeBytes mismatch`);
    assert.equal(manifest.sha256, digest, `${abi} manifest sha256 mismatch`);
    assert.ok(stat.size > 10 * 1024 * 1024 && stat.size < 25 * 1024 * 1024, `${abi} pack size unexpected: ${stat.size}`);
  }

  const gradle = readMobile('android/app/build.gradle');
  assert.match(gradle, /stageBuiltinSandboxAssets\s*=\s*tasks\.register\('stageBuiltinSandboxAssets',\s*Sync\)/);
  assert.match(gradle, /reactNativeArchitectures/);
  assert.match(gradle, /from\(file\("src\/main\/sandbox-packs\/\$\{abi\}"\)\)/);
  assert.match(gradle, /into\("sandbox-packs\/\$\{abi\}"\)/);

  const host = readMobile('android/app/src/main/java/com/dshpocket/agent/AndroidLinuxSandbox.kt');
  assert.match(host, /private fun ensureBuiltInPack\(\)/);
  assert.match(host, /manager\.installFromZip\(archive, expected\)/);
  assert.match(host, /runSelfTest\(recordLog = false\)/);
  assert.match(host, /fun resetBuiltIn\(\): JSONObject/);
  assert.match(host, /KEY_BUILTIN_OPTED_OUT/);
  assert.match(host, /"--net", "off"/);
  assert.match(host, /sealGuestReadOnly/);

  const builder = readRepo('tools/sandbox/build-builtin-packs.py');
  assert.match(builder, /item\.mode & 0o111/);
  const lock = JSON.parse(readRepo('tools/sandbox/builtin-packs.lock.json'));
  assert.ok(lock['arm64-v8a'] && lock['x86_64'], 'lockfile must cover both ABIs');
});

test('R27.9.4 Delivery 2: AgentSandboxScreen slims main surface, collapses advanced controls by default, and wires resetBuiltIn', async () => {
  const calls = [];
  const dialogs = [];
  let status = {
    installed: true,
    executionAvailable: true,
    builtIn: true,
    abi: 'arm64-v8a',
    version: '3.21.10-python3.12',
    sizeBytes: 31457280,
    usedBytes: 31457280,
    networkAllowed: false,
    timeoutProfile: 'standard',
  };

  const native = {
    Platform: { OS: 'android' },
    DeviceEventEmitter: { addListener: () => ({ remove: () => {} }) },
    NativeModules: {
      RureaSandbox: {
        sandboxStatus: async () => JSON.stringify(status),
        sandboxLogs: async () => '[]',
        sandboxResetBuiltIn: async () => {
          calls.push(['resetBuiltIn']);
          return JSON.stringify(status);
        },
        sandboxUninstallPack: async () => {
          calls.push(['uninstall']);
          status = { ...status, installed: false, usedBytes: 0, sizeBytes: 0 };
          return JSON.stringify(status);
        },
        sandboxSetTimeoutProfile: async (profile) => {
          calls.push(['timeout', profile]);
          status = { ...status, timeoutProfile: profile };
          return JSON.stringify(status);
        },
        sandboxSelfTest: async () => JSON.stringify({ ok: true, code: 'SANDBOX_SELF_TEST_OK', abi: status.abi, durationMs: 12 }),
      },
    },
    View: 'View',
    Text: 'Text',
    Pressable: 'Button',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    Switch: 'Switch',
    StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
  };

  const screen = componentHarness('screens/AgentSandboxScreen.tsx', 'AgentSandboxScreen', { active: true }, {
    'react-native': native,
    '../components/MotionPressable': { MotionPressable: 'Button' },
    '../nav/NavHost': { useNav: () => ({ pop: () => {} }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    '../components/RureaDialog': { useDialog: () => (...args) => dialogs.push(args) },
  });

  const stop = screen.effects[0]();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  screen.render();
  if (typeof stop === 'function') stop();

  // Only one timeout group (3 radio buttons, not duplicated in advanced)
  const radios = screen.nodes().filter((n) => n.props?.accessibilityRole === 'radio');
  assert.equal(radios.length, 3, 'timeout profile radios must appear exactly once');

  // Advanced section starts collapsed and hidden from accessibility
  const advToggle = screen.button('高级 ▸');
  assert.equal(advToggle.props.accessibilityState.expanded, false);
  const hiddenContainer = screen.nodes().find((n) => n.props?.accessibilityElementsHidden === true);
  assert.ok(hiddenContainer, 'collapsed advanced container must hide from accessibility');
  assert.equal(hiddenContainer.props.style.display, 'none');

  // Tapping toggle expands Advanced
  advToggle.props.onPress();
  screen.render();
  assert.ok(screen.button('高级 ▾'), 'toggling advanced must switch label to 高级 ▾');

  // Reset button asks confirmation and calls sandboxResetBuiltIn
  screen.button('重置环境').props.onPress();
  assert.equal(dialogs.length, 1);
  dialogs[0][2][1].onPress();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls.at(-1), ['resetBuiltIn']);

  // Settings screen displays clean sandbox status and updated description under Advanced subpage
  const settingsSrc = `${readMobile('src/screens/AgentSettingsScreen.tsx')}\n${readMobile('src/screens/AgentSettingsSubpages.tsx')}`;
  assert.match(settingsSrc, /sandboxSummary=\{sandboxSummary\}/);
  assert.match(settingsSrc, /内置离线 Alpine \+ Python 3 沙箱/);
});

test('R27.9.4 Delivery 3: VoiceCallScreen pure pen-icon switcher has zero text, >=44dp hit target, never interrupts call, and routes animated custom backgrounds', async () => {
  const commands = [];
  let savedSelection = null;

  const react = {
    memo: (fn) => fn,
    useState: (value) => [value, () => {}],
    useRef: (value) => ({ current: value }),
    useEffect() {},
    createElement: (type, props, ...children) => ({ type, props, children }),
  };

  function collectNodes(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out);
      return out;
    }
    out.push(node);
    if (node.children) collectNodes(node.children, out);
    return out;
  }

  const { VoiceCallScreen } = loadSource('rurea/VoiceCallScreen.tsx', {
    react: { ...react, default: react },
    'react-native': {
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      Animated: { Value: class {} },
      Easing: { linear: (x) => x, inOut: (fn) => fn, sin: (x) => x },
      StyleSheet: { create: (x) => x, hairlineWidth: 1, absoluteFill: {} },
      View: 'View',
      Text: 'Text',
      Image: 'Image',
      Linking: { openSettings: async () => {} },
      useWindowDimensions: () => ({ width: 390, height: 844 }),
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) },
    '../components/MotionPressable': { MotionPressable: 'Button' },
    '../components/RureaDialog': { useDialog: () => () => {} },
    '../design/theme': { useTheme: () => ({ colors: {}, isDark: false, brand: 'rurea' }) },
    '../design/motion': { useMotionPreference: () => false, continuity: (x) => x, MOTION: { exit: 160 } },
    '../nav/NavHost': { useNav: () => ({ pop: () => {}, popToRoot: () => {}, push: () => {} }) },
    './CallPortrait': { CallPortrait: 'Portrait' },
    '../core/useBrand': { useBrandIdentity: () => ({ brand: 'rurea' }), useDisplayName: () => 'Rurea' },
    './voiceCallStore': {
      useCall: () => ({ id: 9, state: 'Listening', elapsed: 4000, muted: false, speaker: false, captions: [] }),
      callCommand: (action) => commands.push(action),
      observeCallLevel: () => () => {},
      startCall: async () => {},
    },
    './callBackgroundStore': {
      loadCallBackground: async () => ({ kind: 'builtin', brand: 'rurea' }),
      saveCallBackground: async (sel) => { savedSelection = sel; },
      resetCallBackground: async (b) => ({ kind: 'builtin', brand: b }),
      importCallBackground: async () => null,
    },
  });

  const tree = VoiceCallScreen({ focused: true });
  const all = collectNodes(tree);
  const penBtn = all.find((n) => n.props?.accessibilityLabel === '切换通话背景');
  assert.ok(penBtn, 'top-bar pen background button must exist');
  assert.ok(penBtn.props.style.minWidth >= 44 && penBtn.props.style.minHeight >= 44, 'pen button must have >=44x44dp hit target');

  // Pen button must contain ONLY pure vector views, ZERO Text / Chinese characters
  const penSubtree = collectNodes(penBtn);
  const textInPen = penSubtree.filter((n) => n.type === 'Text' || typeof n === 'string');
  assert.equal(textInPen.length, 0, 'pen button must contain zero text nodes');

  // Opening background sheet never calls callCommand
  penBtn.props.onPress();
  assert.equal(commands.length, 0, 'opening background picker must not interrupt or end call');

  // Verify CallPortrait uses native RureaCallBackgroundView on Android with playing=animate (Reduce Motion respected)
  const interp = () => ({ interpolate: (r) => r });
  const animated = {
    add: interp,
    multiply: interp,
    modulo: interp,
    Value: class { setValue() {} interpolate(r) { return r; } },
    Image: 'Animated.Image',
    View: 'Animated.View',
    timing: () => ({ start() {}, stop() {} }),
    loop: () => ({ start() {}, stop() {} }),
    sequence: () => ({ start() {}, stop() {} }),
  };
  const rnAndroid = {
    Platform: { OS: 'android' },
    requireNativeComponent: (name) => name,
    Animated: animated,
    Easing: { linear: (x) => x, inOut: (fn) => fn, sin: (x) => x },
    Image: 'Image',
    View: 'View',
    StyleSheet: { create: (x) => x, absoluteFill: { position: 'absolute' }, hairlineWidth: 1 },
  };
  const customBg = { kind: 'custom', uri: 'file:///data/user/0/pkg/files/voice-call-backgrounds/bg.gif', name: 'bg.gif' };
  const activePortrait = componentHarness(
    'rurea/CallPortrait.tsx',
    'CallPortrait',
    { width: 390, height: 844, animate: true, dark: false, brand: 'rurea', background: customBg },
    { 'react-native': rnAndroid },
  );
  const nativeActive = activePortrait.find((n) => n.type === 'RureaCallBackgroundView');
  assert.ok(nativeActive, 'custom background on Android must use RureaCallBackgroundView');
  assert.equal(nativeActive.props.uri, customBg.uri);
  assert.equal(nativeActive.props.playing, true);
  assert.equal(activePortrait.nodes().filter((n) => n.type === 'Animated.View').length, 0, 'custom background hides built-in petals');

  const reducedPortrait = componentHarness(
    'rurea/CallPortrait.tsx',
    'CallPortrait',
    { width: 390, height: 844, animate: false, dark: false, brand: 'rurea', background: customBg },
    { 'react-native': rnAndroid },
  );
  const nativeReduced = reducedPortrait.find((n) => n.type === 'RureaCallBackgroundView');
  assert.equal(nativeReduced.props.playing, false, 'Reduce Motion must freeze custom animated background on frame 0');

  // Verify native CallBackgroundImageView uses API 28+ ImageDecoder + AnimatedImageDrawable and is registered
  const nativeView = readMobile('android/app/src/main/java/com/dshpocket/agent/CallBackgroundImageView.kt');
  assert.match(nativeView, /ImageDecoder\.decodeDrawable/);
  assert.match(nativeView, /AnimatedImageDrawable/);
  assert.match(nativeView, /ImageDecoder\.decodeBitmap/);
  assert.match(nativeView, /resolveAppPrivateFile/);
  const agentModule = readMobile('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  assert.match(agentModule, /RureaCallBackgroundViewManager\(\)/);

  // Verify callBackgroundStore supports JPG/PNG/WebP/GIF, copies to app-private dir, persists, and resets
  const storage = new Map();
  const copied = [];
  const unlinked = [];
  let nextPicked = { uri: 'file:///cache/loop.gif', name: 'loop.gif', mime: 'image/gif' };
  const store = loadSource('rurea/callBackgroundStore.ts', {
    '@react-native-async-storage/async-storage': {
      default: {
        getItem: async (k) => storage.get(k) ?? null,
        setItem: async (k, v) => { storage.set(k, v); },
        removeItem: async (k) => { storage.delete(k); },
      },
    },
    '../core/picker': {
      pickSingleImage: async () => nextPicked,
      pickAttachments: async () => (nextPicked ? [nextPicked] : []),
    },
    'react-native-blob-util': {
      default: {
        fs: {
          dirs: { DocumentDir: '/app/files' },
          mkdir: async () => {},
          cp: async (src, dst) => { copied.push([src, dst]); },
          stat: async () => ({ size: 2048 }),
          unlink: async (p) => { unlinked.push(p); },
          exists: async () => true,
          ls: async () => ['old.png'],
        },
      },
    },
  });

  assert.equal(store.extensionForCallBackground('a.jpg', undefined), 'jpg');
  assert.equal(store.extensionForCallBackground('b.png', undefined), 'png');
  assert.equal(store.extensionForCallBackground('c.webp', 'image/webp'), 'webp');
  assert.equal(store.extensionForCallBackground('d.gif', 'image/gif'), 'gif');
  assert.equal(store.extensionForCallBackground('bad.pdf', 'application/pdf'), null);

  const imported = await store.importCallBackground();
  assert.equal(imported.kind, 'custom');
  assert.match(imported.uri, /^file:\/\/\/app\/files\/voice-call-backgrounds\/background-.*\.gif$/);
  assert.equal(copied.length, 1);
  assert.deepEqual(unlinked, ['/app/files/voice-call-backgrounds/old.png']);

  const reloaded = await store.loadCallBackground('rurea');
  assert.deepEqual({ ...reloaded }, { ...imported });

  const reset = await store.resetCallBackground('rurea');
  assert.deepEqual({ ...reset }, { kind: 'builtin', brand: 'rurea' });
  assert.deepEqual({ ...(await store.loadCallBackground('hotaru')) }, { kind: 'builtin', brand: 'hotaru' });
  assert.equal(savedSelection, null);
});
