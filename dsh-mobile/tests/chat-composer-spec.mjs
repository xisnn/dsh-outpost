import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(file, modules) {
  const code = ts.transpileModule(fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: name => {
    assert.ok(name in modules, 'Unexpected import: ' + name);
    return modules[name];
  } });
  return exports;
}
const tokens = load('design/tokens.ts', {});
function harness(patch = {}) {
  const props = { value: '', attachments: [], sending: false, uploading: false, running: false, maxLength: 100, ...patch };
  const calls = [];
  for (const key of ['onChangeText', 'onAddAttachment', 'onRemoveAttachment', 'onSend', 'onStop']) {
    props[key] = (...args) => calls.push([key, ...args]);
  }
  let cursor = 0, memoCursor = 0, refCursor = 0, tree;
  const states = [], memos = [], refs = [];
  const theme = { ...tokens, colors: tokens.lightPalette };
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useMemo(fn, deps) {
      const i = memoCursor++, old = memos[i];
      if (!old || old.deps.length !== deps.length || deps.some((d, j) => !Object.is(d, old.deps[j]))) memos[i] = { deps, value: fn() };
      return memos[i].value;
    },
    useEffect() {},
    useRef(value) { return refs[refCursor++] ??= { current: value }; },
    useState(initial) {
      const i = cursor++; states[i] ??= { value: initial };
      return [states[i].value, value => { states[i].value = typeof value === 'function' ? value(states[i].value) : value; }];
    },
  };
  const { ChatComposer, formatComposerAttachmentTitle, composerScreenBadge } = load('components/ChatComposer.tsx', {
    react: { ...react, default: react },
    'react-native': { Animated: { Value: class { interpolate() { return 0; } } }, ...Object.fromEntries(['ActivityIndicator', 'Image', 'ScrollView', 'Text', 'TextInput', 'View'].map(name => [name, name])), Platform: { OS: 'android' }, useWindowDimensions: () => ({fontScale: 1}), StyleSheet: { create: value => value, hairlineWidth: 1 } },
    '../design/motion': { useMotionPreference: () => true },
    './ThemedTextInput': { ThemedTextInput: 'TextInput' },
    './MotionCollapse': { MotionCollapse: 'MotionCollapse' },
    './MotionPressable': { MotionPressable: 'Pressable' },
    './FileTypeBadge': { FileTypeBadge: 'FileTypeBadge' },
    '../core/voiceCall': load('core/voiceCall.ts', {}),
    '../rurea/capsuleOptics': load('rurea/capsuleOptics.ts', {}),
    './VoiceHoldButton': { VoiceHoldButton: 'VoiceHoldButton' },
    '../design/theme': { useTheme: () => theme },
    '../core/picker': { formatBytes: bytes => `${bytes} B` },
  });
  const nodes = node => !node || typeof node !== 'object' ? [] : [node, ...node.children.flat(Infinity).flatMap(nodes)];
  const render = (patch = {}) => { Object.assign(props, patch); cursor = memoCursor = refCursor = 0; tree = ChatComposer(props); return tree; };
  render();
  return { props, calls, render, theme, formatComposerAttachmentTitle, composerScreenBadge,
    nodes: () => nodes(tree),
    find: predicate => nodes(tree).find(predicate),
    button: label => nodes(tree).find(node => node.props.accessibilityLabel === label),
    text: () => nodes(tree).filter(node => node.type === 'Text').map(node => node.children.join('')).join(' '),
  };
}

test('composer forwards CJK multiline drafts without sending and respects empty/attachment send states', () => {
  const h = harness();
  assert.equal(h.button('发送消息').props.disabled, true);
  assert.equal(h.button('发送消息').props.accessibilityRole, 'button');
  assert.equal(h.button('发送消息').props.accessibilityState.disabled, true);
  const input = h.find(node => node.type === 'TextInput');
  input.props.onChangeText('中文输入\n第二行');
  assert.deepEqual(h.calls, [['onChangeText', '中文输入\n第二行']]);
  assert.equal(input.props.multiline, true);
  h.render({ value: '   ' });
  assert.equal(h.button('发送消息').props.disabled, true);
  h.render({ value: '中文输入\n第二行' });
  assert.equal(h.button('发送消息').props.disabled, false);
  h.button('发送消息').props.onPress();
  assert.equal(h.calls.at(-1)[0], 'onSend');
});

test('compact input expands for wrapping without a height loop, then contracts after shortening; other send states stay complete', () => {
  const h = harness({value: 'a short draft'});
  h.render().props.onLayout({nativeEvent: {layout: {width: 320}}}); h.render();
  assert.ok(!h.text().includes('添加'));
  h.find(n => n.type === 'TextInput').props.onContentSizeChange({nativeEvent: {contentSize: {height: 70}}}); h.render();
  assert.ok(h.text().includes('添加'));
  // A full-width input now fits one line; it must not trigger a collapse loop.
  h.find(n => n.type === 'TextInput').props.onContentSizeChange({nativeEvent: {contentSize: {height: 33}}}); h.render();
  assert.ok(h.text().includes('添加'));
  h.render({value: 'short'}); assert.ok(!h.text().includes('添加'));
  h.render({value: '第一行\n第二行'}); assert.ok(h.text().includes('添加'));
  h.render({value: '', uploading: true}); assert.ok(h.text().includes('添加'));
  h.render({uploading: false, running: true}); assert.equal(h.button('插话到当前轮'), undefined); assert.ok(h.button('打断当前回复'));
  assert.equal(h.calls.length, 0, 'Layout changes never send or mutate the controlled draft');
});

test('R23.15 running send queues once without mode controls or a hint row', () => {
  const h = harness({running: true, value: '先检查配置'});
  assert.equal(h.find(node => node.props.accessibilityRole === 'radiogroup'), undefined);
  assert.doesNotMatch(h.text(), /插话|下一轮|当前轮结束后/);
  const send = h.button('发送消息');
  assert.match(send.props.accessibilityHint, /下一轮/);
  send.props.onPress(); send.props.onPress();
  assert.deepEqual(h.calls, [['onSend', 'queue']]);
});

test('conversation switches invalidate stale send handlers', () => {
  const h = harness({running: true, value: '中文', sendScope: {}});
  const oldSend = h.button('发送消息').props.onPress;
  h.render({sendScope: {}}); oldSend();
  assert.deepEqual(h.calls, []);
  h.button('发送消息').props.onPress();
  assert.deepEqual(h.calls, [['onSend', 'queue']]);
});

test('pure attachments queue after the current send completes', () => {
  const h = harness({running: true, sending: true, attachments: [{id: 'f', kind: 'file', uri: 'content://f', name: '文档.txt'}]});
  h.button('发送消息').props.onPress();
  assert.deepEqual(h.calls, []);
  h.render({sending: false}); h.button('发送消息').props.onPress();
  assert.deepEqual(h.calls, [['onSend', 'queue']]);
});

test('mixed attachments remain controlled and each removal identifies the original attachment', () => {
  const attachments = [
    { id: 'image-1', kind: 'image', uri: 'content://local/image', name: '预览.png', size: 12 },
    { id: 'file-1', kind: 'file', uri: 'content://local/document', name: '一个很长的验收报告最终修订版.docx', size: 30 },
  ];
  const h = harness({ attachments });
  assert.equal(h.button('发送消息').props.disabled, false, 'Pure attachments can still be sent');
  assert.equal(h.find(node => node.type === 'Image').props.source.uri, attachments[0].uri);
  assert.equal(h.find(node => node.type === 'FileTypeBadge').props.name, attachments[1].name);
  assert.equal(h.find(node => node.type === 'FileTypeBadge').props.compact, true);
  assert.equal(h.find(node => node.type === 'Text' && node.children.includes(attachments[1].name)).props.ellipsizeMode, 'tail');
  h.button('移除 ' + attachments[1].name).props.onPress();
  assert.deepEqual(h.calls, [['onRemoveAttachment', 'file-1']]);
  assert.equal(attachments.length, 2, 'The surface never mutates the owner draft array');
  h.render({ attachments: [] });
  assert.equal(h.button('发送消息').props.disabled, true);
});

test('R23.16 image attachments render compact square tiles with concentric clipping and >=44dp remove targets', () => {
  const attachments = [
    { id: 'img-1', kind: 'image', uri: 'file:///a.jpg', name: '相册照片.jpg', size: 2048 },
    { id: 'scr-1', kind: 'image', uri: 'file:///s1.jpg', name: '屏幕 1 · R21 Reader Fixture.jpg', summary: 'Open favorites\nAccidental tap' },
    { id: 'scr-2', kind: 'image', uri: 'file:///s2.jpg', name: '捕获画面.jpg', summary: 'Train notes' },
    { id: 'doc-1', kind: 'file', uri: 'file:///note.jpg', name: '现场扫描件.jpg', size: 512 },
  ];
  const h = harness({ attachments, onVoiceCall: () => {} });
  const surface = h.render();
  const surfaceStyle = surface.props.style[0];
  assert.equal(surfaceStyle.overflow, 'hidden');

  // Viewport inset + inner corner radius equals surface outer borderRadius (20 = 12 + 8).
  const scroll = h.find(node => node.type === 'ScrollView');
  const viewport = h.find(node => node.type === 'View' && node.children.includes(scroll));
  assert.equal(viewport.props.style.overflow, 'hidden');
  assert.equal(viewport.props.style.marginHorizontal + viewport.props.style.borderRadius, surfaceStyle.borderRadius);
  assert.equal(scroll.props.horizontal, true);
  assert.equal(scroll.props.fadingEdgeLength, undefined, 'Avoid Android Skia fadingEdgeLength corner artifacts');

  // Soft edge fade renders only on sides that actually overflow.
  const fadeSides = () => h.nodes()
    .filter(node => node.type === 'View' && Array.isArray(node.props.style) && node.props.style[0]?.width === 18)
    .map(n => ('left' in n.props.style[1] ? 'left' : 'right'));
  assert.deepEqual(fadeSides(), []);
  viewport.props.onLayout({ nativeEvent: { layout: { width: 320 } } });
  scroll.props.onContentSizeChange(420, 60);
  h.render();
  assert.deepEqual(fadeSides(), ['right']);
  h.find(node => node.type === 'ScrollView').props.onScroll({ nativeEvent: { contentOffset: { x: 40 } } });
  h.render();
  assert.deepEqual(fadeSides(), ['left', 'right']);
  h.find(node => node.type === 'ScrollView').props.onScroll({ nativeEvent: { contentOffset: { x: 100 } } });
  h.render();
  assert.deepEqual(fadeSides(), ['left']);

  // Image tiles stay compact squares without exposing raw .jpg names or widening for summaries.
  const imageCards = h.nodes().filter(node => node.type === 'View' && node.props.style?.width === 60 && node.props.style?.height === 60);
  assert.equal(imageCards.length, 3);
  for (const card of imageCards) {
    assert.equal(card.props.style.borderRadius, viewport.props.style.borderRadius);
    assert.equal(card.props.style.overflow, 'hidden');
  }
  const images = h.nodes().filter(node => node.type === 'Image');
  assert.equal(images.length, 3);
  for (const img of images) {
    assert.equal(img.props.resizeMode, 'cover');
  }

  // Raw .jpg names and verbose screen summaries do not render as wide text banners.
  assert.doesNotMatch(h.text(), /\.jpg|Open favorites|Accidental tap|Train notes/);
  assert.match(h.text(), /屏幕 1/);
  assert.match(h.text(), /截屏/);
  assert.match(h.text(), /现场扫描件/);

  // Compact file card narrows width, uses tail ellipsis, and strips redundant .jpg.
  const fileCard = h.find(node => node.type === 'View' && node.props.style?.maxWidth === 184);
  assert.ok(fileCard);
  assert.equal(fileCard.props.style.height, 60);
  assert.equal(fileCard.props.style.borderRadius, viewport.props.style.borderRadius);
  assert.equal(h.formatComposerAttachmentTitle('屏幕 1 · 示例.JPG'), '屏幕 1 · 示例');
  assert.equal(h.formatComposerAttachmentTitle('验收报告.docx'), '验收报告.docx');
  assert.equal(h.composerScreenBadge('屏幕 2 · 浏览器.jpg'), '屏幕 2');
  assert.equal(h.composerScreenBadge('custom.jpg'), '截屏');

  // Every remove button preserves >=44dp hit target, accessible label, and summary hint on captured screens.
  for (const att of attachments) {
    const btn = h.button(`移除 ${att.name}`);
    assert.ok(btn, `Missing remove button for ${att.name}`);
    assert.equal(btn.props.accessibilityRole, 'button');
    assert.ok(btn.props.style.width >= 44 && btn.props.style.height >= 44);
  }
  assert.match(h.button(`移除 ${attachments[1].name}`).props.accessibilityHint, /Open favorites/);
  h.button(`移除 ${attachments[1].name}`).props.onPress();
  assert.deepEqual(h.calls, [['onRemoveAttachment', 'scr-1']]);

  // Dual-mode voice button morphs to send arrow while attachments are staged.
  assert.ok(h.button('发送消息'));
  assert.equal(h.button('进入语音通话'), undefined);
});

test('sending locks add/send, keeps stop available, and preserves the draft limit and focus styling', () => {
  const h = harness({ value: 'x'.repeat(100), sending: true, uploading: true, running: true });
  assert.equal(h.button('发送消息').props.accessibilityState.busy, true);
  assert.equal(h.button('发送消息').props.disabled, true);
  assert.equal(h.button('添加附件').props.disabled, true);
  h.button('打断当前回复').props.onPress();
  assert.deepEqual(h.calls, [['onStop']]);
  assert.match(h.text(), /已达 100 字草稿上限/);
  const input = h.find(node => node.type === 'TextInput');
  assert.equal(input.props.maxLength, 100);
  assert.equal(input.props.placeholder, '正在上传附件…');
  input.props.onFocus();
  assert.equal(h.render().props.style[1].borderColor, h.theme.colors.accentDim);
  h.find(node => node.type === 'TextInput').props.onBlur();
  assert.equal(h.render().props.style[1], null);
  h.render({ sending: false, uploading: false, running: false });
  assert.equal(h.button('打断当前回复'), undefined);
  h.button('添加附件').props.onPress();
  assert.equal(h.calls.at(-1)[0], 'onAddAttachment');
});
