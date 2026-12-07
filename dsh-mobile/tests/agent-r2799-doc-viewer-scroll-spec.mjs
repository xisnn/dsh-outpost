import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  BoundedDocumentCache,
  DEFAULT_LAYOUT_ASPECT_RATIO,
  MAX_LAYOUT_ASPECT_RATIO,
  MIN_LAYOUT_ASPECT_RATIO,
  MultiPageLayoutLoader,
  resolveCurrentVisiblePage,
  resolvePageAspectRatio,
} from '../src/core/documentLayoutPreview.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('1. FloatingDocumentViewer removes gesture-stealing outer responder and configures nestedScrollEnabled + flex:1 across all ScrollViews', () => {
  const viewer = read('src/components/FloatingDocumentViewer.tsx');
  const previewContent = read('src/components/DocumentPreviewContent.tsx');
  const fullscreenViewer = read('src/components/DocumentViewer.tsx');

  // Outer card must NOT claim responder on touch start (breaks Android ScrollView inside Modal)
  assert.doesNotMatch(viewer, /onStartShouldSetResponder/);
  assert.doesNotMatch(viewer, /onMoveShouldSetResponder/);

  // Sibling background shield inside card prevents tap fall-through to scrim without intercepting ScrollViews
  assert.match(viewer, /<RNPressable\s+style=\{StyleSheet\.absoluteFill\}\s+onPress=\{\(\) => \{\}\}\s+accessible=\{false\}\s*\/>/);

  // Every ScrollView in FloatingDocumentViewer (layout / md / text / docx) must have style={styles.scroll}, nestedScrollEnabled, showsVerticalScrollIndicator
  const floatingScrolls = [...viewer.matchAll(/<ScrollView\b([\s\S]*?)>/g)].map((m) => m[1]);
  assert.equal(floatingScrolls.length, 4, 'FloatingDocumentViewer should have 4 vertical ScrollViews (layout/md/text/docx)');
  for (const props of floatingScrolls) {
    assert.match(props, /style=\{styles\.scroll\}/);
    assert.match(props, /\bnestedScrollEnabled\b/);
    assert.match(props, /\bshowsVerticalScrollIndicator\b/);
  }
  assert.match(viewer, /scroll:\s*\{\s*flex:\s*1\s*\}/);

  // SheetView in DocumentPreviewContent has nestedScrollEnabled and flex:1 on both horizontal and vertical table scrolls
  const sheetScrolls = [...previewContent.matchAll(/<ScrollView\b([\s\S]*?)>/g)].map((m) => m[1]);
  assert.equal(sheetScrolls.length, 3, 'SheetView should have 3 ScrollViews (tabs, horizontal table, vertical table)');
  for (const props of sheetScrolls) {
    assert.match(props, /\bnestedScrollEnabled\b/);
  }
  assert.match(previewContent, /sheetScroll:\s*\{\s*flex:\s*1\s*\}/);
  assert.equal(sheetScrolls.filter((p) => /style=\{styles\.sheetScroll\}/.test(p)).length, 2);

  // Fullscreen DocumentViewer also equips all ScrollViews with flex:1 + nestedScrollEnabled + showsVerticalScrollIndicator
  const fullScrolls = [...fullscreenViewer.matchAll(/<ScrollView\b([\s\S]*?)>/g)].map((m) => m[1]);
  assert.equal(fullScrolls.length, 3, 'DocumentViewer should have 3 ScrollViews (md/text/docx)');
  for (const props of fullScrolls) {
    assert.match(props, /style=\{styles\.scroll\}/);
    assert.match(props, /\bnestedScrollEnabled\b/);
    assert.match(props, /\bshowsVerticalScrollIndicator\b/);
  }
});

test('2. FloatingDocumentViewer replaces legacy single-page layout UI & debug text with continuous multi-page scroll and HIG segmented toggle', () => {
  const viewer = read('src/components/FloatingDocumentViewer.tsx');

  // Legacy debug copy and prev/next pagination controls are completely removed
  assert.doesNotMatch(viewer, /排版自检通过/);
  assert.doesNotMatch(viewer, /非空白像素/);
  assert.doesNotMatch(viewer, /上一页/);
  assert.doesNotMatch(viewer, /下一页/);

  // Segmented toggle only appears when readLayout && (docx || sheet), uses HIG pill styles with >=36dp hit target
  assert.match(viewer, /canSwitchLayoutMode = Boolean\(readLayout && \(kind === 'docx' \|\| kind === 'sheet'\)\)/);
  assert.match(viewer, /label:\s*'排版'/);
  assert.match(viewer, /label:\s*'正文'/);
  assert.match(viewer, /accessibilityRole="tab"/);
  const segMatch = /modeSegment:\s*\{([\s\S]*?)\},/.exec(viewer);
  assert.ok(segMatch, 'modeSegment style must exist');
  const minHeight = Number(/minHeight:\s*(\d+)/.exec(segMatch[1])?.[1]);
  assert.ok(minHeight >= 36, `modeSegment minHeight ${minHeight} must be >= 36dp`);

  // Continuous multi-page scroll adapts aspect ratio on Image onLoad and uses floating non-blocking page pill
  assert.match(viewer, /DEFAULT_LAYOUT_ASPECT_RATIO/);
  assert.match(viewer, /recordPageAspectRatio/);
  assert.match(viewer, /pointerEvents="none"\s+style=\{\[styles\.pageFloatingPill/);
});

test('3. resolvePageAspectRatio uses A4 portrait fallback and clamps valid aspect ratios safely', () => {
  assert.ok(Math.abs(DEFAULT_LAYOUT_ASPECT_RATIO - 1 / 1.414) < 1e-6);
  assert.equal(resolvePageAspectRatio(undefined, undefined), DEFAULT_LAYOUT_ASPECT_RATIO);
  assert.equal(resolvePageAspectRatio(0, 100), DEFAULT_LAYOUT_ASPECT_RATIO);
  assert.equal(resolvePageAspectRatio(100, -5), DEFAULT_LAYOUT_ASPECT_RATIO);
  assert.equal(resolvePageAspectRatio(Number.NaN, 100), DEFAULT_LAYOUT_ASPECT_RATIO);

  // Portrait A4 (~0.707) and 16:9 landscape (~1.778)
  assert.ok(Math.abs(resolvePageAspectRatio(680, 960) - 680 / 960) < 1e-6);
  assert.ok(Math.abs(resolvePageAspectRatio(960, 540) - 16 / 9) < 1e-6);

  // Extreme aspect ratios are safely clamped
  assert.equal(resolvePageAspectRatio(100, 1000), MIN_LAYOUT_ASPECT_RATIO);
  assert.equal(resolvePageAspectRatio(2000, 100), MAX_LAYOUT_ASPECT_RATIO);
});

test('4. MultiPageLayoutLoader renders page 1 immediately and sequentially loads remaining pages with cache reuse', async () => {
  const calls = [];
  const gates = new Map();
  const readLayout = (page) => {
    calls.push(page);
    const d = deferred();
    gates.set(page, d);
    return d.promise;
  };

  const cache = new BoundedDocumentCache(4);
  const snapshots = [];
  const loader = new MultiPageLayoutLoader({
    fileKey: 'docs/report.docx',
    readLayout,
    cache,
    onChange: (s) => snapshots.push(s),
  });

  const run = loader.start();
  assert.deepEqual(calls, [1], 'must request page 1 first');

  // Resolve page 1 of a 3-page doc -> immediately ready with slots 2 & 3 created
  gates.get(1).resolve({ pages: 3, ink: 900, image: 'data:image/jpeg;base64,PAGE1' });
  await new Promise((r) => setImmediate(r));

  const afterFirst = loader.getState();
  assert.equal(afterFirst.status, 'ready');
  assert.equal(afterFirst.totalPages, 3);
  assert.equal(afterFirst.pages[0].status, 'ready');
  assert.equal(afterFirst.pages[0].image, 'data:image/jpeg;base64,PAGE1');
  assert.equal(afterFirst.pages[1].status, 'loading');
  assert.equal(afterFirst.pages[2].status, 'idle');
  assert.deepEqual(calls, [1, 2], 'must load remaining pages sequentially, not all in parallel');

  gates.get(2).resolve({ pages: 3, ink: 800, image: 'data:image/jpeg;base64,PAGE2' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [1, 2, 3]);

  gates.get(3).resolve({ pages: 3, ink: 700, image: 'data:image/jpeg;base64,PAGE3' });
  await run;

  const done = loader.getState();
  assert.deepEqual(done.pages.map((p) => p.status), ['ready', 'ready', 'ready']);
  loader.recordPageAspectRatio(1, 680, 960);

  // Reopening same document (or switching back from text mode) reuses cache with zero extra readLayout calls
  const reopenCalls = [];
  const reopenedSnapshots = [];
  const loader2 = new MultiPageLayoutLoader({
    fileKey: 'docs/report.docx',
    readLayout: async (p) => {
      reopenCalls.push(p);
      return { pages: 3, ink: 10, image: `p${p}` };
    },
    cache,
    onChange: (s) => reopenedSnapshots.push(s),
  });
  await loader2.start();
  assert.deepEqual(reopenCalls, [], 'cached document should not re-fetch already-ready pages');
  assert.equal(reopenedSnapshots[0].status, 'ready');
  assert.ok(Math.abs(reopenedSnapshots[0].pages[0].aspectRatio - 680 / 960) < 1e-6);
});

test('5. MultiPageLayoutLoader handles large-document batching, single-page error retry, and cancellation isolation', async () => {
  // 5a. Batching for a 10-page document with batchSize=3
  const loadedOrder = [];
  let failPage2Once = true;
  const loader = new MultiPageLayoutLoader({
    fileKey: 'docs/long.docx',
    batchSize: 3,
    prefetchAhead: 1,
    readLayout: async (page) => {
      loadedOrder.push(page);
      if (page === 2 && failPage2Once) {
        failPage2Once = false;
        throw new Error('临时渲染超时');
      }
      return { pages: 10, ink: 500, image: `img-${page}` };
    },
    onChange: () => {},
  });

  await loader.start();
  assert.deepEqual(loadedOrder, [1, 2, 3], 'initial batch stops at batchSize=3');
  assert.equal(loader.getState().pages[0].status, 'ready');
  assert.equal(loader.getState().pages[1].status, 'error', 'page 2 error must not break page 1 or page 3');
  assert.equal(loader.getState().pages[2].status, 'ready');
  assert.equal(loader.getState().pages[3].status, 'idle', 'pages beyond initial batch remain idle placeholders');

  // Local retry of page 2 only re-fetches page 2
  await loader.retryPage(2);
  assert.deepEqual(loadedOrder, [1, 2, 3, 2]);
  assert.equal(loader.getState().pages[1].status, 'ready');
  assert.equal(loader.getState().pages[1].image, 'img-2');

  // Scrolling to page 3 triggers next batch (visiblePage 3 + ahead 1 > 3 -> target = 3 + 3 = 6)
  loader.extendForVisiblePage(3);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(loadedOrder, [1, 2, 3, 2, 4, 5, 6]);
  assert.equal(loader.getState().pages[5].status, 'ready');
  assert.equal(loader.getState().pages[6].status, 'idle');

  // 5b. Cancellation prevents stale callbacks and cache pollution across file switches
  const cache = new BoundedDocumentCache(2);
  const staleGate = deferred();
  let staleUpdates = 0;
  const loaderA = new MultiPageLayoutLoader({
    fileKey: 'docs/a.docx',
    cache,
    readLayout: () => staleGate.promise,
    onChange: (s) => {
      if (s.status === 'ready') staleUpdates += 1;
    },
  });
  const startA = loaderA.start();
  loaderA.cancel();
  staleGate.resolve({ pages: 2, ink: 100, image: 'stale-a' });
  await startA;
  assert.equal(staleUpdates, 0, 'cancelled loader must not emit ready state');
  assert.equal(cache.get('docs/a.docx'), undefined, 'cancelled loader must not write to cache');

  // Bounded cache LRU eviction
  cache.set('k1', { status: 'ready', totalPages: 1, pages: [] });
  cache.set('k2', { status: 'ready', totalPages: 1, pages: [] });
  cache.get('k1'); // refresh k1
  cache.set('k3', { status: 'ready', totalPages: 1, pages: [] });
  assert.equal(cache.size(), 2);
  assert.ok(cache.get('k1'));
  assert.equal(cache.get('k2'), undefined, 'oldest unused key should be evicted');
});

test('6. resolveCurrentVisiblePage tracks scroll offset accurately across pages', () => {
  const frames = {
    1: { y: 12, height: 500 },
    2: { y: 526, height: 500 },
    3: { y: 1040, height: 500 },
  };
  assert.equal(resolveCurrentVisiblePage({ scrollY: 0, viewportHeight: 600, contentHeight: 1600, pageFrames: frames, totalPages: 3 }), 1);
  assert.equal(resolveCurrentVisiblePage({ scrollY: 450, viewportHeight: 600, contentHeight: 1600, pageFrames: frames, totalPages: 3 }), 2);
  assert.equal(resolveCurrentVisiblePage({ scrollY: 1000, viewportHeight: 600, contentHeight: 1600, pageFrames: frames, totalPages: 3 }), 3);
});

test('7. AgentSidebarDrawer buddy row and live screen banner use stacked styles without flex:1 or marginLeft:14 while keeping session rows intact', () => {
  const drawer = read('src/components/AgentSidebarDrawer.tsx');

  // Buddy row and live screen banner use stackedRowTitle / stackedRowMeta
  assert.match(drawer, /buddyRowText[\s\S]{0,260}styles\.stackedRowTitle[\s\S]{0,260}styles\.stackedRowMeta/);
  assert.match(drawer, /liveScreenBannerText[\s\S]{0,260}styles\.stackedRowTitle[\s\S]{0,260}styles\.stackedRowMeta/);

  // stackedRowTitle has no flex: 1; stackedRowMeta has no marginLeft
  const stackedTitle = /stackedRowTitle:\s*\{([\s\S]*?)\},/.exec(drawer)?.[1] ?? '';
  const stackedMeta = /stackedRowMeta:\s*\{([\s\S]*?)\},/.exec(drawer)?.[1] ?? '';
  assert.ok(stackedTitle.length > 0 && stackedMeta.length > 0);
  assert.doesNotMatch(stackedTitle, /\bflex\s*:/);
  assert.doesNotMatch(stackedMeta, /\bmarginLeft\s*:/);

  // Regular dialogue rows still use sessionTitle (flex: 1) and sessionMeta (marginLeft: 14)
  assert.match(drawer, /sessionTitle:\s*\{[\s\S]*?flex:\s*1/);
  assert.match(drawer, /sessionMeta:\s*\{[\s\S]*?marginLeft:\s*14/);

  // Zero external reference names in touched files
  const forbidden = new RegExp(['open' + 'claw', 'claw' + 'dbot', 'auto' + 'glm'].join('|'), 'i');
  for (const rel of [
    'src/core/documentLayoutPreview.ts',
    'src/components/FloatingDocumentViewer.tsx',
    'src/components/DocumentPreviewContent.tsx',
    'src/components/DocumentViewer.tsx',
    'src/components/AgentSidebarDrawer.tsx',
  ]) {
    assert.doesNotMatch(read(rel), forbidden, `forbidden name in ${rel}`);
  }
});
