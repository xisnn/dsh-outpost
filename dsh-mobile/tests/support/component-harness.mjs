// Run actual component handlers with controlled native boundaries; not a layout renderer.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import ts from 'typescript';
import assert from 'node:assert/strict';
const sourceRoot = new URL('../../src/', import.meta.url);
export function loadSource(file, modules = {}) {
  const exports = {};
  const assetIds = new Map();
  const code = ts.transpileModule(fs.readFileSync(new URL(file, sourceRoot), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021, jsx: ts.JsxEmit.React },
  }).outputText;
  vm.runInNewContext(code, { exports, console, __DEV__: modules.__DEV__ ?? false,
    setTimeout(fn, ms) { const timer = setTimeout(fn, ms); timer.unref(); return timer; }, clearTimeout,
    requestAnimationFrame: globalThis.requestAnimationFrame?.bind(globalThis), cancelAnimationFrame: globalThis.cancelAnimationFrame?.bind(globalThis),
    URL: globalThis.URL, URLSearchParams: globalThis.URLSearchParams,
    require(name) {
    if (name in modules) return modules[name];
    if (name.endsWith('/ThemedTextInput')) return { ThemedTextInput: modules['react-native'].TextInput };
    if (name.endsWith('/RureaDialog')) return { useDialog: () => modules['react-native'].Alert?.alert ?? assert.fail };
    // Brand identity persists through AsyncStorage; tests get an in-memory store by default.
    if (name === '@react-native-async-storage/async-storage') {
      const store = (globalThis.__dshTestAsyncStorage__ ??= new Map());
      return { __esModule: true, default: {
        multiGet: async keys => keys.map(key => [key, store.has(key) ? store.get(key) : null]),
        multiSet: async pairs => { pairs.forEach(([key, value]) => store.set(key, value)); },
        multiRemove: async keys => { keys.forEach(key => store.delete(key)); },
        getItem: async key => (store.has(key) ? store.get(key) : null),
        setItem: async (key, value) => { store.set(key, value); },
        removeItem: async key => { store.delete(key); },
      } };
    }
    if (name === '@react-native-documents/picker') {
      return {
        pick: async () => [],
        types: { allFiles: '*/*' },
        errorCodes: { OPERATION_CANCELED: 'OPERATION_CANCELED' },
        isErrorWithCode: (err) => Boolean(err && typeof err === 'object' && 'code' in err),
      };
    }
    if (/\.(png|jpe?g|webp|gif)$/i.test(name)) {
      if (!assetIds.has(name)) assetIds.set(name, assetIds.size + 1);
      return assetIds.get(name);
    }
    assert.ok(name.startsWith('.'), `Unmocked native dependency: ${name}`);
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), name));
    const resolved = /\.(ts|tsx|js|mjs)$/.test(base)
      ? base
      : fs.existsSync(new URL(base + '.ts', sourceRoot))
        ? base + '.ts'
        : fs.existsSync(new URL(base + '.tsx', sourceRoot))
          ? base + '.tsx'
          : base + '.ts';
    return loadSource(resolved, modules);
  } });
  return exports;
}
const tokens = loadSource('design/tokens.ts');
export function componentHarness(file, exported, initialProps, extraModules = {}, wrapReact = (react) => react) {
  const rootState = { slots: [], refs: [], cursor: 0, refCursor: 0 };
  const childStates = new Map();
  let activeState = rootState;
  const effects = [];
  let props = { ...initialProps }, tree;
  const react = {
    Fragment: 'Fragment',
    createContext: (initial) => ({ _currentValue: initial, Provider: 'Context.Provider' }),
    useContext: (ctx) => ctx?._currentValue,
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useMemo: fn => fn(), useCallback: fn => fn, useEffect: fn => effects.push(fn),
    useLayoutEffect: fn => effects.push(fn),
    memo: component => component,
    useRef(value) { const index = activeState.refCursor++; return activeState.refs[index] ??= { current: value }; },
    useState(initial) {
      const state = activeState;
      const index = state.cursor++;
      state.slots[index] ??= { value: initial };
      return [state.slots[index].value, value => { state.slots[index].value = typeof value === 'function' ? value(state.slots[index].value) : value; }];
    },
    // External stores (brand identity) are read synchronously in this harness.
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  react.default = react;
  // 需要观察某个 hook / context 时用 wrapReact 包一层：包出来的对象必须仍是本 harness 的那一份，
  // 否则 hooks 的闭包会绑到别的 harness 上（effects 收不到）。
  const wrappedReact = wrapReact(react);
  wrappedReact.default = wrappedReact;
  const theme = { ...tokens, colors: tokens.lightPalette };
  const native = { ...Object.fromEntries(['ActivityIndicator', 'Image', 'ScrollView', 'Switch', 'Text', 'TextInput', 'View'].map(name => [name, name])),
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => false,
      addEventListener: () => ({ remove() {} }),
    },
    StyleSheet: {
      create: value => value,
      hairlineWidth: 1,
      absoluteFillObject: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
      absoluteFill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
    },
    Platform: { OS: 'android', select: values => values.android ?? values.default },
    NativeEventEmitter: class { addListener() { return { remove() {} }; } },
    NativeModules: {},
    PanResponder: { create: config => ({ panHandlers: config }) },
    StatusBar: { currentHeight: 24 },
    Easing: { linear: x => x, inOut: fn => fn, out: fn => fn, in: fn => fn, sin: x => x, quad: x => x, cubic: x => x },
    Animated: {
      Value: class {
        constructor(v = 0) { this._value = v; }
        setValue(v) { this._value = v; }
        interpolate() { return 0; }
      },
      View: 'Animated.View',
      Image: 'Animated.Image',
      multiply: (a) => a,
      timing: () => ({ start: cb => cb?.({ finished: true }), stop: () => undefined }),
      delay: () => ({ start: cb => cb?.({ finished: true }), stop: () => undefined }),
      spring: () => ({ start: cb => cb?.({ finished: true }), stop: () => undefined }),
      sequence: () => ({ start: cb => cb?.({ finished: true }), stop: () => undefined }),
      parallel: () => ({ start: cb => cb?.({ finished: true }), stop: () => undefined }),
      loop: () => ({ start: () => undefined, stop: () => undefined }),
    },
    useWindowDimensions: () => ({ width: 360, height: 800 }),
    setInterval: () => 0,
  };
  const modules = { react: wrappedReact, '../design/theme': { useTheme: () => theme },
    '../design/motion': { useMotionPreference: () => true, animateListEdit: () => undefined, MOTION: { toggle: 200 } },
    '../design/useReduceMotion': { useReduceMotion: () => false },
    './MotionCollapse': { MotionCollapse: 'Collapse' },
    './MotionModal': { MotionModal: 'MotionModal', SheetPanel: 'SheetPanel', SheetScrim: 'SheetScrim', SheetContentScrollView: 'SheetContentScrollView', DialogPanel: 'DialogPanel' },
    './MotionPressable': { MotionPressable: 'Pressable' },
    './ui': { Collapse: 'Collapse' }, './ToolOutputViewer': { ToolOutputViewer: 'ToolOutputViewer' },
    ...extraModules,
    'react-native': { ...native, ...extraModules['react-native'],
      Animated: { ...native.Animated, ...extraModules['react-native']?.Animated } },
  };
  modules['./FileTypeBadge'] = loadSource('components/FileTypeBadge.tsx', modules);
  const Component = loadSource(file, modules)[exported];
  function nodes(node, pathKey = '0') {
    if (!node || typeof node !== 'object') return [];
    if (typeof node.type === 'function') {
      const key = `${pathKey}:${node.type.name || 'fn'}:${node.props?.key ?? node.props?.testID ?? ''}`;
      let state = childStates.get(key);
      if (!state) {
        state = { slots: [], refs: [], cursor: 0, refCursor: 0 };
        childStates.set(key, state);
      }
      const prev = activeState;
      activeState = state;
      state.cursor = 0;
      state.refCursor = 0;
      try {
        return nodes(node.type({ ...node.props, children: node.children }), key);
      } finally {
        activeState = prev;
      }
    }
    if (node.type === 'Collapse' && !node.props.open) return [];
    if (node.type === 'MotionModal' && !node.props.visible) return [];
    return [node, ...node.children.flat(Infinity).flatMap((child, idx) => nodes(child, `${pathKey}.${idx}`))];
  }
  const render = (patch = {}) => {
    props = { ...props, ...patch };
    activeState = rootState;
    rootState.cursor = 0;
    rootState.refCursor = 0;
    effects.length = 0;
    tree = Component(props);
    return tree;
  };
  render();
  return { render, theme, effects, react: wrappedReact, nodes: () => nodes(tree),
    find: predicate => nodes(tree).find(predicate),
    button: label => nodes(tree).find(node => node.props.accessibilityLabel === label),
    text: () => nodes(tree).filter(node => node.type === 'Text').map(node => node.children.filter(child => typeof child !== 'object').join('')).join('\n'),
  };
}
