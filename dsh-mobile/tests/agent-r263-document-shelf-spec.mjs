/**
 * Rurea R26.3 回归测试：
 * - 悬浮光晕文档查看器：浮卡约 90%×78% 居中、全屏整屏、浮卡四边柔光随品牌联动且全屏自动收起
 * - 「⋯ + ✕」顶栏与菜单：悬浮态 全屏/分享/保存；全屏态 退出全屏/收纳到书架/分享/保存；已在架上不再给「收纳到书架」
 * - 小书架：零收纳零占位、入架去重、只有 ✕ 才移除、同时露出 5 本且第六本起滚动不淘汰
 * - 拖动吸边与记住位置；给顶栏/输入条/键盘/副屏小窗让位
 * - 长按 + 竖向滑选：书脊微弹 + 轻触感 + 气泡切换；抬手落在某本才打开；滑出架子彻底取消；普通触碰容错
 * - 重复打开已收纳文档：不重复入架，从书架那本书的位置展开
 * - 顶栏纯标题 + 悬浮人物头像（默认开启、持久化、可一键关闭）、欢迎页礼让不双头像
 * - 产品瘦身：副屏页移除开发演示按钮、聊天底栏不再常驻息屏说明、新对话四条推荐卡
 * - 系统顶部悬浮状态胶囊：仅退到后台时显示，同步品牌/自定义名，回前台及时隐藏
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

const shelf = loadSource('core/documentShelf.ts');

// ── 浮卡几何与菜单 ────────────────────────────────────────────────────

test('floating card is ~90% wide x 78% high and centered; fullscreen fills the screen', () => {
  const viewport = { width: 412, height: 915 };
  const card = shelf.floatingCardRect(viewport, { top: 24, bottom: 16 });
  assert.equal(card.width, Math.round(412 * 0.9));
  assert.equal(card.height, Math.round(915 * 0.78));
  assert.equal(card.x, Math.round((412 - card.width) / 2));
  assert.ok(card.y >= 24, 'card must not go under the status bar');

  const full = shelf.fullscreenCardRect(viewport);
  assert.equal(`${full.x},${full.y},${full.width},${full.height}`, '0,0,412,915');
});

test('viewer menu: floating has fullscreen/share/save; fullscreen has exit/shelve/share/save', () => {
  const floating = shelf.viewerMenuItems({ fullscreen: false, hasShare: true, hasSave: true, shelved: false });
  assert.equal(floating.map((i) => i.key).join(','), 'fullscreen,share,save');

  const full = shelf.viewerMenuItems({ fullscreen: true, hasShare: true, hasSave: true, shelved: false });
  assert.equal(full.map((i) => i.key).join(','), 'exitFullscreen,shelve,share,save');

  // Already shelved: no duplicate "收纳到书架".
  const shelved = shelf.viewerMenuItems({ fullscreen: true, hasShare: true, hasSave: true, shelved: true });
  assert.equal(shelved.map((i) => i.key).join(','), 'exitFullscreen,share,save');

  // Only actions with a real callback appear.
  const bare = shelf.viewerMenuItems({ fullscreen: false, hasShare: false, hasSave: false, shelved: false });
  assert.equal(bare.map((i) => i.key).join(','), 'fullscreen');
});

test('floating viewer keeps the file-name + "⋯ + ✕" title row and drops the minus sign', () => {
  const src = read('src/components/FloatingDocumentViewer.tsx');
  assert.match(src, /accessibilityLabel="更多文档操作"/);
  assert.match(src, /accessibilityLabel="关闭并从书架移除"/);
  // 悬浮态取消显式减号：点卡片外任意空白处直接折叠收纳，顶栏只有 ⋯ 与 ✕ 两个按钮。
  assert.match(src, /onBackdropPress/);
  assert.match(src, /收纳到书架/);
  assert.doesNotMatch(src, /HideGlyph/);
  // 展开起点来自实际点击位置。
  assert.match(src, /originRect/);
  // 复用现有真实文件类型处理：md / text / docx / sheet 四条加载路径都在。
  assert.match(src, /readDocumentPreview\(kind, fsPath, readBytes/);
  const preview = read('src/core/documentPreview.ts');
  for (const kind of ["kind === 'md'", "kind === 'text'", "kind === 'docx'", "kind === 'sheet'"]) {
    assert.ok(preview.includes(kind), `missing load path ${kind}`);
  }
  assert.match(preview, /mammoth/);
  assert.match(preview, /xlsx\/dist\/xlsx\.mini\.min\.js/);
});

test('Android back stows a floating document instead of removing it, and exits fullscreen first', () => {
  assert.equal(shelf.viewerBackAction(false), 'stow');
  assert.equal(shelf.viewerBackAction(true), 'exitFullscreen');
  const src = read('src/components/FloatingDocumentViewer.tsx');
  assert.match(src, /onRequestClose=\{\(\) => \{\s*if \(viewerBackAction\(fullscreen\) === 'exitFullscreen'\) setFullscreenMode\(false\);\s*else onBackdropPress\(\);\s*\}\}/);
});

// ── 小书架数据规则 ────────────────────────────────────────────────────

test('shelf dedupes by normalized reference key and only ✕ removes', () => {
  let list = [];
  list = shelf.shelveEntry(list, { key: 'ws/a.md', name: 'a.md', uri: 'ws/a.md' });
  assert.equal(list.length, 1);

  // Same document opened again (different scheme / case / separators) must not add a second book.
  list = shelf.shelveEntry(list, { key: 'file:///WS/A.md', name: 'a.md', uri: 'file:///WS/A.md' });
  assert.equal(list.length, 1);
  list = shelf.shelveEntry(list, { key: 'ws\\a.md', name: 'a.md', uri: 'ws\\a.md' });
  assert.equal(list.length, 1);

  list = shelf.shelveEntry(list, { key: 'ws/b.md', name: 'b.md', uri: 'ws/b.md' });
  assert.equal(list.length, 2);
  assert.equal(list.map((e) => e.index).join(','), '0,1');

  assert.ok(shelf.findShelfEntry(list, 'WS/B.MD'));

  list = shelf.unshelveEntry(list, 'ws/a.md');
  assert.equal(list.map((e) => e.name).join(','), 'b.md');
  assert.equal(list.map((e) => e.index).join(','), '0');
});

test('small screen shows five books at once; the sixth scrolls in and is never evicted', () => {
  assert.equal(shelf.SHELF_VISIBLE_SLOTS, 5);

  let list = [];
  for (let i = 0; i < 8; i += 1) {
    list = shelf.shelveEntry(list, { key: `ws/doc${i}.md`, name: `doc${i}.md`, uri: `ws/doc${i}.md` });
  }
  // No silent eviction: every shelved document is still reachable.
  assert.equal(list.length, 8);
  assert.equal(shelf.shelfNeedsScroll(8), true);
  assert.equal(shelf.shelfNeedsScroll(5), false);

  // Visible height fits exactly five books; content height grows for the rest.
  assert.equal(
    shelf.shelfVisibleHeight(),
    shelf.SHELF_PADDING * 2 + shelf.SHELF_BOOK_HEIGHT * 5 + shelf.SHELF_BOOK_GAP * 4,
  );
  assert.ok(shelf.shelfContentHeight(8) > shelf.shelfVisibleHeight());

  // The sixth book has a real slot inside the scrolled content.
  assert.ok(shelf.shelfBookTop(5) > shelf.shelfVisibleHeight() - shelf.SHELF_BOOK_HEIGHT);
  assert.equal(shelf.shelfIndexAtY(shelf.shelfBookTop(5) + 4, 8), 5);
});

test('shelf yields to top bar, composer/keyboard, and snaps to an edge remembering position', () => {
  const viewport = { width: 412, height: 915, top: 96, bottom: 132 };
  const rect = shelf.defaultShelfRect(viewport, 'end');
  assert.equal(rect.x, 412 - shelf.SHELF_WIDTH - shelf.SHELF_EDGE_MARGIN);
  assert.ok(rect.y >= viewport.top + shelf.SHELF_EDGE_MARGIN);
  assert.ok(rect.y + rect.height <= viewport.height - viewport.bottom - shelf.SHELF_EDGE_MARGIN);

  // Small drag stays on the same edge.
  const stay = shelf.snapShelf({ x: rect.x - 10, y: rect.y + 40, startSide: 'end', viewport });
  assert.equal(stay.side, 'end');
  assert.equal(stay.rect.x, rect.x);

  // Dragging across to the other edge switches sides.
  const other = shelf.snapShelf({ x: shelf.SHELF_EDGE_MARGIN, y: rect.y + 40, startSide: 'end', viewport });
  assert.equal(other.side, 'start');
  assert.equal(other.rect.x, shelf.SHELF_EDGE_MARGIN);
  assert.equal(shelf.snapShelf({ x: rect.x - 25, y: rect.y, startSide: 'start', viewport }).side, 'end');

  // Vertical clamping keeps the shelf inside the usable range.
  const clamped = shelf.snapShelf({ x: rect.x, y: 5000, startSide: 'end', viewport });
  assert.ok(clamped.rect.y + clamped.rect.height <= viewport.height - viewport.bottom - shelf.SHELF_EDGE_MARGIN);
  const clampedTop = shelf.snapShelf({ x: rect.x, y: -500, startSide: 'end', viewport });
  assert.ok(clampedTop.rect.y >= viewport.top + shelf.SHELF_EDGE_MARGIN);
});

test('shelf books are vector glyphs and each book meets the 44dp touch target', () => {
  assert.ok(shelf.SHELF_BOOK_WIDTH >= 44 && shelf.SHELF_BOOK_HEIGHT >= 44);
  const glyphs = read('src/components/VectorGlyphs.tsx');
  assert.match(glyphs, /export function BookSpineGlyph/);
  assert.match(glyphs, /export function ShortcutGlyph/);
  // 抽屉四张常用卡都是矢量几何图标，不再是字符符号。
  for (const name of ['BrowserGlyph', 'MiniAppsGlyph', 'FilesGlyph', 'RemindersGlyph']) {
    assert.match(glyphs, new RegExp(`export function ${name}`));
  }
  const drawer = read('src/components/AgentSidebarDrawer.tsx');
  assert.match(drawer, /ShortcutGlyph/);
  assert.doesNotMatch(drawer, /icon: '◎'/);
  assert.doesNotMatch(drawer, /icon: '▧'/);
});

// ── 长按 + 竖向滑选 ───────────────────────────────────────────────────

test('long press reports the file name, hovering switches books, release on a book opens it', () => {
  let state = shelf.initialShelfGesture;
  state = { ...state, phase: 'pressing' };
  state = shelf.enterShelfLongPress(state, 0);
  assert.equal(state.phase, 'longpress');

  // Finger stays over the first book.
  const first = shelf.moveShelfGesture(state, { localY: shelf.shelfBookTop(0) + 10, localX: 20, dx: 0, dy: 0, scrollY: 0 });
  assert.equal(first.hoverIndex, 0);
  assert.equal(first.outside, false);

  // Sliding down to the third book switches the hovered book.
  const third = shelf.moveShelfGesture(first, { localY: shelf.shelfBookTop(2) + 10, localX: 20, dx: 0, dy: 120, scrollY: 0 });
  assert.equal(third.hoverIndex, 2);

  // Releasing on a book opens exactly that book.
  const settled = shelf.settleShelfGesture(third);
  assert.equal(settled.openIndex, 2);
  assert.equal(settled.cancelled, false);
});

test('sliding off the shelf and releasing cancels entirely — no accidental open', () => {
  let state = { ...shelf.initialShelfGesture, phase: 'longpress' };
  state = shelf.moveShelfGesture(state, { localY: 40, localX: shelf.SHELF_WIDTH + 40, dx: 120, dy: 0, scrollY: 0 });
  assert.equal(state.outside, true);
  assert.equal(state.hoverIndex, null);

  const settled = shelf.settleShelfGesture(state);
  assert.equal(settled.openIndex, null);
  assert.equal(settled.cancelled, true);
});

test('an ordinary touch that moves is cancelled; a clean tap opens the book under the finger', () => {
  // Moving before the long-press threshold cancels — never opens by accident.
  let pressing = { ...shelf.initialShelfGesture, phase: 'pressing' };
  const moved = shelf.moveShelfGesture(pressing, { localY: 10, localX: 20, dx: 30, dy: 4, scrollY: 0 });
  assert.equal(moved.phase, 'cancel');
  const cancelled = shelf.settleShelfGesture(moved);
  assert.equal(cancelled.openIndex, null);
  assert.equal(cancelled.cancelled, true);

  // A clean short press is a tap.
  const tap = shelf.settleShelfGesture(pressing);
  assert.equal(tap.tap, true);
  assert.equal(tap.openIndex, null);
});

test('opening an already-shelved document expands from that book instead of shelving twice', () => {
  const list = shelf.shelveEntry([], { key: 'ws/a.md', name: 'a.md', uri: 'ws/a.md' });
  const again = shelf.shelveEntry(list, { key: 'ws/a.md', name: 'a.md', uri: 'ws/a.md' });
  assert.equal(again.length, 1);

  const rect = { x: 350, y: 200, width: shelf.SHELF_WIDTH, height: shelf.shelfVisibleHeight() };
  const from = shelf.bookRectInShelf(rect, 0, 0);
  assert.equal(from.x, rect.x + shelf.SHELF_PADDING);
  assert.equal(from.y, rect.y + shelf.shelfBookTop(0));
  assert.equal(from.width, shelf.SHELF_BOOK_WIDTH);
});

test('shelf is shared across conversations and only rendered on the chat page', () => {
  const chat = `${read('src/screens/AgentButlerScreen.tsx')}\n${read('src/screens/AgentButlerOverlays.tsx')}`;
  assert.match(chat, /visible && !sidebarGesture\.interactive[\s\S]{0,40}<ChatDocumentShelf/);
  assert.ok(chat.includes("pipModel.mode !== 'hidden' ? pipRect : null"));
  const host = read('src/components/DocumentViewerHost.tsx');
  assert.ok(host.includes('useSyncExternalStore(subscribeShelf, getShelfSnapshot'));
  const store = read('src/core/documentShelfStore.ts');
  assert.match(store, /createPersistedAtom/);
  assert.match(store, /subscribeShelf/);
});

// ── 顶栏纯标题 + 悬浮人物头像 ─────────────────────────────────────────

test('chat top bar keeps only the left menu and a pure centered title; right side stays empty', () => {
  const src = read('src/screens/AgentButlerTopBar.tsx');
  assert.match(src, /accessibilityLabel="打开侧边栏"/);
  assert.match(src, /accessibilityLabel="查看当前对话信息"/);
  assert.match(src, /styles\.sessionTitleHit/);
  assert.match(src, /styles\.topBarSpacer/);
});

function titleBar() {
  let session = { id: 'a', title: '新对话' };
  let editing = false;
  const changes = [];
  const bar = componentHarness('screens/AgentButlerTopBar.tsx', 'AgentButlerTopBar', {
    styles: {}, insetsTop: 0, activeSession: session, sessions: [session],
    onRenameActiveSession: async title => { session = { ...session, title }; },
  }, {
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/PhoneSeatNotice': { PhoneSeatNotice: 'PhoneSeatNotice' },
    '../design/haptics': { haptic() {} },
  });
  // Model a parent render with a fresh session object and callback on every pass.
  function render(next = session) {
    session = next;
    bar.render({
      activeSession: { ...session }, titleEditing: editing,
      onTitleEditingChange(value) { changes.push(value); editing = value; },
    });
    for (const effect of bar.effects) effect();
  }
  render();
  bar.button('当前对话：新对话，点击修改标题').props.onPress();
  render();
  return { bar, changes, render, input: () => bar.button('编辑当前对话标题') };
}

test('title editing survives parent renders and saves the trimmed draft', () => {
  const { bar, changes, render, input } = titleBar();
  assert.deepEqual(changes, [true]);
  assert.equal(input().props.value, '新对话');
  input().props.onChangeText('  周末散步  ');
  render();
  assert.equal(input().props.value, '  周末散步  ');
  bar.button('保存当前对话标题').props.onPress();
  render();
  assert.deepEqual(changes, [true, false]);
  assert.equal(input(), undefined);
  assert.ok(bar.button('当前对话：周末散步，点击修改标题'));
});

test('switching sessions closes title editing once and discards the old draft', () => {
  const { bar, changes, render, input } = titleBar();
  input().props.onChangeText('未提交');
  render({ id: 'b', title: '读书笔记' });
  render();
  assert.deepEqual(changes, [true, false]);
  assert.equal(input(), undefined);
  bar.button('当前对话：读书笔记，点击修改标题').props.onPress();
  render();
  assert.equal(input().props.value, '读书笔记');
});

test('floating avatar is 76-84dp, follows brand/custom avatar, and yields to the welcome page', () => {
  const src = `${read('src/screens/AgentButlerScreen.tsx')}\n${read('src/screens/AgentButlerFeed.tsx')}`;
  const size = Number(/const FLOATING_AVATAR_SIZE = (\d+);/.exec(src)?.[1]);
  assert.ok(size >= 76 && size <= 84, `avatar size ${size} outside 76-84dp`);
  assert.match(src, /floatingAvatar && !showWelcome/);
  assert.match(src, /variant="hero"/);
  // 悬浮圆形头像浮于顶层，下方仅叠加同底色平滑渐变羽化遮罩（无实心横条），文字滚动自然渐隐。
  assert.match(src, /styles\.floatingAvatarOverlay/);
  assert.match(src, /styles\.floatingAvatarFadeMask/);
  assert.match(src, /buildAvatarFadeGradient\(tv\.colors\.bg\)/);
  assert.doesNotMatch(src, /styles\.avatarScrollFeather|styles\.floatingAvatarFeather/);
  // 收起态通话横条在 NavHost header 上，结构上不与头像带重叠。
  assert.match(read('src/rurea/RureaApp.tsx'), /header=\{<CallBanner \/>\}/);
});

test('floating avatar toggle defaults on, persists, and is reachable in appearance settings', () => {
  const pref = loadSource('core/chatAvatarPreference.ts');
  assert.equal(pref.getFloatingAvatarSnapshot(), true);

  const panel = read('src/components/BrandSettingsPanel.tsx');
  assert.match(panel, /聊天页悬浮人物头像/);
  assert.match(panel, /setFloatingAvatarEnabled/);
  assert.match(panel, /testID="chat-floating-avatar"/);
});

// ── 产品瘦身 ──────────────────────────────────────────────────────────

test('secondary-screen page drops the dev demo buttons but keeps the real stop control', () => {
  const src = read('src/screens/BackgroundDisplayScreen.tsx');
  // No rendered button / accessibility label / package launch for the two demo entries.
  assert.doesNotMatch(src, /accessibilityLabel="在副屏打开设置"/);
  assert.doesNotMatch(src, /accessibilityLabel="在副屏打开联系人"/);
  assert.doesNotMatch(src, /<Text style=\{styles\.secondaryText\}>在副屏打开/);
  assert.doesNotMatch(src, /launch\('com\.android\.contacts'\)/);
  assert.doesNotMatch(src, /launch\('com\.android\.settings'\)/);
  assert.doesNotMatch(src, /const launch = useCallback/);
  // 真正功能入口保留。
  assert.match(src, /accessibilityLabel=\{stopLabel\}/);
  assert.match(src, /全屏缩放与操控后台屏/);
  // 底层真实能力不动（验收套件仍在用）。
  assert.match(read('src/core/agent.ts'), /backgroundLaunch/);
});

test('screen-off notice is no longer pinned under the chat composer', () => {
  const chat = `${read('src/screens/AgentButlerScreen.tsx')}\n${read('src/screens/AgentButlerComposer.tsx')}`;
  assert.doesNotMatch(chat, /<AgentScreenOffNotice\s*\/>/);
  // 说明收进设置页。
  assert.match(read('src/screens/AgentSettingsSubpages.tsx'), /<AgentScreenOffNotice \/>/);
});

test('new-chat starter prompts are four directly-startable daily tasks with clear results', () => {
  const ui = loadSource('core/agentUi.ts');
  const prompts = ui.RUREA_STARTER_PROMPTS;
  assert.equal(prompts.length, 4);

  const joined = prompts.map((p) => `${p.title} ${p.subtitle} ${p.goal}`).join('\n');
  // 不再是开发味文案。
  for (const dev of ['查看工作区', '识别当前屏幕', '检查系统设置']) {
    assert.ok(!joined.includes(dev), `starter prompt still contains dev copy: ${dev}`);
  }
  // 四条对应用户确认的日常任务。
  assert.match(joined, /小红书/);
  assert.match(joined, /离线/);
  assert.match(joined, /早间|简报/);
  assert.match(joined, /比价|对比表/);
  // 每条都写清「做完拿到什么」。
  for (const p of prompts) {
    assert.ok(p.goal.length > 20, `goal too thin: ${p.id}`);
    assert.ok(p.title.length > 0 && p.subtitle.length > 0);
  }
});

// ── 系统顶部悬浮状态胶囊 ──────────────────────────────────────────────

test('system overlay capsule shows only while backgrounded and syncs brand/custom name', () => {
  const src = read('android/app/src/main/java/com/dshpocket/agent/AgentOverlayController.kt');
  // 前台：彻底不挂系统浮窗（提前返回）。
  assert.match(src, /if \(inForeground\) \{[\s\S]*?removeCard\(\)\s*\n\s*removeStatus\(\)\s*\n\s*return/);
  // 后台：立即浮出状态胶囊与停止按钮。
  assert.match(src, /if \(!inForeground\) addStatus\(palette\)/);
  assert.match(src, /smallButton\("停止"/);
  // 品牌 / 自定义名与前台常驻通知同源。
  assert.match(src, /AgentService\.displayName\(app\)/);
  assert.doesNotMatch(src, /sb\.append\("Rurea"\)/);
});

test('overlay differs from the user-opened in-app PiP and collection capsule', () => {
  // 应用内副屏小窗 / 收集胶囊是用户主动打开的浮层，代码在 TS 侧；
  // 系统顶部胶囊是原生 WindowManager 浮窗，二者互不替代。
  const pip = read('src/components/AgentFloatingPip.tsx');
  assert.match(pip, /resolveClosedPipCapsule/);
  const overlay = read('android/app/src/main/java/com/dshpocket/agent/AgentOverlayController.kt');
  assert.match(overlay, /TYPE_APPLICATION_OVERLAY|overlayParams/);
});


test('shelf release checks both visible bounds before indexing scrolled content', () => {
  const h = shelf.shelfVisibleHeight();
  const y = shelf.shelfBookTop(0) + 12;
  const stride = shelf.SHELF_BOOK_HEIGHT + shelf.SHELF_BOOK_GAP;
  assert.equal(shelf.shelfHitIndex(20, y, h, stride, 6), 1);
  for (const [x, endY] of [[-1, y], [shelf.SHELF_WIDTH, y], [20, -1], [20, h + 1], [20, shelf.shelfBookTop(1) - 1]]) {
    assert.equal(shelf.shelfHitIndex(x, endY, h, stride, 6), null);
  }
});

test('real workspace preview actions survive stowing and reopening at the book slot', async () => {
  let state = { entries: [] };
  const io = [];
  const book = { x: 300, y: 120, width: 44, height: 52 };
  const viewer = loadSource('core/useDocumentViewer.ts', {
    react: { useSyncExternalStore: (_, read) => read(), useState: fn => [fn()], useEffect() {}, useMemo: fn => fn(), useCallback: fn => fn },
    './agent': { agentClient: Object.fromEntries(['read', 'save', 'share'].map(op => [op + 'WorkspaceDocument', uri => io.push([op, uri])])) },
    './documentShelfStore': {
      getShelfSnapshot: () => state,
      shelve: entry => { state = { entries: shelf.shelveEntry(state.entries, entry) }; },
      unshelve: key => { state = { entries: shelf.unshelveEntry(state.entries, key) }; },
    },
  });
  viewer.registerShelfLayout(() => book);
  const doc = viewer.workspaceDocument('sample.docx', 'docs/sample.docx');
  viewer.openDocument(doc);
  assert.equal(state.entries.length, 0);
  viewer.stowDocument();
  viewer.openDocument(doc);
  assert.equal(viewer.useDocumentViewer().originRect, book);
  viewer.stowDocument();
  assert.equal(state.entries.length, 1);
  viewer.openFromShelf(state.entries[0], book);
  const opened = viewer.useDocumentViewer().open;
  await opened.readBytes(); await opened.onSave(); await opened.onShare();
  assert.deepEqual(io, ['read', 'save', 'share'].map(op => [op, doc.uri]));
  viewer.dismissDocument();
  assert.equal(state.entries.length, 0);
});
