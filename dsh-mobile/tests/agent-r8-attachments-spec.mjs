import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const rootUrl = new URL('../', import.meta.url);
const readSrc = (rel) => fs.readFileSync(new URL(rel, rootUrl), 'utf8');

const tokens = loadSource('design/tokens.ts');
const { docKindOf, canPreviewInside } = loadSource('core/docx.ts');
const { classifyAgentFailure, hasRunSideEffects } = loadSource('core/agentRecovery.ts');
const { AGENT_TOOL_META, describeAgentTool, summarizeApprovalAction } = loadSource('core/agentUi.ts');
const { isScreenControlToolName } = loadSource('core/agentPip.ts');

const PALETTES = [
  ['light', tokens.lightPalette],
  ['warm', tokens.warmPalette],
  ['dark', tokens.darkPalette],
];

function createSheetMocks({ pickedImages = [], pickedFiles = [] } = {}) {
  return {
    'react-native-camera-kit': {
      Camera: 'Camera',
      CameraType: { Back: 'back', Front: 'front' },
    },
    'react-native-safe-area-context': {
      useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }),
    },
    './MotionModal': {
      MotionModal: ({ visible, children }) =>
        visible ? { type: 'Modal', props: {}, children } : null,
    },
    '../core/picker': {
      pickAttachments: async (mode) => (mode === 'images' ? pickedImages : pickedFiles),
    },
  };
}

function createAttachmentViewMocks() {
  return {
    './ImageViewer': {
      ImageViewer: ({ visible, initialIndex, images }) =>
        visible
          ? {
              type: 'MockImageViewer',
              props: { initialIndex, count: images.length },
              children: [],
            }
          : null,
    },
    // R26.3：文档卡不再自带全屏查看器，改为调用 App 根部宿主的悬浮光晕查看器。
    '../core/useDocumentViewer': {
      openDocument: (entry) => {
        globalThis.__r8OpenedDocument = entry;
      },
    },
    './AgentPdfViewerModal': {
      AgentPdfViewerModal: ({ visible, file }) =>
        visible
          ? {
              type: 'MockPdfViewer',
              props: { name: file?.name, localPath: file?.localPath, pageCount: file?.pageCount },
              children: [],
            }
          : null,
    },
    '../core/docx': { docKindOf, canPreviewInside },
    '../core/picker': {
      formatBytes: (bytes) => (bytes ? `${Math.round(bytes / 1024)} KB` : ''),
    },
  };
}

test('R8 AgentAttachmentSheet renders picker options across palettes and forwards picked items', async () => {
  const pickedBatches = [];
  let closeCount = 0;

  for (const [name, palette] of PALETTES) {
    const h = componentHarness(
      'components/AgentAttachmentSheet.tsx',
      'AgentAttachmentSheet',
      {
        visible: true,
        onClose: () => {
          closeCount += 1;
        },
        onPicked: (items) => pickedBatches.push(items),
      },
      {
        ...createSheetMocks({
          pickedImages: [
            { uri: 'content://media/1', name: 'shot.png', size: 4096, mime: 'image/png' },
          ],
          pickedFiles: [
            {
              uri: 'content://docs/2',
              name: 'spec.docx',
              size: 8192,
              mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            },
          ],
        }),
        '../design/theme': { useTheme: () => ({ ...tokens, colors: palette }) },
      },
    );

    const text = h.text();
    assert.ok(text.includes('添加图片或文档'), `${name} theme missing sheet title`);
    assert.ok(text.includes('相册图片'), `${name} theme missing gallery option`);
    assert.ok(text.includes('拍照上传'), `${name} theme missing camera option`);
    assert.ok(text.includes('本地文件与文档'), `${name} theme missing files option`);
    assert.ok(text.includes('uploads/'), `${name} theme missing workspace hint`);
    assert.ok(h.button('从相册选择图片'), `${name} theme missing gallery button`);
    assert.ok(h.button('拍照上传'), `${name} theme missing camera button`);
    assert.ok(h.button('选择本地文件与文档'), `${name} theme missing files button`);
  }

  const actionHarness = componentHarness(
    'components/AgentAttachmentSheet.tsx',
    'AgentAttachmentSheet',
    {
      visible: true,
      onClose: () => {
        closeCount += 1;
      },
      onPicked: (items) => pickedBatches.push(items),
    },
    createSheetMocks({
      pickedImages: [
        { uri: 'content://media/1', name: 'shot.png', size: 4096, mime: 'image/png' },
      ],
      pickedFiles: [
        { uri: 'content://docs/2', name: 'notes.md', size: 1024, mime: 'text/markdown' },
        { uri: 'content://docs/3', name: 'diagram.webp', size: 2048, mime: 'image/webp' },
        { uri: 'content://docs/4', name: 'clip.mp4', size: 4096, mime: 'video/mp4' },
      ],
    }),
  );

  actionHarness.button('从相册选择图片').props.onPress();
  await new Promise((resolve) => setTimeout(resolve, 0));
  actionHarness.render();
  actionHarness.button('选择本地文件与文档').props.onPress();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(pickedBatches.length, 2);
  assert.equal(pickedBatches[0][0].kind, 'image');
  assert.equal(pickedBatches[0][0].name, 'shot.png');
  assert.equal(pickedBatches[1][0].kind, 'file');
  assert.equal(pickedBatches[1][1].kind, 'image');
  assert.deepEqual({ ...pickedBatches[1][2] }, {
    uri: 'content://docs/4', name: 'clip.mp4', size: 4096, mime: 'video/mp4', kind: 'file',
  });
  assert.equal(closeCount, 2);
});

test('MP4 from the Android share inbox retains the file kind and video MIME type', () => {
  const { parseSharedMessages } = loadSource('core/shareIntake.ts', {
    'react-native': { NativeModules: {}, Platform: { OS: 'android' } },
  });
  const clip = { kind: 'file', uri: 'file:///data/user/0/rurea/cache/share/clip.mp4', name: 'clip.mp4', mime: 'video/mp4', size: 4096 };
  const [message] = parseSharedMessages(JSON.stringify([{
    id: 'a13b3c64-ca99-4c16-bab1-ea8836f8dcab', text: '', receivedAt: 1500, files: [clip], skipped: [],
  }]));
  assert.deepEqual({ ...message.files[0] }, clip);
  assert.equal(isScreenControlToolName('phone_wait_for'), true);
  assert.equal(isScreenControlToolName('phone_gesture'), true);
  const receipt = toolName => [{ type: 'tool_finished', status: 'OK', toolName }];
  assert.equal(hasRunSideEffects(receipt('phone_wait_for')), false);
  assert.equal(hasRunSideEffects(receipt('phone_gesture')), true);
});

test('R8 AgentMessageAttachments renders single image, multi-image grid, PDF/DOCX cards and opens viewers', () => {
  const mixedAttachments = [
    {
      id: 'img-1',
      kind: 'image',
      name: 'ui.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 24576,
      localPath: '/data/att/ui.jpg',
      uri: 'file:///data/att/ui.jpg',
      width: 1080,
      height: 1920,
    },
    {
      id: 'img-2',
      kind: 'image',
      name: 'err.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 18432,
      localPath: '/data/att/err.jpg',
      uri: 'file:///data/att/err.jpg',
      width: 1200,
      height: 800,
    },
    {
      id: 'pdf-1',
      kind: 'file',
      name: 'architecture.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 524288,
      localPath: '/data/att/architecture.pdf',
      uri: 'file:///data/att/architecture.pdf',
      pageCount: 12,
    },
    {
      id: 'doc-1',
      kind: 'file',
      name: 'plan.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 32768,
      localPath: '/data/att/plan.docx',
      uri: 'file:///data/att/plan.docx',
    },
    {
      id: 'bin-1',
      kind: 'file',
      name: 'dump.bin',
      mimeType: 'application/octet-stream',
      sizeBytes: 65536,
      localPath: '/data/att/dump.bin',
      uri: 'file:///data/att/dump.bin',
      workspacePath: 'uploads/dump.bin',
    },
  ];

  for (const [name, palette] of PALETTES) {
    const h = componentHarness(
      'components/AgentMessageAttachments.tsx',
      'AgentMessageAttachments',
      { attachments: mixedAttachments },
      {
        ...createAttachmentViewMocks(),
        '../design/theme': { useTheme: () => ({ ...tokens, colors: palette }) },
      },
    );

    assert.ok(h.button('查看第 1 张图片 ui.jpg'), `${name} missing first grid image button`);
    assert.ok(h.button('查看第 2 张图片 err.jpg'), `${name} missing second grid image button`);
    assert.ok(h.button('打开文件 architecture.pdf'), `${name} missing pdf card button`);
    assert.ok(h.button('打开文件 plan.docx'), `${name} missing docx card button`);
    const text = h.text();
    assert.ok(text.includes('共 12 页 · 点击预览'), `${name} missing PDF page summary`);
    assert.ok(text.includes('已存工作区'), `${name} missing binary workspace notice`);
  }

  const singleH = componentHarness(
    'components/AgentMessageAttachments.tsx',
    'AgentMessageAttachments',
    { attachments: [mixedAttachments[0]] },
    createAttachmentViewMocks(),
  );
  assert.ok(singleH.button('查看图片 ui.jpg'));
  singleH.button('查看图片 ui.jpg').props.onPress();
  singleH.render();
  const imgViewer = singleH.find((node) => node.type === 'MockImageViewer');
  assert.ok(imgViewer);
  assert.equal(imgViewer.props.initialIndex, 0);
  assert.equal(imgViewer.props.count, 1);

  const multiH = componentHarness(
    'components/AgentMessageAttachments.tsx',
    'AgentMessageAttachments',
    { attachments: mixedAttachments },
    createAttachmentViewMocks(),
  );
  multiH.button('打开文件 architecture.pdf').props.onPress();
  multiH.render();
  const pdfViewer = multiH.find((node) => node.type === 'MockPdfViewer');
  assert.ok(pdfViewer);
  assert.equal(pdfViewer.props.name, 'architecture.pdf');
  assert.equal(pdfViewer.props.pageCount, 12);

  // R26.3：点文档附件卡 → 通过共享入口发起打开（悬浮查看器由 App 根部宿主渲染）。
  globalThis.__r8OpenedDocument = undefined;
  multiH.button('打开文件 plan.docx').props.onPress();
  multiH.render();
  const opened = globalThis.__r8OpenedDocument;
  assert.ok(opened, 'docx card must open the shared floating viewer');
  assert.equal(opened.name, 'plan.docx');
  assert.equal(opened.uri, mixedAttachments.find((a) => a.name === 'plan.docx').uri);
});

test('R8 AgentPdfViewerModal renders metadata header across palettes', () => {
  for (const [name, palette] of PALETTES) {
    const h = componentHarness(
      'components/AgentPdfViewerModal.tsx',
      'AgentPdfViewerModal',
      {
        visible: true,
        onClose: () => {},
        file: {
          name: 'design.pdf',
          localPath: '/data/att/design.pdf',
          pageCount: 4,
        },
      },
      {
        'react-native-safe-area-context': {
          useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }),
        },
        './MotionModal': {
          MotionModal: ({ visible, children }) =>
            visible ? { type: 'Modal', props: {}, children } : null,
        },
        './ImageViewer': { ImageViewer: () => null },
        '../core/agent': {
          agentClient: {
            renderPdfPages: async () => ({ pageCount: 4, pages: [] }),
          },
        },
        '../design/theme': { useTheme: () => ({ ...tokens, colors: palette }) },
      },
    );
    const text = h.text();
    assert.ok(text.includes('design.pdf'), `${name} PDF viewer missing title`);
    assert.ok(h.button('关闭 PDF 预览'), `${name} PDF viewer missing close button`);
  }
});

test('R8 classifyAgentFailure flags vision-unsupported HTTP 400 and docx supports source files', () => {
  const visionPlan = classifyAgentFailure({
    raw: 'Cloud HTTP 400: invalid_request_error: image_url is not supported by this model',
    code: 'RUN_FAILED',
    hasSideEffects: false,
  });
  assert.equal(visionPlan.category, 'model_config');
  assert.equal(visionPlan.title, '当前模型不支持图片视觉识别');
  assert.equal(visionPlan.actions[0].id, 'open_settings');
  assert.equal(visionPlan.actions[0].label, '切换视觉模型');

  const generic400 = classifyAgentFailure({
    raw: 'Cloud HTTP 400: max_tokens must be positive',
    code: 'RUN_FAILED',
    hasSideEffects: false,
  });
  assert.notEqual(generic400.title, '当前模型不支持图片视觉识别');

  assert.equal(docKindOf('MainActivity.kt'), 'text');
  assert.equal(docKindOf('build.gradle'), 'text');
  assert.equal(canPreviewInside('MainActivity.kt'), true);
  assert.equal(canPreviewInside('report.pdf'), false);
});

test('R8 Kotlin, Native Bridge, RN integration and Rurea isolation invariants hold', () => {
  const contracts = readSrc('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/Contracts.kt');
  const toolsKt = readSrc('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/Tools.kt');
  const loopKt = readSrc('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/AgentLoop.kt');
  const recoveryPolicyKt = readSrc('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ToolRecoveryPolicy.kt');
  const cloudModel = readSrc('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/CloudModel.kt');
  const compactor = readSrc('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ContextCompactor.kt');
  const attachmentStore = readSrc('android/app/src/main/java/com/dshpocket/agent/AgentAttachmentStore.kt');
  const threadStore = readSrc('android/app/src/main/java/com/dshpocket/agent/AgentThreadStore.kt');
  const runtime = readSrc('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  const module = readSrc('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  const phoneTools = readSrc('android/app/src/main/java/com/dshpocket/agent/PhoneTools.kt');
  const bgDisplay = readSrc('android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayController.kt');
  const a11yXml = readSrc('android/app/src/main/res/xml/outpost_accessibility_service.xml');
  const overlayKt = readSrc('android/app/src/main/java/com/dshpocket/agent/AgentOverlayController.kt');
  const butlerScreen = [
    'src/screens/AgentButlerScreen.tsx',
    'src/screens/AgentButlerComposer.tsx',
    'src/screens/AgentButlerOverlays.tsx',
    'src/screens/useAgentButlerIntake.ts',
  ].map(readSrc).join('\n');
  const sheetSrc = readSrc('src/components/AgentAttachmentSheet.tsx');
  const pdfSrc = readSrc('src/components/AgentPdfViewerModal.tsx');
  const msgAttSrc = readSrc('src/components/AgentMessageAttachments.tsx');
  const historySrc = readSrc('src/components/AgentThreadMessageRow.tsx');

  assert.match(contracts, /data class ModelImagePart/);
  assert.match(contracts, /val goalImages: List<ModelImagePart>/);
  assert.match(toolsKt, /fun interface WorkspaceRichReader/);
  assert.match(recoveryPolicyKt, /fun isVisionUnsupportedModelFailure/);
  assert.match(loopKt, /MAX_IMAGES_PER_TOOL_RESULT = 4/);
  assert.match(cloudModel, /image_url/);
  assert.match(cloudModel, /input_image/);
  assert.match(cloudModel, /"base64"/);
  assert.match(cloudModel, /inlineData/);
  assert.match(compactor, /image_prune/);
  assert.match(compactor, /tool_image_age/);

  assert.match(attachmentStore, /PdfRenderer/);
  assert.match(attachmentStore, /ExifInterface/);
  assert.match(attachmentStore, /MAX_ATTACHMENTS_PER_MESSAGE = 6/);
  assert.match(attachmentStore, /fun workspaceRichReader/);
  assert.match(threadStore, /attachments/);
  assert.match(runtime, /startCloudWithAttachments/);
  assert.match(runtime, /workspaceRichReader\(\)/);
  assert.match(runtime, /"phone_screenshot"/);
  assert.match(module, /stageAgentAttachments/);
  assert.match(module, /removeStagedAgentAttachment/);
  assert.match(module, /renderAgentPdfPages/);
  assert.match(phoneTools, /class PhoneScreenshotTool[\s\S]*override val risk = ToolRisk\.READ/);
  assert.match(bgDisplay, /fun captureScreenshotJpeg/);
  assert.match(a11yXml, /android:canTakeScreenshot="true"/);
  assert.match(overlayKt, /"phone_screenshot" ->/);

  assert.equal(AGENT_TOOL_META.phone_screenshot.title, '截取当前屏幕');
  assert.equal(describeAgentTool('phone_screenshot').title, '截取当前屏幕');
  assert.equal(isScreenControlToolName('phone_screenshot'), true);
  assert.equal(AGENT_TOOL_META.phone_tap_xy.title, '坐标点击屏幕');
  assert.equal(isScreenControlToolName('phone_tap_xy'), true);
  assert.equal(
    hasRunSideEffects([{ seq: 1, type: 'tool_finished', toolName: 'phone_screenshot', status: 'OK', detail: 'ok', at: 1 }]),
    false,
  );
  assert.equal(
    hasRunSideEffects([{ seq: 1, type: 'tool_finished', toolName: 'phone_tap_xy', status: 'OK', detail: 'TAPPED_XY', at: 1 }]),
    true,
  );
  const xySummary = summarizeApprovalAction({
    toolName: 'phone_tap_xy',
    risk: 'phone',
    arguments: { x: 288, y: 640, reason: '点击画布按钮' },
  });
  assert.equal(xySummary.headline, '坐标点击屏幕 · (288, 640) · 点击画布按钮');

  assert.match(butlerScreen, /attachmentsEnabled/);
  assert.match(butlerScreen, /AgentAttachmentSheet/);
  assert.match(historySrc, /AgentMessageAttachments/);
  assert.match(butlerScreen, /listSharedMessages/);

  for (const [label, src] of [
    ['AgentButlerScreen.tsx', butlerScreen],
    ['AgentAttachmentSheet.tsx', sheetSrc],
    ['AgentPdfViewerModal.tsx', pdfSrc],
    ['AgentMessageAttachments.tsx', msgAttSrc],
    ['AgentThreadMessageRow.tsx', historySrc],
  ]) {
    assert.ok(!/\buseApp\b/.test(src), `${label} must stay isolated from AppContext (useApp)`);
    assert.ok(!/context\/AppContext/.test(src), `${label} must not import AppContext`);
  }
});
