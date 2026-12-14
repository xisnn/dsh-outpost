// TaskDetailSheet rides the shared MotionModal(sheet): these tests drive the real
// shared modal, scroll handoff and gesture physics, not import strings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { componentHarness } from './support/component-harness.mjs';

const sheetModules = {
  './TaskMotion': { TaskPressable: 'TaskPressable' },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) },
};
function harness(props) {
  return componentHarness('components/TaskDetailSheet.tsx', 'TaskDetailSheet', {
    visible: true, onClose: () => {}, onAfterClose: () => {}, children: null, ...props,
  }, sheetModules);
}

test('open detail renders the shared sheet chrome and long content in the shared scroll handoff', () => {
  const long = Array.from({ length: 40 }, (_, index) => '段落 ' + index);
  const h = harness({ children: long });
  const modal = h.find(node => node.type === 'MotionModal');
  assert.ok(modal);
  assert.equal(modal.props.sheet, true);
  assert.equal(modal.props.transparent, true);
  assert.equal(modal.props.animationType, 'fade');
  assert.equal(modal.props.statusBarTranslucent, true);
  const panel = h.find(node => node.type === 'SheetPanel');
  assert.equal(panel.props.style.height, '92%', 'detail keeps its 92% height');
  assert.equal(panel.props.accessibilityViewIsModal, true);
  const scroll = h.find(node => node.type === 'SheetContentScrollView');
  assert.ok(scroll, 'long content must ride the shared scroll handoff, not a private ScrollView');
  assert.deepEqual(scroll.children.flat(Infinity), long);
  assert.equal(scroll.props.contentContainerStyle.paddingBottom, 16 + h.theme.space.xxxl);
  assert.equal(scroll.props.keyboardShouldPersistTaps, 'handled');
  assert.ok(h.text().includes('任务详情'));
  assert.ok(h.button('关闭任务详情'));
  assert.ok(h.find(node => node.type === 'TaskPressable' && node.props.accessible === false), 'background dismiss layer exists');
  assert.equal(h.find(node => node.type === 'SheetScrim').props.color, h.theme.colors.scrim);
  assert.ok(h.find(node => node.type === 'View' && node.props.style?.paddingTop === 32), 'top safe-area inset keeps the 92% sheet below the status bar');
});

test('close button, background tap and Android Back all request closure', () => {
  let closed = 0;
  const h = harness({ onClose: () => { closed += 1; } });
  h.button('关闭任务详情').props.onPress();
  h.find(node => node.type === 'TaskPressable' && node.props.accessible === false).props.onPress();
  h.find(node => node.type === 'MotionModal').props.onRequestClose({});
  assert.equal(closed, 3);
});

test('completion callback forwards unchanged to the shared modal', () => {
  const onAfterClose = () => {};
  const h = harness({ onAfterClose });
  assert.equal(h.find(node => node.type === 'MotionModal').props.onAfterClose, onAfterClose);
});

test('hidden sheet exposes no clickable detail content', () => {
  const h = harness({ children: ['任务内容'] });
  assert.ok(h.button('关闭任务详情'));
  h.render({ visible: false });
  assert.equal(h.button('关闭任务详情'), undefined);
  assert.equal(h.find(node => node.type === 'SheetContentScrollView'), undefined);
  assert.ok(!h.text().includes('任务详情'));
});

// ── Real shared modal: lifecycle and gesture boundaries with controlled animations ──
function sheetFixture({ reduced = false } = {}) {
  const animations = [];
  const env = { reduced };
  const childStates = new Map();
  const pendingEffects = [];
  let active = null;
  const rootState = { slots: [], refs: [], cursor: 0, refCursor: 0, effectCursor: 0 };
  const sameDeps = (left, right) => left && right && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  const react = {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({
      type,
      props: props || {},
      children: children.length ? children : props?.children != null ? [props.children].flat() : [],
    }),
    createContext(initial) {
      const ctx = { value: initial };
      ctx.Provider = function ContextProvider(props) { ctx.value = props.value; return props.children; };
      return ctx;
    },
    useContext: ctx => ctx.value,
    useRef(value) { const index = active.refCursor++; return active.refs[index] ??= { current: value }; },
    useState(initial) {
      const index = active.cursor++;
      const slot = active.slots[index] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slot.value, value => { slot.value = typeof value === 'function' ? value(slot.value) : value; }];
    },
    useMemo(fn, deps) {
      const index = active.cursor++;
      const old = active.slots[index];
      if (!old || !sameDeps(old.deps, deps)) active.slots[index] = { deps, value: fn() };
      return active.slots[index].value;
    },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useEffect(fn, deps) {
      const state = active;
      const index = state.effectCursor++;
      const old = state.slots['effect:' + index];
      if (!old || !sameDeps(old.deps, deps)) {
        pendingEffects.push(() => { old?.cleanup?.(); state.slots['effect:' + index] = { deps, cleanup: fn() }; });
      }
    },
    useLayoutEffect(fn, deps) { react.useEffect(fn, deps); },
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  react.default = react;
  class Value {
    constructor(value = 0) { this.value = value; }
    setValue(value) { this.value = value; }
    interpolate(config) { return { value: this, ...config }; }
  }
  const animation = (value, config, kind = 'timing') => ({
    kind, value, config,
    start(callback) { this.callback = callback; animations.push(this); },
    stop() { this.stopped = true; this.callback?.({ finished: false }); },
    finish() { this.value.value = this.config.toValue; this.callback?.({ finished: true }); },
  });
  const native = {
    View: 'View', Text: 'Text', ScrollView: 'ScrollView', Modal: 'Modal', Pressable: 'Pressable',
    StyleSheet: {
      create: value => value, hairlineWidth: 1,
      absoluteFill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
      flatten: value => Array.isArray(value) ? Object.assign({}, ...value.filter(Boolean)) : value,
    },
    PanResponder: { create: config => ({ panHandlers: config }) },
    Platform: { OS: 'android', select: values => values.android ?? values.default },
    Easing: { out: fn => fn, in: fn => fn, cubic: fn => fn, bezier: (...points) => points },
    AccessibilityInfo: { isReduceMotionEnabled: async () => false, addEventListener: () => ({ remove() {} }) },
    Animated: {
      Value, View: 'Animated.View',
      add: (left, right) => ({ add: [left, right] }),
      multiply: (left, right) => ({ multiply: [left, right] }),
      timing: (value, config) => animation(value, config),
      spring: (value, config) => animation(value, config, 'spring'),
      parallel(items) {
        return {
          kind: 'parallel', items,
          start(callback) { this.callback = callback; animations.push(this); items.forEach(item => item.start()); },
          stop() { this.stopped = true; items.forEach(item => item.stop()); this.callback?.({ finished: false }); },
          finish() { items.forEach(item => item.finish()); this.callback?.({ finished: true }); },
        };
      },
    },
  };
  const theme = {
    colors: { bg: '#ffffff', scrim: 'rgba(26,22,36,0.30)', border: '#eeeeee', borderStrong: '#cccccc', text: '#111111', accent: '#756497' },
    radius: { xl: 20 }, space: { sm: 8, md: 12, xxxl: 40 }, type: { lg: 18 }, layout: { screenPadding: 16 },
  };
  function load(file, extra = '') {
    const source = fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2021 } }).outputText;
    const exports = {};
    vm.runInNewContext(code + extra, { exports, require(name) {
      if (name === 'react') return react;
      if (name === 'react-native') return native;
      if (name === 'react-native-safe-area-context') return { useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) };
      if (name === '../design/theme') return { useTheme: () => theme, useThemeOptional: () => theme };
      if (name === '../design/motion') return { MOTION: { enter: 160, exit: 120, sheetEnter: 300, sheetExit: 220, reducedFade: 120 }, useMotionPreference: () => env.reduced, continuity: [0.32, 0.72, 0, 1] };
      if (name === '../design/haptics') return { haptic() {} };
      if (name === '../core/gesturePhysics') return load('core/gesturePhysics.ts');
      if (name === './MotionModal') return motionMod;
      if (name === './TaskMotion') return { TaskPressable: 'TaskPressable' };
      throw new Error('Unexpected import ' + name);
    } });
    return exports;
  }
  const motionMod = load('components/MotionModal.tsx', 'exports.__drag = SheetDragContext;');
  const { TaskDetailSheet } = load('components/TaskDetailSheet.tsx');
  function expand(node, path) {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((child, index) => expand(child, path + '.' + index));
    if (typeof node.type === 'function') {
      const key = path + ':' + (node.type.name || 'fn');
      let state = childStates.get(key);
      if (!state) { state = { slots: [], refs: [], cursor: 0, refCursor: 0, effectCursor: 0 }; childStates.set(key, state); }
      const previous = active;
      active = state;
      state.cursor = 0; state.refCursor = 0; state.effectCursor = 0;
      let output;
      try { output = node.type({ ...node.props, children: node.children }); } finally { active = previous; }
      return expand(output, key);
    }
    return { ...node, children: (node.children ?? []).flat(Infinity).map((child, index) => expand(child, path + '.' + index)) };
  }
  function flush() {
    let guard = 0;
    while (pendingEffects.length && guard++ < 20) pendingEffects.shift()();
  }
  let props = {};
  function render(patch = {}) {
    props = { ...props, ...patch };
    let tree;
    for (let pass = 0; pass < 3; pass++) {
      active = rootState;
      rootState.cursor = 0; rootState.refCursor = 0; rootState.effectCursor = 0;
      tree = expand(TaskDetailSheet(props), 'root');
      flush();
    }
    return tree;
  }
  return {
    env, animations, render, motionMod,
    last: () => animations.at(-1),
    lastParallel: () => [...animations].reverse().find(item => item.kind === 'parallel'),
    drag: () => motionMod.__drag.value,
  };
}
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach(child => walk(child, visit)); return; }
  visit(node);
  (node.children ?? []).flat(Infinity).forEach(child => walk(child, visit));
}
function find(tree, predicate) {
  let found;
  walk(tree, node => { if (!found && predicate(node)) found = node; });
  return found;
}
function allText(node) {
  if (typeof node === 'string') return [node];
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(allText);
  return (node.children ?? []).flat(Infinity).flatMap(allText);
}
const modalOf = tree => find(tree, node => node.type === 'Modal');
const panelOf = tree => find(tree, node => node.props.accessibilityLabel === '任务详情');
const scrollOf = tree => find(tree, node => node.type === 'ScrollView');
const event = { nativeEvent: { pageY: 290, locationY: 150 } };

test('open shows content; exit retains it; completion fires exactly once', () => {
  const f = sheetFixture();
  let closed = 0, after = 0;
  let tree = f.render({ visible: true, children: 'first task', onClose: () => { closed += 1; }, onAfterClose: () => { after += 1; } });
  const modal = modalOf(tree);
  assert.ok(modal);
  modal.props.onShow({});
  f.last().finish();
  tree = f.render({ visible: false, children: null });
  const wrapper = find(tree, node => node.type === 'Animated.View' && node.props.pointerEvents);
  assert.equal(wrapper.props.pointerEvents, 'none', 'closing content cannot be tapped');
  assert.equal(wrapper.props.importantForAccessibility, 'no-hide-descendants');
  assert.equal(wrapper.props.accessibilityElementsHidden, true);
  assert.ok(allText(tree).includes('first task'), 'closing retains its content');
  assert.equal(after, 0, 'completion waits for the exit to finish');
  modalOf(tree).props.onRequestClose({});
  assert.equal(closed, 0, 'Back during exit cannot re-request closure');
  f.last().finish();
  tree = f.render({});
  assert.equal(tree, null);
  assert.equal(after, 1);
  f.render({});
  f.render({});
  assert.equal(after, 1, 'repeated closed renders cannot re-fire completion');
});

test('mid-exit reopen keeps the latest content and swallows the stale completion', () => {
  const f = sheetFixture();
  let after = 0;
  let tree = f.render({ visible: true, children: 'old task', onClose: () => {}, onAfterClose: () => { after += 1; } });
  modalOf(tree).props.onShow({});
  f.last().finish();
  f.render({ visible: false, children: null });
  const exit = f.last();
  tree = f.render({ visible: true, children: 'new task' });
  assert.equal(exit.stopped, true);
  exit.finish();
  assert.equal(after, 0, 'superseded close cannot complete');
  assert.ok(allText(tree).includes('new task'));
  assert.ok(!allText(tree).includes('old task'));
  f.render({ visible: false, children: null });
  f.last().finish();
  f.render({});
  assert.equal(after, 1);
});

test('close before native show cannot leave the sheet locked', () => {
  const f = sheetFixture();
  let after = 0;
  const opening = f.render({ visible: true, children: 'quick back', onClose: () => {}, onAfterClose: () => { after += 1; } });
  f.render({ visible: false, children: null });
  modalOf(opening).props.onShow({});
  let tree = f.render({});
  assert.equal(tree, null);
  assert.equal(after, 1);
  tree = f.render({ visible: true, children: 'reopened' });
  assert.ok(modalOf(tree), 'quick Back cannot lock reopening');
  modalOf(tree).props.onShow({});
  f.last().finish();
  assert.ok(allText(f.render({})).includes('reopened'));
});

test('Android Back while open requests closure once through the shared modal', () => {
  const f = sheetFixture();
  let closed = 0;
  const tree = f.render({ visible: true, children: 'task', onClose: () => { closed += 1; }, onAfterClose: () => {} });
  modalOf(tree).props.onShow({});
  f.last().finish();
  modalOf(tree).props.onRequestClose({});
  assert.equal(closed, 1);
});

function openSheet(f, closed) {
  let tree = f.render({ visible: true, children: 'long content', onClose: () => { closed.count += 1; }, onAfterClose: () => {} });
  modalOf(tree).props.onShow({});
  f.last().finish();
  tree = f.render({});
  const panel = panelOf(tree);
  panel.props.onLayout({ nativeEvent: { layout: { height: 600, y: 64 } } });
  return { tree, panel, scroll: scrollOf(tree) };
}

test('registered detail content owns upward scrolls and short pulls spring back', () => {
  const f = sheetFixture();
  const closed = { count: 0 };
  const { panel } = openSheet(f, closed);
  assert.equal(panel.props.onStartShouldSetPanResponder(), false, 'shared handoff: content owns touch start');
  for (const movement of [{ dx: 2, dy: -24 }, { dx: 4, dy: -180 }]) {
    assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, movement), false);
    assert.equal(panel.props.onMoveShouldSetPanResponder(event, movement), false);
  }
  panel.props.onPanResponderGrant();
  panel.props.onPanResponderMove(event, { dx: 1, dy: 24 });
  assert.equal(f.drag().dragY.value, 24, 'drag follows 1:1');
  panel.props.onPanResponderRelease(event, { vy: 0 });
  assert.equal(closed.count, 0, 'short drag must not dismiss');
  f.lastParallel().finish();
  assert.equal(f.drag().dragY.value, 0, 'short drag springs back');
});

test('fling and slow long pull dismiss at the shared threshold; internal offset keeps the list in charge', () => {
  const f = sheetFixture();
  const closed = { count: 0 };
  const { panel, scroll } = openSheet(f, closed);
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, { dx: 1, dy: 26 }), true);
  panel.props.onPanResponderGrant();
  panel.props.onPanResponderMove(event, { dx: 1, dy: 100 });
  assert.equal(f.drag().scrimFactor.value, 1 - 100 / 600, 'scrim fades with the pull');
  panel.props.onPanResponderRelease(event, { vy: 0 });
  assert.equal(closed.count, 0, '100dp is below the shared threshold');
  f.lastParallel().finish();
  assert.equal(f.drag().dragY.value, 0);

  panel.props.onPanResponderGrant();
  panel.props.onPanResponderMove(event, { dx: 1, dy: 200 });
  panel.props.onPanResponderRelease(event, { vy: 0 });
  assert.equal(closed.count, 0, 'dismiss completes with the exit animation');
  f.lastParallel().finish();
  assert.equal(closed.count, 1, 'slow pull past the shared threshold dismisses');

  const second = openSheet(f, closed);
  second.scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 80 } } });
  assert.equal(second.panel.props.onMoveShouldSetPanResponderCapture(event, { dx: 1, dy: 26 }), false, 'scrolled list keeps the gesture');
  assert.equal(second.panel.props.onMoveShouldSetPanResponder(event, { dx: 1, dy: 100 }), false, 'pull-down at internal offset scrolls the list, not the sheet');
  second.scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 0 } } });
  assert.equal(second.panel.props.onMoveShouldSetPanResponderCapture(event, { dx: 1, dy: 26 }), true, 'back at top the handoff returns');
  second.panel.props.onPanResponderGrant();
  second.panel.props.onPanResponderMove(event, { dx: 1, dy: 40 });
  second.panel.props.onPanResponderRelease(event, { vy: 1.2 });
  f.lastParallel().finish();
  assert.equal(closed.count, 2, 'consecutive second fling at the top dismisses');
});

test('reduced motion keeps drag dismissal immediate and fades short', () => {
  const f = sheetFixture({ reduced: true });
  const closed = { count: 0 };
  let tree = f.render({ visible: true, children: 'task', onClose: () => { closed.count += 1; }, onAfterClose: () => {} });
  modalOf(tree).props.onShow({});
  const enter = f.last();
  assert.ok(enter.config.duration > 0 && enter.config.duration <= 150);
  enter.finish();
  tree = f.render({});
  const panel = panelOf(tree);
  panel.props.onLayout({ nativeEvent: { layout: { height: 600, y: 64 } } });
  panel.props.onPanResponderGrant();
  panel.props.onPanResponderMove(event, { dx: 1, dy: 200 });
  panel.props.onPanResponderRelease(event, { vy: 0 });
  assert.equal(closed.count, 1, 'reduced motion dismisses without waiting for an exit animation');
  assert.equal(f.drag().scrimFactor.value, 0);
});
