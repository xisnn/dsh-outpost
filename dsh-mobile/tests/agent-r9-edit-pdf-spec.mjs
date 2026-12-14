import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import test from 'node:test';
import mammoth from 'mammoth';
import XLSX from 'xlsx';
import XLSXMini from 'xlsx/dist/xlsx.mini.min.js';
import { componentHarness, loadSource } from './support/component-harness.mjs';
import { hookHarness } from './support/hook-harness.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/r9/rurea-r9-edited${name}`, import.meta.url));
const cardSource = 'components/AgentDeliverableCard.tsx';
const pdfSource = 'components/AgentPdfViewerModal.tsx';
const palettes = loadSource('design/tokens.ts');
const deliverable = {
  relativePath: 'reports/报告.PDF', name: '报告.PDF', kind: 'pdf',
  sizeBytes: 2048, summary: 'PDF 文档 · 32 页', pageCount: 32, pageSize: 'A4',
};
const afterAction = () => new Promise((resolve) => setImmediate(resolve));

function nodes(element) {
  if (!element || typeof element !== 'object') return [];
  return [element, ...element.children.flat(Infinity).flatMap(nodes)];
}

function text(tree) {
  return nodes(tree).filter((node) => node.type === 'Text')
    .map((node) => node.children.join('')).join('\n');
}

function button(tree, label) {
  const control = nodes(tree).find((node) => node.props.accessibilityLabel === label);
  assert.equal(control?.props.accessibilityRole, 'button', label);
  return control;
}

function native(members) {
  return {
    ...Object.fromEntries(['ActivityIndicator', 'Image', 'ScrollView', 'Text', 'TextInput', 'View'].map((name) => [name, name])),
    Platform: { OS: 'android' },
    StatusBar: { currentHeight: 30 },
    StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 360, height: 800 }),
    ...members,
  };
}

const cardBoundaries = {
  './DocumentViewer': { DocumentViewer: 'DocumentViewer' },
  // R26.3：产出卡预览改用悬浮光晕查看器（由 App 根部宿主渲染），这里只给壳。
  './FloatingDocumentViewer': { FloatingDocumentViewer: 'FloatingViewer' },
  '../core/tapPoint': { noteTapPoint: () => {} },
  './AgentPptPreviewModal': { AgentPptPreviewModal: 'PptPreview' },
  './AgentPdfViewerModal': { AgentPdfViewerModal: ({ actions, ...props }) => ({ type: 'PdfViewer', props, children: [actions] }) },
};

test('Mammoth reads the edited JVM Word document and its appended blocks', async () => {
  const { docxHtmlToBlocks, workspaceDocxStyleMap } = loadSource('core/docx.ts');
  const { value: html, messages } = await mammoth.convertToHtml({ buffer: fixture('.docx') }, {
    styleMap: workspaceDocxStyleMap,
    includeEmbeddedStyleMap: false,
  });
  assert.deepEqual(messages, []);
  const blocks = JSON.parse(JSON.stringify(docxHtmlToBlocks(html)));
  assert.deepEqual(blocks.filter((block) => block.kind === 'heading').map((block) => block.text), [
    'Rurea Office', '修订概览', '新版小结',
  ]);
  assert.ok(blocks.some((block) => block.kind === 'para' && block.text === '本地交付已核对'));
  assert.match(html, /<li[^>]*>(?:<p[^>]*>)?核对原稿(?:<\/p>)?<\/li>/);
  assert.deepEqual(blocks.filter((block) => block.kind === 'table').map((block) => block.rows), [
    [['项目', '金额'], ['云服务', '180']],
    [['状态'], ['完成']],
  ]);
});

test('The mobile Excel reader sees edited cells, the retained formula and the new sheet', () => {
  const workbook = XLSXMini.read(fixture('.xlsx').toString('base64'), { type: 'base64', sheetStubs: true });
  assert.ok(workbook.SheetNames.includes('摘要'));
  const budget = workbook.Sheets['预算'];
  assert.equal(budget.A2.v, '云端服务');
  assert.equal(budget.B2.v, 180);
  assert.equal(budget.B3.f, 'SUM(B2:B2)');
  assert.equal(budget.A4.v, '复核');
  assert.equal(budget.B4.v, true);
  assert.deepEqual(XLSXMini.utils.sheet_to_json(workbook.Sheets['摘要'], { header: 1 }), [['状态'], ['完成']]);
});

test('The edited PowerPoint package and the extracted outline agree on slide order and content', () => {
  const outline = JSON.parse(fixture('-ppt-outline.json'));
  const titles = ['修订要点', 'Rurea 演示 & <计划>', '方案比较', '预算表', '架构图', '总结', '新版总结'];
  assert.equal(outline.slideCount, 7);
  assert.equal(outline.truncated, false);
  assert.deepEqual(outline.slides.map((slide) => slide.index), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(outline.slides.map((slide) => slide.title), titles);
  assert.equal(outline.slides[0].notes, '修订备注');
  assert.equal(outline.slides[1].notes, '更新开场');
  assert.deepEqual(outline.slides[3].tableRows[1], ['云端服务', '120']);
  assert.equal(outline.slides[4].imageCount, 1);

  const zip = XLSX.CFB.read(fixture('.pptx'), { type: 'buffer' });
  const xml = (path) => {
    const entry = XLSX.CFB.find(zip, `/${path}`);
    assert.ok(entry, path);
    return Buffer.from(entry.content).toString('utf8');
  };
  const relationships = (part) => {
    const folder = posix.dirname(part);
    const rels = xml(posix.join(folder, '_rels', `${posix.basename(part)}.rels`));
    return [...rels.matchAll(/<Relationship\s+[^>]+>/g)].map(([tag]) => ({
      id: /\bId="([^"]+)"/.exec(tag)?.[1],
      type: /\bType="([^"]+)"/.exec(tag)?.[1].split('/').at(-1),
      part: posix.resolve('/', folder, /\bTarget="([^"]+)"/.exec(tag)?.[1]).slice(1),
    }));
  };
  const presentation = 'ppt/presentation.xml';
  const orderedIds = [...xml(presentation).matchAll(/<p:sldId\s+[^>]*\br:id="([^"]+)"/g)].map((match) => match[1]);
  const presentationRels = relationships(presentation);
  assert.equal(presentationRels.filter((rel) => rel.type === 'slide').length, 7);
  const slides = orderedIds.map((id) => presentationRels.find((rel) => rel.id === id && rel.type === 'slide')?.part);
  assert.equal(slides.length, 7);
  assert.equal(new Set(slides).size, 7);
  const slideXml = slides.map(xml);
  for (const [index, title] of titles.entries()) {
    const escaped = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    assert.ok(slideXml[index].includes(`<a:t>${escaped}</a:t>`), title);
  }
  assert.match(slideXml[3], /<a:t>云端服务<\/a:t>/);
  for (const [index, note] of ['修订备注', '更新开场'].entries()) {
    const notesPart = relationships(slides[index]).find((rel) => rel.type === 'notesSlide')?.part;
    assert.ok(notesPart);
    assert.ok(xml(notesPart).includes(`<a:t>${note}</a:t>`));
  }
});

test('PDF cards show their badge and page summary in each palette and reuse document actions', async () => {
  const calls = [];
  const client = {
    saveWorkspaceDocument: async (path) => {
      calls.push(['save', path]);
      return { name: deliverable.name, location: 'Download/Rurea' };
    },
    shareWorkspaceDocument: async (path) => { calls.push(['share', path]); },
    openWorkspaceDocument: async (path) => { calls.push(['open', path]); },
  };
  const h = componentHarness(cardSource, 'AgentDeliverableCard', {
    deliverable,
    onPreview: (file) => calls.push(['preview', file]),
  }, { ...cardBoundaries, '../core/agent': { agentClient: client } });
  for (const colors of [palettes.lightPalette, palettes.warmPalette, palettes.darkPalette]) {
    h.theme.colors = colors;
    const tree = h.render();
    assert.equal(tree.props.style.backgroundColor, colors.bgRaised);
    const badge = h.find((node) => node.children[0] === 'PDF');
    assert.ok(badge.props.style.some((style) => style?.color === colors.danger));
    assert.match(h.text(), /报告\.PDF[\s\S]*PDF 文档 · 32 页 · A4/);
  }
  assert.deepEqual(calls, []);
  for (const action of ['查看文件', '预览', '保存到手机', '分享', '其他应用打开']) {
    const control = h.button(`${action} ${deliverable.name}`);
    assert.equal(control.props.accessibilityRole, 'button');
    control.props.onPress();
    await afterAction();
    h.render();
  }
  assert.deepEqual(calls, [
    ['preview', deliverable], ['preview', deliverable], ['save', deliverable.relativePath],
    ['share', deliverable.relativePath], ['open', deliverable.relativePath],
  ]);

  const preview = componentHarness(cardSource, 'AgentDeliverablePreview', { deliverable, onClose() {} }, {
    ...cardBoundaries, '../core/agent': { agentClient: client },
  });
  const modal = preview.find((node) => node.type === 'PdfViewer');
  assert.equal(modal.props.visible, true);
  assert.equal(modal.props.file, deliverable);
  preview.render();
  preview.button(`分享 ${deliverable.name}`).props.onPress();
  await afterAction();
  assert.deepEqual(calls.at(-1), ['share', deliverable.relativePath]);
});

test('A workspace .PDF file opens the PDF viewer on filename press and Preview', async () => {
  const listed = { path: deliverable.relativePath, name: deliverable.name, isDirectory: false, size: 2048, updatedAt: 0 };
  const client = {
    listWorkspaceFiles: async () => [listed, { ...listed, path: 'folder.pdf', name: 'folder.pdf', isDirectory: true }],
    readWorkspaceFile: () => assert.fail('PDF must use the image page viewer'),
  };
  const noopStyles = new Proxy({}, { get: () => ({}) });
  const h = hookHarness((react) => loadSource('screens/AgentWorkspaceFilesTab.tsx', {
    react: Object.assign(react, { useCallback: (fn, deps) => react.useMemo(() => fn, deps) }),
    'react-native': native({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } }),
    '../core/agent': { agentClient: client },
    '../components/BuddyFileLibrary': { BuddyFileLibrary: 'FileLibrary' },
    '../components/AgentDeliverableCard': { AgentDeliverableCard: 'DeliverableCard' },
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
  assert.equal(row?.props.deliverable.kind, 'pdf');
  assert.ok(button(tree, '打开目录 folder.pdf'));

  const card = componentHarness(cardSource, 'AgentDeliverableCard', row.props, {
    ...cardBoundaries, '../core/agent': { agentClient: client },
  });
  for (const action of ['查看文件', '预览']) {
    card.button(`${action} ${listed.name}`).props.onPress();
    card.render();
    const preview = card.find((node) => node.type === 'PdfViewer');
    assert.equal(preview?.props.file.relativePath, '@library/public/' + listed.path);
    preview.props.onClose();
    card.render();
    assert.equal(card.find((node) => node.type === 'PdfViewer'), undefined);
  }
  h.unmount();
});

function pdfHarness(file, agentClient, props = {}, safeTop = 24) {
  return hookHarness((react) => {
    const { AgentPdfViewerModal } = loadSource(pdfSource, {
      react, 'react-native': native(),
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: safeTop, bottom: 16 }) },
      './MotionModal': { MotionModal: 'Modal' },
      './MotionPressable': { MotionPressable: 'Pressable' },
      './ImageViewer': { ImageViewer: 'ImageViewer' },
      '../core/agent': { agentClient },
      '../design/theme': { useTheme: () => ({ ...palettes, colors: palettes.darkPalette }) },
    });
    return (viewerProps) => {
      const viewer = AgentPdfViewerModal(viewerProps);
      return viewer?.type(viewer.props);
    };
  }, { visible: true, file, onClose() {}, ...props });
}

test('Android PDF preview clears a translucent status bar when the modal inherits zero top inset', () => {
  const h = pdfHarness(deliverable, { renderWorkspacePdfPages: async () => ({ ok: true, pages: [], pageCount: 0 }) }, {}, 0);
  const tree = h.render();
  const close = button(tree, '关闭 PDF 预览');
  const topBar = nodes(tree).find((node) => node.children.includes(close));
  assert.equal(topBar?.props.style[1].paddingTop, 38);
  h.unmount();
});

function renderedBatch(maxPages, startPage) {
  const count = Math.min(maxPages, deliverable.pageCount - startPage);
  return JSON.stringify({
    ok: true, pageCount: deliverable.pageCount, renderedCount: count,
    pages: Array.from({ length: count }, (_, index) => {
      const page = startPage + index + 1;
      return { page, width: 612, height: 792, uri: `file:///cache/pdf-${page}.jpg` };
    }),
  });
}

test('Workspace PDF rendering requests zero-based batches, retries, and shows the final page', async () => {
  const calls = [];
  let failSecondBatch = true;
  const { agentClient } = loadSource('core/agent.ts', { 'react-native': {
    Platform: { OS: 'android' },
    NativeModules: { OutpostAgent: {
      async renderWorkspacePdfPages(path, maxPages, startPage) {
        calls.push([path, maxPages, startPage]);
        if (startPage === 15 && failSecondBatch) {
          failSecondBatch = false;
          throw new Error('文件暂时不可读');
        }
        return renderedBatch(maxPages, startPage);
      },
    } },
  } });
  const h = pdfHarness(deliverable, agentClient, { actions: { type: 'FileActions', props: {}, children: [] } });
  assert.match(text(h.render()), /正在渲染 PDF 页面/);
  await afterAction();
  let tree = h.render();
  assert.match(text(tree), /共 32 页 · 第 1–15 页/);
  assert.equal(button(tree, '查看上一批 PDF 页面').props.disabled, true);
  button(tree, '查看下一批 PDF 页面').props.onPress();
  assert.match(text(h.render()), /正在渲染 PDF 页面/);
  await afterAction();
  tree = h.render();
  assert.match(text(tree), /PDF 渲染失败：文件暂时不可读/);
  assert.ok(nodes(tree).some((node) => node.type === 'FileActions'));
  const retry = nodes(tree).find((node) => node.props.accessibilityRole === 'button' && text(node) === '重试');
  assert.ok(retry);
  retry.props.onPress();
  h.render();
  await afterAction();
  tree = h.render();
  assert.match(text(tree), /第 16–30 页/);
  button(tree, '查看下一批 PDF 页面').props.onPress();
  h.render();
  await afterAction();
  tree = h.render();
  assert.match(text(tree), /第 31–32 页/);
  assert.equal(button(tree, '查看下一批 PDF 页面').props.disabled, true);
  const lastPage = nodes(tree).find((node) => node.props.accessibilityLabel === '放大查看第 32 页');
  lastPage.props.onPress();
  const zoom = nodes(h.render()).find((node) => node.type === 'ImageViewer');
  assert.equal(zoom.props.visible, true);
  assert.equal(zoom.props.images[zoom.props.initialIndex].uri, 'file:///cache/pdf-32.jpg');
  zoom.props.onClose();
  button(h.render(), '查看上一批 PDF 页面').props.onPress();
  h.render();
  await afterAction();
  assert.match(text(h.render()), /第 16–30 页/);
  assert.deepEqual(calls, [0, 15, 15, 30, 15].map((offset) => [deliverable.relativePath, 15, offset]));
  h.unmount();
});

test('PDF attachments still use the attachment renderer and show its original page limit', async () => {
  const calls = [];
  const file = { name: '附件.pdf', localPath: '/data/attachments/附件.pdf', pageCount: 32 };
  const h = pdfHarness(file, {
    async renderPdfPages(path, maxPages) {
      calls.push([path, maxPages]);
      return JSON.parse(renderedBatch(maxPages, 0));
    },
    renderWorkspacePdfPages: () => assert.fail('Attachments must use their own renderer'),
  });
  await afterAction();
  const tree = h.render();
  assert.match(text(tree), /共 32 页（显示前 15 页）/);
  assert.equal(nodes(tree).some((node) => node.props.accessibilityLabel === '查看下一批 PDF 页面'), false);
  assert.deepEqual(calls, [[file.localPath, 15]]);
  h.unmount();
});
