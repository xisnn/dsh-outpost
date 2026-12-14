import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import XLSX from 'xlsx';
import { componentHarness, loadSource } from './support/component-harness.mjs';
import { hookHarness } from './support/hook-harness.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/r9/${name}`, import.meta.url));
const cardSource = 'components/AgentDeliverableCard.tsx';
const pptSource = 'components/AgentPptPreviewModal.tsx';
const palettes = loadSource('design/tokens.ts');
const themes = [palettes.lightPalette, palettes.warmPalette, palettes.darkPalette];
const deliverable = {
  relativePath: 'reports/计划.PPTX', name: '计划.PPTX', kind: 'pptx',
  sizeBytes: 10240, summary: '7 页 · 商务深蓝',
};
const titles = ['Rurea 演示 & <计划>', '目录', '业务要点', '方案比较', '预算表', '架构图', '总结'];
const caption = '架构示意 & <简图>';
const notes = '开场提示\n欢迎大家';
const afterAction = () => new Promise((resolve) => setImmediate(resolve));

function nodes(element) {
  if (!element || typeof element !== 'object') return [];
  return [element, ...element.children.flat(Infinity).flatMap(nodes)];
}

function text(tree) {
  return nodes(tree).filter((node) => node.type === 'Text')
    .map((node) => node.children.filter((child) => typeof child !== 'object').join('')).join('\n');
}

function button(tree, label) {
  const control = nodes(tree).find((node) => node.props.accessibilityLabel === label);
  assert.equal(control?.props.accessibilityRole, 'button', label);
  return control;
}

function native(members) {
  return {
    ...Object.fromEntries(['ActivityIndicator', 'Modal', 'ScrollView', 'Text', 'TextInput', 'View'].map((name) => [name, name])),
    StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
    ...members,
  };
}

test('The JVM PowerPoint package contains seven 16:9 layouts, an editable table, a linked PNG and notes', () => {
  const zip = XLSX.CFB.read(fixture('rurea-r9.pptx'), { type: 'buffer' });
  const part = (path) => {
    const entry = XLSX.CFB.find(zip, `/${path}`);
    assert.ok(entry, path);
    return Buffer.from(entry.content);
  };
  const xml = (path) => part(path).toString('utf8');
  assert.match(xml('[Content_Types].xml'), /presentationml\.presentation\.main\+xml/);
  const presentation = xml('ppt/presentation.xml');
  const dimensions = presentation.match(/<p:sldSz\s+cx="(\d+)"\s+cy="(\d+)"/);
  assert.ok(dimensions);
  assert.equal(Number(dimensions[1]) * 9, Number(dimensions[2]) * 16);
  const order = [...presentation.matchAll(/<p:sldId\s[^>]*\br:id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(order.length, 7);
  assert.equal(new Set(order).size, 7);
  const relationships = (path) => Object.fromEntries(
    [...xml(path).matchAll(/<Relationship Id="([^"]+)" Type="[^"]+\/([^/" ]+)" Target="([^"]+)"/g)]
      .map(([, id, type, target]) => [id, { type, target }]),
  );
  const presentationRels = relationships('ppt/_rels/presentation.xml.rels');
  const layouts = ['Cover', 'TOC', 'Bullets', 'Two column', 'Table', 'Image text', 'Summary'];
  const slides = order.map((id, index) => {
    const relation = presentationRels[id];
    assert.equal(relation?.type, 'slide');
    const page = xml(`ppt/${relation.target}`);
    assert.ok(page.includes(`name="${layouts[index]} title"`));
    return page;
  });
  assert.match(slides[0], /<a:t>Rurea 演示 &amp; &lt;计划&gt;<\/a:t>/);
  const table = slides[4].match(/<a:tbl>[\s\S]*?<\/a:tbl>/)?.[0];
  assert.ok(table);
  assert.match(table, /<a:t>云服务<\/a:t>[\s\S]*?<a:t>120<\/a:t>/);
  assert.match(slides[5], /<a:t>架构示意 &amp; &lt;简图&gt;<\/a:t>/);
  const embed = slides[5].match(/<a:blip\s+r:embed="([^"]+)"/)?.[1];
  assert.ok(embed);
  const imageRels = relationships(`ppt/slides/_rels/${presentationRels[order[5]].target.split('/').pop()}.rels`);
  assert.equal(imageRels[embed]?.type, 'image');
  const image = part(`ppt/${imageRels[embed].target.replace(/^\.\.\//, '')}`);
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const coverRels = relationships(`ppt/slides/_rels/${presentationRels[order[0]].target.split('/').pop()}.rels`);
  const noteTarget = Object.values(coverRels).find(({ type }) => type === 'notesSlide')?.target;
  assert.ok(noteTarget);
  assert.match(xml(`ppt/${noteTarget.replace(/^\.\.\//, '')}`), /<a:t>开场提示<\/a:t>[\s\S]*?<a:t>欢迎大家<\/a:t>/);
});

test('PowerPoint delivery uses the outline preview and first-party file actions', async () => {
  const calls = [];
  const client = {
    saveWorkspaceDocument: async (path) => {
      calls.push(['save', path]);
      return { name: deliverable.name, location: 'Download/Rurea' };
    },
    shareWorkspaceDocument: async (path) => { calls.push(['share', path]); },
    openWorkspaceDocument: async (path) => { calls.push(['open', path]); },
  };
  const boundaries = {
    '../core/agent': { agentClient: client },
    './DocumentViewer': { DocumentViewer: 'DocumentViewer' },
    // R26.3：产出卡预览改用悬浮光晕查看器（由 App 根部宿主渲染），这里只给壳。
    './FloatingDocumentViewer': { FloatingDocumentViewer: 'FloatingViewer' },
    '../core/tapPoint': { noteTapPoint: () => {} },
    './AgentPptPreviewModal': { AgentPptPreviewModal: 'PptPreview' },
  };
  const h = componentHarness(cardSource, 'AgentDeliverableCard', {
    deliverable,
    onPreview: (file) => calls.push(['preview', file]),
  }, boundaries);
  for (const colors of themes) {
    h.theme.colors = colors;
    const tree = h.render();
    assert.equal(tree.props.style.backgroundColor, colors.bgRaised);
    assert.match(h.text(), /PowerPoint[\s\S]*计划\.PPTX[\s\S]*7 页 · 商务深蓝/);
  }
  assert.deepEqual(calls, []);
  h.button(`预览 ${deliverable.name}`).props.onPress();
  for (const action of ['保存到手机', '分享', '其他应用打开']) {
    h.button(`${action} ${deliverable.name}`).props.onPress();
    await afterAction();
    h.render();
  }
  assert.deepEqual(calls, [
    ['preview', deliverable], ['save', deliverable.relativePath],
    ['share', deliverable.relativePath], ['open', deliverable.relativePath],
  ]);

  const preview = componentHarness(cardSource, 'AgentDeliverablePreview', { deliverable, onClose() {} }, {
    ...boundaries,
    './AgentPptPreviewModal': { AgentPptPreviewModal: ({ name, relativePath, actions }) => ({
      type: 'PptPreview', props: { name, relativePath }, children: [actions],
    }) },
  });
  const modal = preview.find((node) => node.type === 'PptPreview');
  assert.equal(modal.props.relativePath, deliverable.relativePath);
  assert.equal(modal.props.name, deliverable.name);
  preview.render();
  preview.button(`分享 ${deliverable.name}`).props.onPress();
  await afterAction();
  preview.render();
  assert.match(preview.text(), /已打开系统分享面板/);
  assert.deepEqual(calls.at(-1), ['share', deliverable.relativePath]);
});

function previewHarness(readWorkspacePptOutline, options = {}) {
  let colors = palettes.lightPalette;
  const h = hookHarness((react) => loadSource(pptSource, {
    react, 'react-native': native(),
    '../core/agent': { agentClient: { readWorkspacePptOutline } },
    '../design/theme': { useTheme: () => ({ ...palettes, colors }) },
    '../design/useReduceMotion': { useReduceMotion: () => Boolean(options.reducedMotion) },
    './MotionPressable': { MotionPressable: 'Pressable' },
    './CollapsibleDrawer': { CollapsibleDrawer: 'CollapsibleDrawer' },
  }).AgentPptPreviewModal, {
    name: deliverable.name,
    relativePath: deliverable.relativePath,
    onClose: options.onClose ?? (() => {}),
    actions: { type: 'ActionSlot', props: {}, children: [] },
  });
  return { ...h, setColors: (next) => { colors = next; } };
}

test('Preview renders the JVM outline in every palette with notes collapsed by default', async () => {
  const outlineJson = fixture('rurea-r9-ppt-outline.json').toString('utf8');
  const outline = JSON.parse(outlineJson);
  assert.equal(outline.slideCount, 7);
  assert.equal(outline.truncated, false);
  assert.deepEqual(outline.slides.map((slide) => slide.index), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(outline.slides.map((slide) => slide.title), titles);
  assert.deepEqual(outline.slides[4].tableRows[1], ['云服务', '120']);
  assert.ok(outline.slides[5].items.includes(caption));
  assert.equal(outline.slides[5].imageCount, 1);
  assert.equal(outline.slides[0].notes, notes);

  let readCalls = 0;
  let closes = 0;
  const { agentClient } = loadSource('core/agent.ts', { 'react-native': {
    Platform: { OS: 'android' },
    NativeModules: { OutpostAgent: {
      async readWorkspacePptOutline(path) {
        assert.equal(path, deliverable.relativePath);
        readCalls += 1;
        return outlineJson;
      },
    } },
  } });
  const h = previewHarness(agentClient.readWorkspacePptOutline, { onClose: () => { closes += 1; } });
  assert.match(text(h.render()), /正在读取幻灯片大纲/);
  await afterAction();
  for (const colors of themes) {
    h.setColors(colors);
    const tree = h.render();
    const cards = nodes(tree).filter((node) => node.props.style?.aspectRatio === 16 / 9);
    assert.equal(cards.length, 7);
    assert.ok(cards.every((card) => card.props.style.backgroundColor === colors.bgRaised));
    assert.ok(nodes(tree).some((node) => node.props.style?.backgroundColor === colors.surfaceElevated));
    assert.deepEqual(cards.map((card) => nodes(card).find((node) => node.props.accessibilityRole === 'header').children[0]), titles);
    assert.match(text(tree), /PowerPoint 大纲 · 7 页/);
    assert.match(text(cards[4]), /云服务 · 120/);
    assert.match(text(cards[5]), /1 张图片/);
    assert.ok(text(cards[5]).includes(caption));
    assert.ok(!text(tree).includes(notes));
  }
  assert.equal(readCalls, 1);
  const notesLabel = '第 1 页演讲者备注';
  let tree = h.render();
  assert.equal(button(tree, notesLabel).props.accessibilityState.expanded, false);
  button(tree, notesLabel).props.onPress();
  tree = h.render();
  assert.equal(button(tree, notesLabel).props.accessibilityState.expanded, true);
  assert.ok(text(tree).includes(notes));
  button(tree, notesLabel).props.onPress();
  tree = h.render();
  assert.ok(!text(tree).includes(notes));
  button(tree, '关闭演示预览').props.onPress();
  tree.props.onRequestClose();
  assert.equal(closes, 2);
  h.unmount();
});

test('Outline failures preserve file actions and can be retried', async () => {
  const truncatedOutline = {
    slideCount: 7, truncated: true,
    slides: [{ index: 1, title: titles[0], items: [], tableRows: [], imageCount: 0, notes: '' }],
  };
  let reads = 0;
  const h = previewHarness(async () => {
    reads += 1;
    if (reads === 1) throw new Error('文件无法解析');
    return truncatedOutline;
  }, { reducedMotion: true });
  await afterAction();
  let tree = h.render();
  assert.equal(tree.props.animationType, 'none');
  assert.match(text(tree), /读取幻灯片大纲失败：文件无法解析/);
  assert.ok(nodes(tree).some((node) => node.type === 'ActionSlot'));
  const retry = nodes(tree).find((node) => node.props.accessibilityRole === 'button' && text(node) === '重试');
  assert.ok(retry);
  retry.props.onPress();
  assert.match(text(h.render()), /正在读取幻灯片大纲/);
  await afterAction();
  tree = h.render();
  assert.match(text(tree), /已显示 1 \/ 7 页，部分内容已省略/);
  assert.ok(text(tree).includes(titles[0]));
  assert.equal(reads, 2);
  h.unmount();
});

test('Workspace routes a case-insensitive PPTX file to the same preview on filename press', async () => {
  const listed = {
    path: deliverable.relativePath, name: deliverable.name, isDirectory: false,
    size: deliverable.sizeBytes, updatedAt: 0,
  };
  const client = {
    listWorkspaceFiles: async () => [listed, { ...listed, path: 'folder.pptx', name: 'folder.pptx', isDirectory: true }],
    readWorkspaceFile: () => assert.fail('PPTX must use the outline preview'),
  };
  const noopStyles = new Proxy({}, { get: () => ({}) });
  const h = hookHarness((react) => loadSource('screens/AgentWorkspaceFilesTab.tsx', {
    react: Object.assign(react, { useCallback: (fn, deps) => react.useMemo(() => fn, deps) }),
    'react-native': native({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } }),
    '../core/agent': { agentClient: client },
    '../components/AgentDeliverableCard': { AgentDeliverableCard: 'DeliverableCard' },
    '../components/BuddyFileLibrary': { BuddyFileLibrary: 'FileLibrary' },
    '../components/MarkdownView': { MarkdownView: 'MarkdownView' },
    '../components/MotionModal': { MotionModal: 'Modal' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/RureaDialog': { useDialog: () => () => {} },
    '../components/ThemedTextInput': { ThemedTextInput: 'TextInput' },
    '../components/clipboard': {},
    '../design/theme': { useTheme: () => ({ ...palettes, colors: palettes.lightPalette }) },
  }).AgentWorkspaceFilesTab, {
    active: true,
    visible: true,
    styles: noopStyles,
    actionsRef: { current: null },
    onOwnerReadyChange: () => {},
    onError: () => {},
    onToast: () => {},
  });
  const library = () => nodes(h.render()).find(node => node.type === 'FileLibrary').props;
  library().onOwner('public');
  h.render();
  await afterAction();
  const {files, renderFile} = library();
  const tree = {props: {}, children: files.map(renderFile)};
  const row = nodes(tree).find((node) => node.type === 'DeliverableCard');
  assert.equal(row?.props.deliverable.kind, 'pptx');
  assert.equal(row.props.deliverable.relativePath, '@library/public/' + listed.path);
  assert.equal(row.props.deliverable.name, listed.name);
  assert.ok(button(tree, '打开目录 folder.pptx'));

  const workspaceCard = componentHarness(cardSource, 'AgentDeliverableCard', row.props, {
    '../core/agent': { agentClient: client },
    './DocumentViewer': { DocumentViewer: 'DocumentViewer' },
    './FloatingDocumentViewer': { FloatingDocumentViewer: 'FloatingViewer' },
    '../core/tapPoint': { noteTapPoint: () => {} },
    './AgentPptPreviewModal': { AgentPptPreviewModal: 'PptPreview' },
  });
  workspaceCard.button(`查看文件 ${listed.name}`).props.onPress();
  workspaceCard.render();
  const preview = workspaceCard.find((node) => node.type === 'PptPreview');
  assert.equal(preview?.props.relativePath, '@library/public/' + listed.path);
  let finishOld;
  client.listWorkspaceFiles = path => path === '@library/old/'
    ? new Promise(resolve => { finishOld = resolve; })
    : Promise.resolve([{...listed, path: 'current.pptx'}]);
  library().onOwner('old');
  h.render();
  await afterAction();
  library().onOwner('current');
  h.render();
  await afterAction();
  finishOld([{...listed, path: 'expired.pptx'}]);
  await afterAction();
  assert.equal(library().files[0].path, 'current.pptx');
  h.unmount();
});
