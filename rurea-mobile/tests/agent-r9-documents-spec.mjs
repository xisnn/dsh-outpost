import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import mammoth from 'mammoth';
import XLSX from 'xlsx';
import XLSXMini from 'xlsx/dist/xlsx.mini.min.js';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const fixture = (extension) => readFileSync(new URL(`./fixtures/r9/rurea-r9.${extension}`, import.meta.url));
const cardSource = 'components/AgentDeliverableCard.tsx';
const deliverable = {
  relativePath: 'reports/预算.xlsx',
  name: '预算.xlsx',
  kind: 'xlsx',
  sizeBytes: 2048,
  summary: '2 个工作表 · 3 行数据',
};

// These packages come from OfficeDocumentToolsTest's fixture export. Parsing the
// produced bytes exercises the same readers used by the in-app viewer.
test('Mammoth reads generated Word headings, escaped text and table cells', async () => {
  const { docxHtmlToBlocks, workspaceDocxStyleMap } = loadSource('core/docx.ts');
  const { value: html, messages } = await mammoth.convertToHtml({ buffer: fixture('docx') }, {
    styleMap: workspaceDocxStyleMap,
    includeEmbeddedStyleMap: false,
  });
  assert.deepEqual(messages, []);
  assert.match(html, /<h1[^>]*>Rurea Office<\/h1>/);
  assert.match(html, /<h1[^>]*>项目概览<\/h1>/);
  assert.match(html, /A&amp;B &lt;C(?:&gt;|>)/);
  const blocks = docxHtmlToBlocks(html);
  assert.ok(blocks.some((block) => block.text === 'A&B <C>'));
  assert.equal(JSON.stringify(blocks.find((block) => block.kind === 'table')?.rows),
    JSON.stringify([['项目', '金额'], ['云服务', '120']]));
});

test('SheetJS reads generated Excel values, formula, filter and frozen header', () => {
  const bytes = fixture('xlsx');
  const workbook = XLSX.read(bytes, { bookFiles: true, cellFormula: true, sheetStubs: true });
  assert.equal(workbook.SheetNames[0], '预算');
  const sheet = workbook.Sheets['预算'];
  assert.equal(sheet.A1.v, '项目');
  assert.equal(sheet.B1.v, '金额');
  assert.equal(sheet.A2.v, '云服务');
  assert.equal(sheet.B2.v, 120);
  assert.equal(sheet.B3.f, 'SUM(B2:B2)');
  assert.equal(sheet['!autofilter'].ref, 'A1:B3');
  const xml = Buffer.from(workbook.files['xl/worksheets/sheet1.xml'].content).toString();
  assert.match(xml, /<pane\b[^>]*ySplit="1"[^>]*state="frozen"/);
  assert.match(xml, /<cols><col[^>]*width="8\.0"[^>]*\/><col[^>]*width="13\.0"[^>]*\/><\/cols>/);
  assert.match(xml, /<c r="B3"><f>SUM\(B2:B2\)<\/f><\/c>/);

  const miniWorkbook = XLSXMini.read(bytes.toString('base64'), { type: 'base64', sheetStubs: true });
  const miniSheet = miniWorkbook.Sheets['预算'];
  assert.equal(miniSheet.B3.f, 'SUM(B2:B2)');
  const rows = XLSXMini.utils.sheet_to_json(miniSheet, { header: 1, defval: '' });
  assert.deepEqual(rows.slice(0, 2), [['项目', '金额'], ['云服务', 120]]);
});

const palettes = loadSource('design/tokens.ts');
const documentViewerMock = { DocumentViewer: 'MockDocumentViewer' };
// R26.3：产出卡预览改用悬浮光晕查看器（由 App 根部宿主渲染），这里只给壳。
const floatingViewerMock = { FloatingDocumentViewer: 'MockFloatingDocumentViewer' };
const press = (h, action) => {
  const button = h.button(`${action} ${deliverable.name}`);
  assert.ok(button, action);
  assert.equal(button.props.accessibilityRole, 'button');
  button.props.onPress();
};
const afterAction = () => new Promise((resolve) => setImmediate(resolve));

test('Office delivery card uses each theme and only acts on a user press', async () => {
  const calls = [];
  let resolveSave;
  const h = componentHarness(cardSource, 'AgentDeliverableCard', {
    deliverable,
    onPreview: (file) => calls.push(['preview', file]),
  }, {
    './DocumentViewer': documentViewerMock,
    './FloatingDocumentViewer': floatingViewerMock,
    '../core/tapPoint': { noteTapPoint: () => {} },
    '../core/agent': { agentClient: {
      saveWorkspaceDocument: (path) => {
        calls.push(['save', path]);
        return new Promise((resolve) => { resolveSave = resolve; });
      },
      shareWorkspaceDocument: async (path) => { calls.push(['share', path]); },
      openWorkspaceDocument: async (path) => {
        calls.push(['open', path]);
        throw '未安装查看应用';
      },
    } },
  });

  for (const colors of [palettes.lightPalette, palettes.warmPalette, palettes.darkPalette]) {
    h.theme.colors = colors;
    h.render();
    assert.ok(h.find((node) => node.props.style?.backgroundColor === colors.bgRaised));
    assert.match(h.text(), /Excel[\s\S]*预算\.xlsx[\s\S]*2(?:\.0)?\s*KB[\s\S]*2 个工作表 · 3 行数据/);
  }
  assert.deepEqual(calls, []);
  press(h, '预览');
  press(h, '保存到手机');
  h.render();
  assert.match(h.text(), /正在保存/);
  assert.equal(h.button(`保存到手机 ${deliverable.name}`).props.disabled, true);
  resolveSave({ name: '预算.xlsx', location: 'Download/Rurea', uri: 'content://downloads/42' });
  await afterAction();
  h.render();
  assert.match(h.text(), /已保存 预算\.xlsx · Download\/Rurea/);

  press(h, '分享');
  await afterAction();
  h.render();
  assert.match(h.text(), /已打开系统分享面板/);
  press(h, '其他应用打开');
  await afterAction();
  h.render();
  assert.match(h.text(), /打开失败：未安装查看应用/);
  assert.deepEqual(calls, [
    ['preview', deliverable], ['save', deliverable.relativePath],
    ['share', deliverable.relativePath], ['open', deliverable.relativePath],
  ]);
});

test('R26.3: built-in document previews go through the shared floating viewer host', async () => {
  // 产出卡不再自带全屏查看器：docx / xlsx 统一由 App 根部的悬浮光晕查看器 + 小书架宿主渲染，
  // 这里断言它不会自己再挂一个 Modal（否则会同时出现两个查看器）。
  const document = { ...deliverable, relativePath: 'reports/总结.docx', name: '总结.docx', kind: 'docx' };
  const h = componentHarness(cardSource, 'AgentDeliverablePreview', { deliverable: document, onClose() {} }, {
    './DocumentViewer': documentViewerMock,
    './FloatingDocumentViewer': floatingViewerMock,
    '../core/tapPoint': { noteTapPoint: () => {} },
    '../core/agent': { agentClient: { readWorkspaceDocument: async () => 'UEsDBA==' } },
  });
  assert.equal(h.find((node) => node.type === 'MockFloatingDocumentViewer'), undefined);
  assert.equal(h.find((node) => node.type === 'MockDocumentViewer'), undefined);

  // 聊天页点「预览」时，字节读取交给同一个受控工作区读取器。
  const chat = readFileSync(new URL('../src/screens/AgentButlerScreen.tsx', import.meta.url), 'utf8');
  assert.match(chat, /openDocument\(workspaceDocument\(deliverable.name, deliverable.relativePath\)\)/);
  const calls = [];
  const card = componentHarness(cardSource, 'AgentDeliverableCard', { deliverable: document }, {
    '../core/useDocumentViewer': { workspaceDocument: (name, uri) => ({ name, uri }), openDocument: entry => calls.push(entry) },
  });
  card.button('预览 ' + document.name).props.onPress({ nativeEvent: { pageX: 50, pageY: 300 } });
  assert.deepEqual(calls, [{ name: document.name, uri: document.relativePath }]);
});

test('Registered HTML cards pass the exact library path to the in-app browser', () => {
  const file = { ...deliverable, name: 'report-75jdsh.html', kind: 'file', relativePath: '@library/public/first/report-75jdsh.html' };
  const calls = [];
  const overrides = {
    '../nav/NavHost': { useOptionalNav: () => ({ push: (route, params) => calls.push([route, params.artifactPath]) }) },
    '../core/localConfiguration': { localConfiguration: { preview: () => assert.fail('HTML fell back to text preview') } },
  };
  const chat = componentHarness(cardSource, 'AgentDeliverableCard', {
    deliverable: file,
    onPreview: (output) => calls.push(['chat', output.relativePath]),
  }, overrides);
  chat.button('预览 ' + file.name).props.onPress();
  const oldLibrary = componentHarness(cardSource, 'AgentDeliverableCard', { deliverable: file }, overrides);
  oldLibrary.button('预览 ' + file.name).props.onPress();
  assert.deepEqual(calls, [['chat', file.relativePath], ['Browser', file.relativePath]]);
});

test('Download storage permission is requested only on Android API 26–28 saves', async () => {
  const path = deliverable.relativePath;
  const calls = [];
  const platform = { OS: 'android', Version: 28 };
  let permission = 'denied';
  const saved = { name: deliverable.name, location: 'Download/Rurea', uri: 'content://downloads/1' };
  const { agentClient } = loadSource('core/agent.ts', { 'react-native': {
    Platform: platform,
    PermissionsAndroid: {
      PERMISSIONS: { WRITE_EXTERNAL_STORAGE: 'storage' },
      RESULTS: { GRANTED: 'granted' },
      request: async (name) => { calls.push(name); return permission; },
    },
    NativeModules: { OutpostAgent: {
      saveWorkspaceDocument: async (relativePath) => { calls.push(relativePath); return JSON.stringify(saved); },
    } },
  } });
  await assert.rejects(agentClient.saveWorkspaceDocument(path), /存储权限/);
  assert.deepEqual(calls.splice(0), ['storage']);
  permission = 'granted';
  assert.equal((await agentClient.saveWorkspaceDocument(path)).location, saved.location);
  assert.deepEqual(calls.splice(0), ['storage', path]);
  platform.Version = 29;
  assert.equal((await agentClient.saveWorkspaceDocument(path)).uri, saved.uri);
  assert.deepEqual(calls, [path]);
});

test('A live delivery stays visible until its own final reply is persisted', () => {
  const { applyStreamEvent, resolveStreamingBubble } = loadSource('core/agentStream.ts');
  const { reconcileAgentThread } = loadSource('core/agentScreenRefresh.ts');
  const snapshot = { runId: 'run-report', phase: 'running', step: 2, streamText: null };
  const event = { ...snapshot, deliverables: [deliverable] };
  const running = applyStreamEvent(snapshot, event);
  const view = (state, thread) => resolveStreamingBubble({
    snapshot: state, thread, backgroundPermissionMissing: false,
  });
  assert.equal(view(running, []).deliverables[0], deliverable);

  const final = { ...running, phase: 'completed', text: '已生成预算。' };
  const previousReply = { role: 'assistant', runId: 'another-run', text: final.text, at: 10, deliverables: [deliverable] };
  assert.equal(view(final, [previousReply]).deliverables[0], deliverable);
  const savedReply = { ...previousReply, runId: snapshot.runId };
  assert.equal(view(final, [savedReply]).deliverables, undefined);
  const withoutDelivery = [{ ...savedReply, deliverables: undefined }];
  assert.equal(reconcileAgentThread(withoutDelivery, [savedReply])[0], savedReply);
  const withDelivery = [savedReply];
  assert.equal(reconcileAgentThread(withDelivery, [{ ...savedReply, deliverables: [{ ...deliverable }] }]), withDelivery);

  const next = applyStreamEvent(final, { ...snapshot, runId: 'run-next', phase: 'queued', deliverables: [] });
  assert.equal(view(next, [savedReply]).deliverables, undefined);
});

test('Agent screens and components keep document delivery independent of application context', () => {
  function checkDirectory(url) {
    for (const entry of readdirSync(url, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        checkDirectory(new URL(`${entry.name}/`, url));
      } else if (entry.isFile() && (/^Agent.*\.tsx?$/.test(entry.name) || /^(?:DocumentViewerHost|FloatingDocumentViewer|DocumentPreviewContent)\.tsx$/.test(entry.name))) {
        const code = readFileSync(new URL(entry.name, url), 'utf8');
        assert.doesNotMatch(code, /\buseApp\s*\(|\bimport\s+[^;]*\b(?:useApp|AppContext)\b/, entry.name);
      }
    }
  }
  checkDirectory(new URL('../src/', import.meta.url));
});

test('Library opens the remaining ordered rows without a drag and cancels stale frames', async () => {
  const original = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame];
  const frames = new Map();
  let serial = 0;
  let ready = false;
  globalThis.requestAnimationFrame = callback => { frames.set(++serial, callback); return serial; };
  globalThis.cancelAnimationFrame = token => frames.delete(token);
  const tick = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => callback());
  };
  const rows = Array.from({length: 32}, (_, index) => ({relativePath: 'public/' + index}));
  try {
    const library = componentHarness('components/BuddyFileLibrary.tsx', 'BuddyFileLibrary', {
      active: true, files: [], directory: null, onOwner() {},
    }, {
      '../core/agent': {agentClient: {
        sessions: async () => ({sessions: [{id: 'other', buddyId: 'other'}]}),
        scopedOutputs: async () => rows,
      }},
      'react-native-safe-area-context': {useSafeAreaInsets: () => ({bottom: 0})},
      '../nav/NavigationPane': {useNavigationInput: () => () => ready},
      './AgentDeliverableCard': {LibraryOutputCard: 'Card'},
      './OpticalCapsule': {OpticalCapsule: 'Capsule'},
    });
    library.effects[0]();
    await afterAction();
    library.render();
    library.effects[1]();
    await afterAction();
    const first = library.render().props;
    assert.equal(first.initialNumToRender, 4);
    assert.equal(first.maxToRenderPerBatch, 1);
    assert.equal(first.data[0].output, rows[0]);
    const cancel = library.effects[2]();
    tick();
    cancel();
    assert.equal(frames.size, 0);
    const viewport = library.render().props.data;
    assert.ok(viewport.length > first.initialNumToRender && viewport.length < rows.length);
    const cancelRetry = library.effects[2]();
    tick();
    assert.equal(frames.size, 1);
    cancelRetry();
    assert.equal(frames.size, 0);
    library.effects[2]();
    ready = true;
    tick();
    const all = library.render().props.data;
    assert.equal(all.length, 33);
    rows.forEach((row, index) => assert.equal(all[index].output, row));
    assert.ok(all.at(-1).directory);
  } finally {
    [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = original;
  }
});
