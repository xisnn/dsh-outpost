import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(here, '..');
const readMobile = (rel) => fs.readFileSync(path.join(mobileRoot, rel), 'utf8');

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

test('1. offline WebGL2 asset bundle is complete, ~0.91 MB, and contains zero external URLs', () => {
  const root = path.join(mobileRoot, 'android/app/src/main/assets/rurea-webgl2');
  assert.ok(fs.existsSync(path.join(root, 'index.html')), 'missing index.html');
  assert.ok(fs.existsSync(path.join(root, 'mobile-bundle-manifest.json')), 'missing mobile-bundle-manifest.json');
  assert.ok(fs.existsSync(path.join(root, 'models/rurea-v2/rig.json')), 'missing rig.json');

  const bgs = walkFiles(path.join(root, 'models/rurea-v2/backgrounds')).filter((f) => f.endsWith('.webp'));
  const layers = walkFiles(path.join(root, 'models/rurea-v2/layers')).filter((f) => f.endsWith('.webp'));
  const insets = walkFiles(path.join(root, 'models/rurea-v2/insets')).filter((f) => f.endsWith('.webp'));
  assert.equal(bgs.length, 2, 'expected 2 scenic WebP backgrounds');
  assert.equal(layers.length + insets.length, 74, 'expected 74 WebP portrait layers + insets');

  const allFiles = walkFiles(root);
  const totalBytes = allFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);
  assert.ok(totalBytes > 700_000 && totalBytes < 1_100_000, `unexpected bundle size: ${totalBytes}`);

  const codeFiles = [
    path.join(root, 'index.html'),
    ...walkFiles(path.join(root, 'assets')).filter((f) => /\.(js|css)$/.test(f)),
  ];
  assert.ok(codeFiles.length >= 3, 'expected index.html + JS + CSS assets');
  for (const file of codeFiles) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /https?:\/\/|fonts\.googleapis|unpkg\.com|jsdelivr/i, `${path.basename(file)} must be 100% offline`);
  }
});

test('2. Android RureaCallLive2DView uses WebViewAssetLoader, blocks external origins, and handles render crashes', () => {
  const kt = readMobile('android/app/src/main/java/com/dshpocket/agent/RureaCallLive2DView.kt');
  assert.match(kt, /class RureaCallLive2DViewManager\s*:\s*SimpleViewManager<RureaCallLive2DView>/);
  assert.match(kt, /WebViewAssetLoader\.Builder\(\)/);
  assert.match(kt, /appassets\.androidplatform\.net/);
  assert.match(kt, /AssetsPathHandler/);
  assert.match(kt, /isAllowedAssetUri/);
  assert.match(kt, /forbiddenOffline/);
  assert.match(kt, /LAYER_TYPE_HARDWARE/);
  assert.match(kt, /addJavascriptInterface\([\s\S]*?"ReactNativeWebView"\)/);
  assert.match(kt, /onRenderProcessGone/);
  assert.match(kt, /RENDER_PROCESS_GONE/);
  assert.match(kt, /"pushAudioLevel"/);
  assert.match(kt, /"bridgeCommand"/);

  const agentModule = readMobile('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  assert.match(agentModule, /RureaCallLive2DViewManager\(\)/);
});

test('3. callBackgroundStore persists 3-way Rurea scenes, resolves day/night auto window, and keeps Hotaru/custom compatible', async () => {
  const storage = new Map();
  const store = loadSource('rurea/callBackgroundStore.ts', {
    '@react-native-async-storage/async-storage': {
      default: {
        getItem: async (k) => storage.get(k) ?? null,
        setItem: async (k, v) => { storage.set(k, v); },
        removeItem: async (k) => { storage.delete(k); },
      },
    },
    '../core/picker': { pickSingleImage: async () => null, pickAttachments: async () => [] },
    'react-native-blob-util': { default: { fs: { dirs: { DocumentDir: '/app/files' } } } },
  });

  assert.deepEqual(
    Array.from(store.RUREA_SCENE_OPTIONS, (x) => [x.mode, x.label]),
    [
      ['courtyard', '庭院廊下'],
      ['daylight', '柔光窗边'],
      ['auto', '随昼夜自动'],
    ],
  );
  assert.equal(store.getRureaSceneMode(undefined), 'courtyard');
  assert.equal(store.getRureaSceneMode({ kind: 'builtin', brand: 'rurea' }), 'courtyard');
  assert.equal(store.getRureaSceneMode({ kind: 'builtin', brand: 'rurea', scene: 'daylight' }), 'daylight');
  assert.equal(store.getRureaSceneMode({ kind: 'builtin', brand: 'hotaru', scene: 'daylight' }), 'courtyard');

  // Auto window: 06:30 - 17:30 daylight, night courtyard
  assert.equal(store.resolveRureaScene('courtyard', 12), 'courtyard');
  assert.equal(store.resolveRureaScene('daylight', 23), 'daylight');
  assert.equal(store.resolveRureaScene('auto', 6.49), 'courtyard');
  assert.equal(store.resolveRureaScene('auto', 6.5), 'daylight');
  assert.equal(store.resolveRureaScene('auto', 13.0), 'daylight');
  assert.equal(store.resolveRureaScene('auto', 17.49), 'daylight');
  assert.equal(store.resolveRureaScene('auto', 17.5), 'courtyard');
  assert.equal(store.resolveRureaScene('auto', 2.0), 'courtyard');

  await store.saveCallBackground({ kind: 'builtin', brand: 'rurea', scene: 'daylight' });
  assert.deepEqual({ ...(await store.loadCallBackground('rurea')) }, { kind: 'builtin', brand: 'rurea', scene: 'daylight' });

  await store.saveCallBackground({ kind: 'builtin', brand: 'rurea', scene: 'auto' });
  assert.deepEqual({ ...(await store.loadCallBackground('rurea')) }, { kind: 'builtin', brand: 'rurea', scene: 'auto' });

  const classic = { kind: 'builtin', brand: 'rurea', renderMode: 'static' };
  await store.saveCallBackground(classic);
  assert.deepEqual({ ...(await store.loadCallBackground('rurea')) }, classic);
  storage.set(store.VOICE_CALL_BACKGROUND_KEY, JSON.stringify({ ...classic, renderMode: 'bogus' }));
  assert.equal((await store.loadCallBackground('hotaru')).brand, 'hotaru');

  // Corrupt scene value falls back cleanly
  storage.set(store.VOICE_CALL_BACKGROUND_KEY, JSON.stringify({ kind: 'builtin', brand: 'rurea', scene: 'invalid' }));
  assert.deepEqual({ ...(await store.loadCallBackground('rurea')) }, { kind: 'builtin', brand: 'rurea' });

  // Hotaru stays clean
  await store.saveCallBackground({ kind: 'builtin', brand: 'hotaru' });
  assert.deepEqual({ ...(await store.loadCallBackground('rurea')) }, { kind: 'builtin', brand: 'hotaru' });
});

test('4. callLive2DBridge maps call states, serializes clamped commands, parses events, and guards brand/chrome rules', () => {
  const bridge = loadSource('rurea/callLive2DBridge.ts');

  assert.equal(bridge.mapVoiceCallStateToLive2D('Idle'), 'idle');
  assert.equal(bridge.mapVoiceCallStateToLive2D('Connecting'), 'idle');
  assert.equal(bridge.mapVoiceCallStateToLive2D('Listening', 'Idle'), 'listening');
  assert.equal(bridge.mapVoiceCallStateToLive2D('Thinking', 'Listening'), 'thinking');
  assert.equal(bridge.mapVoiceCallStateToLive2D('Speaking', 'Thinking'), 'speaking');
  assert.equal(bridge.mapVoiceCallStateToLive2D('Listening', 'Speaking'), 'interrupted');

  assert.equal(
    bridge.buildLive2DAssetUrl('courtyard'),
    'https://appassets.androidplatform.net/assets/rurea-webgl2/index.html?embed=1&bg=courtyard',
  );
  assert.equal(
    bridge.buildLive2DAssetUrl('auto'),
    'https://appassets.androidplatform.net/assets/rurea-webgl2/index.html?embed=1&bg=auto',
  );

  assert.deepEqual(JSON.parse(bridge.serializeLive2DCommand({ type: 'pushAudioLevel', level: 1.8, form: -2 })), {
    type: 'pushAudioLevel',
    level: 1,
    form: -1,
  });
  assert.deepEqual(JSON.parse(bridge.serializeLive2DCommand({ type: 'setPaused', paused: true })), {
    type: 'setPaused',
    paused: true,
  });
  assert.deepEqual(JSON.parse(bridge.serializeLive2DCommand({ type: 'interrupt' })), { type: 'interrupt' });

  const ready = bridge.parseLive2DBridgeEvent(
    JSON.stringify({
      type: 'ready',
      loadMs: 184,
      activeBackground: 'courtyard',
      backgroundMode: 'courtyard',
      bundleBytes: 953957,
      layerCount: 74,
      renderer: 'ANGLE (Google, Vulkan 1.3)',
    }),
  );
  assert.equal(ready.type, 'ready');
  assert.equal(ready.loadMs, 184);
  assert.equal(ready.layerCount, 74);
  assert.equal(bridge.parseLive2DBridgeEvent('{bad'), null);

  assert.equal(
    bridge.shouldUseLive2DPortrait({ platform: 'android', hasNativeView: true, brand: 'rurea', background: { kind: 'builtin', brand: 'rurea', scene: 'daylight' }, failed: false }),
    true,
  );
  assert.equal(
    bridge.shouldUseLive2DPortrait({ platform: 'android', hasNativeView: true, brand: 'hotaru', background: { kind: 'builtin', brand: 'hotaru' }, failed: false }),
    false,
  );
  assert.equal(
    bridge.shouldUseLive2DPortrait({ platform: 'android', hasNativeView: true, brand: 'rurea', background: { kind: 'custom', uri: 'file:///a.png', name: 'a.png' }, failed: false }),
    false,
  );
  assert.equal(
    bridge.shouldUseLive2DPortrait({ platform: 'android', hasNativeView: true, brand: 'rurea', background: { kind: 'builtin', brand: 'rurea' }, failed: true }),
    false,
  );

  // Dark chrome adapts to active WebGL2 scene
  assert.equal(
    bridge.resolveVoiceCallDarkChrome({ isDark: false, brand: 'rurea', background: { kind: 'builtin', brand: 'rurea' }, live2dReady: true, activeScene: 'courtyard' }),
    true,
  );
  assert.equal(
    bridge.resolveVoiceCallDarkChrome({ isDark: true, brand: 'rurea', background: { kind: 'builtin', brand: 'rurea', scene: 'daylight' }, live2dReady: true, activeScene: 'daylight' }),
    false,
  );
  assert.equal(
    bridge.resolveVoiceCallDarkChrome({ isDark: false, brand: 'hotaru', background: { kind: 'builtin', brand: 'hotaru' }, live2dReady: true, activeScene: 'courtyard' }),
    false,
  );
  // Fallback to light static portrait MUST revert to dark ink (darkChrome=false in light mode)
  assert.equal(
    bridge.resolveVoiceCallDarkChrome({ isDark: false, brand: 'rurea', background: { kind: 'builtin', brand: 'rurea' }, live2dReady: false, activeScene: 'courtyard' }),
    false,
  );
  assert.equal(
    bridge.resolveVoiceCallDarkChrome({ isDark: false, brand: 'rurea', background: { kind: 'builtin', brand: 'rurea' }, live2dReady: true, live2dFailed: true, activeScene: 'courtyard' }),
    false,
  );
  assert.equal(
    bridge.resolveVoiceCallDarkChrome({ isDark: false, brand: 'rurea', background: { kind: 'builtin', brand: 'rurea' }, live2dReady: true, activeScene: null }),
    false,
  );
});

test('5. CallPortrait mounts WebGL2 on Android for Rurea, fades in on ready, pauses cleanly, and falls back silently on error', () => {
  const dispatched = [];
  const readyEvents = [];
  const errorEvents = [];
  const sceneChanges = [];
  let audioListener = null;
  let audioUnsubscribed = false;

  const interp = () => ({ interpolate: (r) => r });
  const animated = {
    add: interp,
    multiply: interp,
    modulo: interp,
    Value: class {
      constructor(v) { this.value = v; }
      setValue(v) { this.value = v; }
      interpolate(r) { return r; }
    },
    Image: 'Animated.Image',
    View: 'Animated.View',
    timing: (val, cfg) => ({
      start() { val.setValue(cfg.toValue); },
      stop() {},
    }),
    loop: () => ({ start() {}, stop() {} }),
    sequence: () => ({ start() {}, stop() {} }),
  };

  let broadcast;
  const rnAndroid = {
    DeviceEventEmitter: { addListener(name, fn) {
      assert.equal(name, 'RureaCallLive2DEvent');
      broadcast = fn;
      return { remove() { broadcast = undefined; } };
    } },
    Platform: { OS: 'android' },
    requireNativeComponent: (name) => name,
    findNodeHandle: () => 42,
    UIManager: {
      dispatchViewManagerCommand: (handle, cmd, args) => dispatched.push([handle, cmd, args]),
    },
    Animated: animated,
    Easing: { linear: (x) => x, inOut: (fn) => fn, out: (fn) => fn, sin: (x) => x, cubic: (x) => x },
    Image: 'Image',
    View: 'View',
    StyleSheet: { create: (x) => x, absoluteFill: { position: 'absolute' }, hairlineWidth: 1 },
  };

  const portrait = componentHarness(
    'rurea/CallPortrait.tsx',
    'CallPortrait',
    {
      width: 390,
      height: 844,
      animate: true,
      dark: false,
      brand: 'rurea',
      background: { kind: 'builtin', brand: 'rurea', scene: 'daylight' },
      callState: 'Speaking',
      live2dMode: 'speaking',
      paused: false,
      reducedMotion: false,
      interruptSeq: 2,
      audioLevelSource: (fn) => {
        audioListener = fn;
        return () => { audioUnsubscribed = true; };
      },
      onActiveSceneChange: (s) => sceneChanges.push(s),
      onWebGLReady: (e) => readyEvents.push(e),
      onWebGLError: (e) => errorEvents.push(e),
    },
    { 'react-native': rnAndroid },
  );

  // Static fallback Image stays mounted underneath while WebGL2 loads
  assert.ok(portrait.find((n) => n.type === 'Image'), 'static fallback Image must stay mounted for zero black flash');
  const glNode = portrait.find((n) => n.type === 'RureaCallLive2DView');
  assert.ok(glNode, 'RureaCallLive2DView must mount on Android for built-in Rurea');
  assert.equal(glNode.props.backgroundMode, 'daylight');
  assert.equal(glNode.props.callState, 'speaking');
  assert.equal(glNode.props.paused, false);
  assert.equal(glNode.props.reducedMotion, false);
  assert.equal(glNode.props.interruptSeq, 2);

  // Bridgeless may deliver only the device event. Late duplicates must not undo a scene change.
  const initial = portrait.effects.map(fn => fn()).filter(Boolean);
  const ready = {viewTag: 42, seq: 1, data: JSON.stringify({type: 'ready', activeBackground: 'daylight', layerCount: 74})};
  broadcast({...ready, viewTag: 43});
  assert.equal(readyEvents.length, 0);
  broadcast(ready);
  assert.equal(sceneChanges.at(-1), 'daylight');
  const change = {viewTag: 42, seq: 2, data: JSON.stringify({type: 'stateChanged', activeBackground: 'courtyard'})};
  broadcast(change);
  glNode.props.onBridgeMessage({nativeEvent: ready});
  glNode.props.onBridgeMessage({nativeEvent: change});
  assert.equal(readyEvents.length, 1);
  assert.deepEqual(sceneChanges, ['daylight', 'courtyard']);
  initial.forEach(stop => stop());
  assert.equal(broadcast, undefined);

  portrait.render();
  const cleanups = portrait.effects.map((fn) => fn()).filter((c) => typeof c === 'function');
  assert.equal(typeof audioListener, 'function', 'audio level listener must attach once WebGL2 is ready and unpaused');
  audioListener(0.75);
  assert.deepEqual(JSON.parse(JSON.stringify(dispatched.at(-1))), [42, 'pushAudioLevel', [0.75]]);
  cleanups.forEach((fn) => fn());
  assert.equal(audioUnsubscribed, true, 'cleanup must unsubscribe audio level listener');

  portrait.render({background: {kind: 'builtin', brand: 'rurea', renderMode: 'static'}});
  assert.equal(portrait.find(n => n.type === 'RureaCallLive2DView'), undefined);
  portrait.render({background: {kind: 'builtin', brand: 'rurea'}});
  assert.ok(portrait.find(n => n.type === 'RureaCallLive2DView'));

  // Verify timeout fallback when WebGL2 fails to send ready within LIVE2D_READY_TIMEOUT_MS
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let capturedTimeoutCb = null;
  const timeoutErrors = [];
  globalThis.setTimeout = (cb) => { capturedTimeoutCb = cb; return { unref() {} }; };
  globalThis.clearTimeout = () => {};
  try {
    const timedPortrait = componentHarness(
      'rurea/CallPortrait.tsx',
      'CallPortrait',
      {
        width: 390,
        height: 844,
        animate: true,
        dark: false,
        brand: 'rurea',
        background: { kind: 'builtin', brand: 'rurea' },
        onWebGLError: (e) => timeoutErrors.push(e),
      },
      { 'react-native': rnAndroid },
    );
    timedPortrait.effects.forEach((fn) => fn());
    assert.equal(typeof capturedTimeoutCb, 'function', 'must schedule ready timeout');
    capturedTimeoutCb();
    timedPortrait.render();
    assert.equal(timeoutErrors.length, 1);
    assert.equal(timeoutErrors[0].code, 'READY_TIMEOUT');
    assert.equal(timedPortrait.find((n) => n.type === 'RureaCallLive2DView'), undefined, 'timeout must fall back to static portrait');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }

  // Recoverable WebGL error (e.g. context lost) immediately resets active scene to null so static fallback uses dark ink
  const glNodeBeforeError = portrait.find((n) => n.type === 'RureaCallLive2DView');
  glNodeBeforeError.props.onBridgeMessage({
    nativeEvent: {
      data: JSON.stringify({ type: 'error', code: 'WEBGL_CONTEXT_LOST', message: 'context lost', recoverable: true }),
    },
  });
  assert.equal(sceneChanges.at(-1), null, 'recoverable error must clear active scene while fallback portrait is visible');
  // Stray stateChanged while not ready must NOT re-enable dark chrome
  glNodeBeforeError.props.onBridgeMessage({
    nativeEvent: {
      data: JSON.stringify({ type: 'stateChanged', mode: 'listening', activeBackground: 'courtyard', backgroundMode: 'courtyard' }),
    },
  });
  assert.equal(sceneChanges.at(-1), null, 'stateChanged before re-ready must not restore dark scene');

  // Fatal WebGL2 error -> unmounts WebGL2 and silently restores static fallback portrait
  const glNodeAfterReady = portrait.find((n) => n.type === 'RureaCallLive2DView');
  glNodeAfterReady.props.onBridgeMessage({
    nativeEvent: {
      data: JSON.stringify({ type: 'error', code: 'BOOT_FAILED', message: 'no webgl2', recoverable: false }),
    },
  });
  portrait.render();
  assert.equal(errorEvents.length, 2);
  assert.equal(sceneChanges.at(-1), null);
  assert.equal(portrait.find((n) => n.type === 'RureaCallLive2DView'), undefined, 'failed WebGL2 must unmount cleanly');
  assert.ok(portrait.find((n) => n.type === 'Image'), 'static fallback portrait must remain visible');

  // Hotaru never mounts Rurea WebGL2
  const hotaruPortrait = componentHarness(
    'rurea/CallPortrait.tsx',
    'CallPortrait',
    { width: 390, height: 844, animate: true, dark: false, brand: 'hotaru', background: { kind: 'builtin', brand: 'hotaru' } },
    { 'react-native': rnAndroid },
  );
  assert.equal(hotaruPortrait.find((n) => n.type === 'RureaCallLive2DView'), undefined, 'Hotaru must never load Rurea WebGL2');
});

test('6. VoiceCallScreen wires 3-way scene selector, background pause, and interrupt without breaking call controls', () => {
  const saved = [];
  const commands = [];
  const stateValues = [];
  let idx = 0;
  const react = {
    memo: (fn) => fn,
    useState: (initial) => {
      const slot = idx++;
      if (!(slot in stateValues)) stateValues[slot] = initial;
      return [stateValues[slot], (next) => { stateValues[slot] = typeof next === 'function' ? next(stateValues[slot]) : next; }];
    },
    useRef: (value) => ({ current: value }),
    useEffect() {},
    createElement: (type, props, ...children) => ({ type, props, children }),
  };

  function collect(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) collect(item, out);
      return out;
    }
    out.push(node);
    if (node.children) collect(node.children, out);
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
    '../components/MotionModal': { MotionModal: 'Modal', SheetPanel: 'SheetPanel', SheetScrim: 'SheetScrim' },
    '../components/RureaDialog': { useDialog: () => () => {} },
    '../design/theme': { useTheme: () => ({ colors: {}, isDark: false, brand: 'rurea' }) },
    '../design/motion': { useMotionPreference: () => false, continuity: (x) => x, MOTION: { exit: 160 } },
    '../nav/NavHost': { useNav: () => ({ pop: () => {}, popToRoot: () => {}, push: () => {} }) },
    './CallPortrait': { CallPortrait: 'Portrait' },
    '../core/useBrand': { useBrandIdentity: () => ({ brand: 'rurea' }), useDisplayName: () => 'Rurea' },
    './voiceCallStore': {
      useCall: () => ({ id: 7, state: 'Speaking', elapsed: 3000, muted: false, speaker: true, captions: [] }),
      callCommand: (action) => commands.push(action),
      observeCallLevel: () => () => {},
      startCall: async () => {},
    },
    './callBackgroundStore': {
      ...loadSource('rurea/callBackgroundStore.ts', {
        '@react-native-async-storage/async-storage': { default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } },
        '../core/picker': { pickSingleImage: async () => null, pickAttachments: async () => [] },
        'react-native-blob-util': { default: { fs: { dirs: { DocumentDir: '/app/files' } } } },
      }),
      loadCallBackground: async () => ({ kind: 'builtin', brand: 'rurea' }),
      saveCallBackground: async (sel) => { saved.push(sel); },
      resetCallBackground: async (b) => ({ kind: 'builtin', brand: b }),
      importCallBackground: async () => null,
    },
  });

  // Unfocused -> paused=true (0-frame battery guard)
  idx = 0;
  const unfocused = VoiceCallScreen({ focused: false });
  assert.equal(unfocused.children[0].props.paused, true);

  // Focused -> paused=false, open BackgroundSheet and verify 3-way scene controls
  idx = 0;
  const focused = VoiceCallScreen({ focused: true });
  assert.equal(focused.children[0].props.paused, false);
  const all = collect(focused);
  const penBtn = all.find((n) => n.props?.accessibilityLabel === '切换通话背景');
  penBtn.props.onPress();

  idx = 0;
  const withSheet = VoiceCallScreen({ focused: true });
  const sheetNode = collect(withSheet).find((n) => typeof n.type === 'function' && n.type.name === 'BackgroundSheet');
  assert.ok(sheetNode, 'BackgroundSheet component must render');
  const renderedSheet = sheetNode.type(sheetNode.props);
  const sheetNodes = collect(renderedSheet);
  const classic = sheetNodes.find(n => n.props?.accessibilityLabel === 'Rurea · 经典静图');
  assert.ok(sheetNodes.find(n => n.props?.accessibilityLabel === 'Rurea · 2.5D 实时立绘').props.accessibilityState.selected);
  classic.props.onPress();
  assert.equal(saved.at(-1).renderMode, 'static');
  const staticSheet = sheetNode.type({...sheetNode.props, selection: saved.at(-1)});
  assert.equal(collect(staticSheet).some(n => n.props?.accessibilityRole === 'radio'), false);
  const sceneButtons = sheetNodes.filter((n) => n.props?.accessibilityRole === 'radio');
  assert.deepEqual(
    sceneButtons.map((n) => n.props.accessibilityLabel),
    ['庭院廊下', '柔光窗边', '随昼夜自动'],
  );

  // Selecting 柔光窗边 persists scene without interrupting call
  sceneButtons[1].props.onPress();
  assert.deepEqual(JSON.parse(JSON.stringify(saved.at(-1))), { kind: 'builtin', brand: 'rurea', scene: 'daylight' });
  assert.equal(commands.length, 0);

  // Tapping portrait interrupt increments interruptSeq and triggers interrupt command
  focused.children[2].props.onPress();
  idx = 0;
  const afterInterrupt = VoiceCallScreen({ focused: true });
  assert.equal(afterInterrupt.children[0].props.interruptSeq, 1);
  assert.deepEqual(commands, ['interrupt']);

  // Top bar ink switches to light (#FFF5FF) when courtyard WebGL2 is active, and reverts to dark (#43354F) on fallback/error
  afterInterrupt.children[0].props.onActiveSceneChange('courtyard');
  idx = 0;
  const courtyardActive = VoiceCallScreen({ focused: true });
  const titleOnCourtyard = collect(courtyardActive).find((n) => n.type === 'Text' && n.children?.includes('Rurea'));
  assert.equal(titleOnCourtyard.props.style[1].color, '#FFF5FF');

  courtyardActive.children[0].props.onWebGLError({ type: 'error', code: 'READY_TIMEOUT', message: 'timeout', recoverable: false });
  idx = 0;
  const afterFallback = VoiceCallScreen({ focused: true });
  const titleOnFallback = collect(afterFallback).find((n) => n.type === 'Text' && n.children?.includes('Rurea'));
  assert.equal(titleOnFallback.props.style[1].color, '#43354F', 'light static fallback must restore dark top-bar ink');
});

test('7. VoiceCallScreen clears backgroundPending even if loadCallBackground rejects', async () => {
  const voiceCallSrc = readMobile('src/rurea/VoiceCallScreen.tsx');
  assert.match(voiceCallSrc, /loadCallBackground\(identity\.brand\)[\s\S]*\.catch\(/);
  const effects = [];
  const stateValues = [];
  let idx = 0;
  const react = {
    memo: (fn) => fn,
    useState: (initial) => {
      const slot = idx++;
      if (!(slot in stateValues)) stateValues[slot] = initial;
      return [stateValues[slot], (next) => { stateValues[slot] = typeof next === 'function' ? next(stateValues[slot]) : next; }];
    },
    useRef: (value) => ({ current: value }),
    useEffect: (fn) => { effects.push(fn); },
    createElement: (type, props, ...children) => ({ type, props, children }),
  };
  const { VoiceCallScreen } = loadSource('rurea/VoiceCallScreen.tsx', {
    react: { ...react, default: react },
    'react-native': {
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      Animated: { Value: class {} },
      Easing: { linear: (x) => x, inOut: (fn) => fn, sin: (x) => x },
      StyleSheet: { create: (x) => x, hairlineWidth: 1, absoluteFill: {} },
      View: 'View', Text: 'Text', Image: 'Image',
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
      useCall: () => ({ id: 7, state: 'Listening', elapsed: 0, muted: false, speaker: true, captions: [] }),
      callCommand: () => {},
      observeCallLevel: () => () => {},
      startCall: async () => {},
    },
    './callBackgroundStore': {
      ...loadSource('rurea/callBackgroundStore.ts', {
        '@react-native-async-storage/async-storage': { default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } },
        '../core/picker': { pickSingleImage: async () => null, pickAttachments: async () => [] },
        'react-native-blob-util': { default: { fs: { dirs: { DocumentDir: '/app/files' } } } },
      }),
      loadCallBackground: async () => { throw new Error('storage read failed'); },
      saveCallBackground: async () => {},
      resetCallBackground: async (b) => ({ kind: 'builtin', brand: b }),
      importCallBackground: async () => null,
    },
  });

  idx = 0;
  const first = VoiceCallScreen({ focused: true });
  assert.equal(first.children[0].props.backgroundPending, true);
  effects.forEach((fn) => fn());
  await new Promise((r) => setImmediate(r));
  idx = 0;
  const recovered = VoiceCallScreen({ focused: true });
  assert.equal(recovered.children[0].props.backgroundPending, false, 'failed loadCallBackground must not lock WebGL2 out forever');
});
