import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';
import { loadSource } from './support/component-harness.mjs';

const { DialogQueue } = loadSource('core/dialogQueue.ts');
const { palettes } = loadSource('design/tokens.ts');

test('queue preserves order through reentrant confirmation, duplicate taps and stale exits', () => {
  let state, calls = 0;
  const queue = new DialogQueue(next => { state = next; });
  queue.show('first', '', [{ text: '继续', onPress() { calls++; queue.show('third', ''); } }]);
  const first = state.request;
  queue.show('second', '');
  queue.choose(first, first.buttons[0]);
  queue.choose(first, first.buttons[0]);
  assert.equal(calls, 1);
  assert.equal(state.closing, true);
  queue.exited(first);
  const second = state.request;
  queue.exited(first);
  queue.choose(first);
  assert.equal(state.request.title, 'second');
  queue.choose(second);
  queue.exited(second);
  assert.equal(state.request.title, 'third');
  const third = state.request;
  queue.choose(third);
  queue.exited(third);
  assert.equal(state, null);
});

test('back or backdrop runs only cancellation and a single informational prompt defaults to 好', () => {
  let state, cancelled = 0;
  const queue = new DialogQueue(next => { state = next; });
  queue.show('delete', '', [{ text: '取消', style: 'cancel', onPress: () => cancelled++ },
    { text: '删除', style: 'destructive', onPress: assert.fail }]);
  queue.show('result', '');
  const first = state.request;
  queue.choose(first);
  queue.choose(first);
  assert.equal(cancelled, 1);
  queue.exited(first);
  assert.deepEqual(Array.from(state.request.buttons, b => b.text), ['好']);
});

test('dialog renders labeled 44dp actions with semantic colors in each palette and native fallback outside provider', () => {
  for (const colors of Object.values(palettes)) {
    const nativeAlert = () => {};
    const react = { createContext: value => ({ value }), useContext: context => context.value,
      createElement: (type, props, ...children) => ({type, props, children}) };
    const dialog = loadSource('components/RureaDialog.tsx', {
      react: { ...react, default: react }, 'react-native': { Alert: { alert: nativeAlert }, StyleSheet: { create: x => x }, Text: 'Text', View: 'View', ScrollView: 'ScrollView' },
      '../design/theme': { useTheme: () => ({ colors }) }, './MotionPressable': { MotionPressable: 'Pressable' },
      './MotionModal': { MotionModal: 'Modal', DialogPanel: 'Panel', SheetScrim: 'Scrim' },
    });
    assert.equal(dialog.useDialog(), nativeAlert);
    for (const style of ['destructive', 'default']) {
      const request = { title: '标题', message: '说明', buttons: [{ text: '取消', style: 'cancel' }, { text: '确认', style }] };
      const calls = [];
      const tree = dialog.RureaDialog({ request, visible: true, queue: { choose: (...args) => calls.push(args) } });
      const [center] = tree.children;
      const [, backdrop, panel] = center.children;
      const [cancel, action] = panel.children[1].children.flat();
      for (const [i, btn] of [cancel, action].entries()) {
        assert.equal(btn.props.accessibilityRole, 'button');
        assert.equal(btn.props.accessibilityLabel, request.buttons[i].text);
        assert.ok(btn.props.style[0].minHeight >= 44);
      }
      assert.equal(action.props.style[1].backgroundColor, style === 'destructive' ? colors.dangerWash : colors.brand);
      assert.equal(action.children[0].props.style[1].color, style === 'destructive' ? colors.danger : colors.onBrand);
      backdrop.props.onPress(); tree.props.onRequestClose(); action.props.onPress();
      assert.deepEqual(calls, [[request], [request], [request, request.buttons[1]]]);
    }
  }
});

test('active Rurea modules use themed alerts, switches and text inputs', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const legacy = path.resolve(src, 'App.tsx');
  const adapter = path.resolve(src, 'components/RureaDialog.tsx');
  const seen = new Set();
  function visit(file) {
    if (file === legacy || seen.has(file)) return;
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8');
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const switches = new Set();
    for (const declaration of tree.statements.filter(ts.isImportDeclaration)) {
      if (declaration.moduleSpecifier.text !== 'react-native') continue;
      for (const item of declaration.importClause?.namedBindings?.elements ?? []) {
        const name = (item.propertyName ?? item.name).text;
        if (name === 'Switch') switches.add(item.name.text);
        if (name === 'TextInput' && !item.isTypeOnly && !declaration.importClause?.isTypeOnly && file.endsWith('.tsx')) {
          assert.ok(file.endsWith('ThemedTextInput.tsx') || !source.includes('<' + item.name.text), file);
        }
      }
    }
    function checkControl(node) {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && switches.has(node.tagName.getText(tree))) {
        assert.ok(node.attributes.properties.some(p => ts.isJsxSpreadAttribute(p) && ts.isCallExpression(p.expression)
          && p.expression.expression.getText(tree) === 'switchColors'), file);
        assert.match(source, /from ['"][^'"]*\/switchColors['"]/);
      }
      ts.forEachChild(node, checkControl);
    }
    checkControl(tree);
    if (file !== adapter) assert.doesNotMatch(source, /\bAlert\s*\.\s*alert\b|import\s*\{[^}]*\bAlert\b[^}]*\}\s*from\s*['"]react-native['"]/, path.relative(src, file));
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const base = path.resolve(path.dirname(file), fileName);
      const dependency = ['.ts', '.tsx', '.js', '/index.ts', '/index.tsx'].map(ext => base + ext).find(fs.existsSync);
      if (dependency) visit(dependency);
    }
  }
  visit(path.resolve(src, 'rurea/RureaApp.tsx'));
  for (const name of ['screens/QuickPassScreen.tsx', 'components/ImageViewer.tsx', 'screens/AgentMemoryScreen.tsx']) {
    assert.ok(seen.has(path.resolve(src, name)), name);
  }
});
