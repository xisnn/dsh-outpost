/**
 * R26.3「小书架」纯逻辑模块：零 react-native 依赖，供组件与单测共用。
 *
 * 小书架跨对话共用，只在聊天页显示：
 *   - 未收纳任何文档时零占位（不渲染、不拦截触摸）；
 *   - 收纳第一份文档后出现，关掉最后一本后消失；
 *   - 默认停靠屏幕右侧竖排，可上下及跨边拖动、松手吸边并记住位置；
 *   - 小屏同时最多露出 5 本，第六本起在架内滚动找到 —— 绝不因为上限默默淘汰已收纳的文档；
 *   - 同一文档（按规范化引用键）只入架一次；从聊天里再次点开已收纳的文档时，
 *     不重复入架，而是从书架上那本书的位置展开。
 */

/** 小屏同时露出的书本上限：超出部分在架内滚动，不淘汰。 */
export const SHELF_VISIBLE_SLOTS = 5;

/** 单本书的视觉尺寸（dp）。竖排，≥44dp 触控热区。 */
export const SHELF_BOOK_WIDTH = 44;
export const SHELF_BOOK_HEIGHT = 52;
export const SHELF_BOOK_GAP = 6;
export const SHELF_PADDING = 5;

/** 架子整体尺寸：宽度 = 书宽 + 左右内边距。 */
export const SHELF_WIDTH = SHELF_BOOK_WIDTH + SHELF_PADDING * 2;

/** 离屏幕边缘的最小留白。 */
export const SHELF_EDGE_MARGIN = 10;

/** 书本长按判定（毫秒）与长按后允许的抖动（dp）。 */
export const SHELF_LONG_PRESS_MS = 320;
export const SHELF_LONG_PRESS_SLOP = 8;

/** 吸边前的最小水平位移：小于它就留在原边，避免误触把架子甩到另一边。 */
export const SHELF_SNAP_MIN_DX = 28;

export type ShelfSide = 'start' | 'end';

export interface ShelfEntry {
  /** 规范化后的引用键：同一文档无论从哪个入口打开都只有一本 */
  key: string;
  /** 显示用文件名 */
  name: string;
  /** 打开这份文档所需的全部信息（由各入口自行提供） */
  uri: string;
  /** 书架上是第几本（从 0 起，按入架顺序） */
  index: number;
}

export interface ShelfViewport {
  width: number;
  height: number;
  /** 顶栏下沿：书架不压顶栏 */
  top: number;
  /** 输入条上沿：书架给输入框和键盘让位 */
  bottom: number;
}

export interface ShelfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 规范化引用键：去掉协议前缀与查询串，路径分隔符统一为 `/`，大小写不敏感。 */
export function shelfKeyOf(uri: string, name?: string): string {
  const raw = String(uri ?? '').trim();
  const withoutScheme = raw.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const withoutQuery = withoutScheme.split(/[?#]/)[0] ?? '';
  const normalized = withoutQuery.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+/, '').toLowerCase();
  const fallback = String(name ?? '').trim().toLowerCase();
  return normalized || fallback;
}

/**
 * 入架：同一 key 只保留一本（保留原位置与原顺序），返回新的书架。
 * 书架是「只有 ✕ 才会移除引用」的容器，因此这里不做任何上限淘汰。
 */
export function shelveEntry(list: readonly ShelfEntry[], entry: Omit<ShelfEntry, 'index'>): ShelfEntry[] {
  const key = shelfKeyOf(entry.key || entry.uri, entry.name);
  if (!key) return [...list];
  const existing = list.findIndex((item) => shelfKeyOf(item.key || item.uri, item.name) === key);
  if (existing >= 0) {
    // 已收纳：不重复入架，保留原位，仅刷新展示信息（文件名可能变了）。
    return list.map((item, i) => (i === existing ? { ...item, name: entry.name, uri: entry.uri } : item));
  }
  return [...list, { key, name: entry.name, uri: entry.uri, index: list.length }];
}

/** 出架：只由 ✕ 触发。 */
export function unshelveEntry(list: readonly ShelfEntry[], key: string): ShelfEntry[] {
  const target = shelfKeyOf(key);
  return list
    .filter((item) => shelfKeyOf(item.key || item.uri, item.name) !== target)
    .map((item, index) => ({ ...item, index }));
}

/** 架内是否存在某份文档（用于「点原链接时不重复入架」）。 */
export function findShelfEntry(list: readonly ShelfEntry[], key: string): ShelfEntry | null {
  const target = shelfKeyOf(key);
  return list.find((item) => shelfKeyOf(item.key || item.uri, item.name) === target) ?? null;
}

/**
 * 架子的可见高度：露出 `SHELF_VISIBLE_SLOTS` 本书所需的最小高度；
 * 更多书时架内滚动，外观高度不变（不把聊天区挤掉）。
 */
export function shelfVisibleHeight(): number {
  return SHELF_PADDING * 2 + SHELF_BOOK_HEIGHT * SHELF_VISIBLE_SLOTS + SHELF_BOOK_GAP * (SHELF_VISIBLE_SLOTS - 1);
}

/** 全部书本竖排所需的内容高度（超出可见高度的部分在架内滚动）。 */
export function shelfContentHeight(count: number): number {
  if (count <= 0) return 0;
  return SHELF_PADDING * 2 + SHELF_BOOK_HEIGHT * count + SHELF_BOOK_GAP * (count - 1);
}

/** 是否需要架内滚动：只有超过同时露出的本数才滚。 */
export function shelfNeedsScroll(count: number): boolean {
  return count > SHELF_VISIBLE_SLOTS;
}

/** 架子在视口内可用的纵向范围（已为顶栏 / 输入条 / 键盘让位）。 */
export function shelfVerticalRange(viewport: ShelfViewport): { top: number; bottom: number } {
  const top = Math.max(SHELF_EDGE_MARGIN, viewport.top + SHELF_EDGE_MARGIN);
  const bottom = Math.max(top, viewport.height - viewport.bottom - SHELF_EDGE_MARGIN);
  return { top, bottom };
}

/** 夹住纵向位置：架子整体不越出可用范围。 */
export function clampShelfY(y: number, viewport: ShelfViewport): number {
  const { top, bottom } = shelfVerticalRange(viewport);
  const height = Math.min(shelfVisibleHeight(), Math.max(0, bottom - top));
  return Math.min(Math.max(y, top), Math.max(top, bottom - height));
}

/** 按停靠边求横向位置。 */
export function shelfXForSide(side: ShelfSide, viewport: ShelfViewport): number {
  return side === 'start'
    ? SHELF_EDGE_MARGIN
    : Math.max(SHELF_EDGE_MARGIN, viewport.width - SHELF_WIDTH - SHELF_EDGE_MARGIN);
}

/** 默认位置：屏幕右侧、可用纵向范围的上三分之一处。 */
export function defaultShelfRect(viewport: ShelfViewport, side: ShelfSide = 'end'): ShelfRect {
  const { top, bottom } = shelfVerticalRange(viewport);
  const height = Math.min(shelfVisibleHeight(), Math.max(0, bottom - top));
  const y = clampShelfY(top + Math.round((bottom - top - height) / 3), viewport);
  return { x: shelfXForSide(side, viewport), y, width: SHELF_WIDTH, height };
}

/**
 * 松手吸边：水平位移超过阈值才换边，否则留在原边；纵向位置夹回可用范围。
 * 换边后返回新的停靠边，供调用方持久化。
 */
export function snapShelf(input: {
  x: number;
  y: number;
  startSide: ShelfSide;
  viewport: ShelfViewport;
}): { side: ShelfSide; rect: ShelfRect } {
  const startX = shelfXForSide(input.startSide, input.viewport);
  const dx = input.x - startX;
  let side: ShelfSide = input.startSide;
  if (Math.abs(dx) >= SHELF_SNAP_MIN_DX) {
    // 往另一边拖过中线才换边；否则留在原边。
    const otherSide: ShelfSide = input.startSide === 'end' ? 'start' : 'end';
    const mid = (startX + shelfXForSide(otherSide, input.viewport)) / 2;
    const crossed = input.startSide === 'end' ? input.x < mid : input.x > mid;
    if (crossed) side = otherSide;
  }
  return {
    side,
    rect: {
      x: shelfXForSide(side, input.viewport),
      y: clampShelfY(input.y, input.viewport),
      width: SHELF_WIDTH,
      height: Math.min(shelfVisibleHeight(), Math.max(0, shelfVerticalRange(input.viewport).bottom - shelfVerticalRange(input.viewport).top)),
    },
  };
}

// ── 长按 + 竖向滑选 ──────────────────────────────────────────────────

/** 长按 + 竖向滑选的状态机：普通触碰、长按、滑选、取消全部走这里。 */
export type ShelfGesturePhase = 'idle' | 'pressing' | 'longpress' | 'cancel';

export interface ShelfGestureState {
  phase: ShelfGesturePhase;
  /** 当前手指落在第几本书上（长按态有效）；不在任何书上为 null */
  hoverIndex: number | null;
  /** 长按时手指所在的纵向坐标（dp，相对书架顶部），用于气泡跟随 */
  pointerY: number;
  /** 是否已经离开书架覆盖区域（离开后松手 = 彻底取消） */
  outside: boolean;
}

export const initialShelfGesture: ShelfGestureState = {
  phase: 'idle',
  hoverIndex: null,
  pointerY: 0,
  outside: false,
};

/** 长按判定：按下未超时且位移在容差内 → 进入长按。 */
export function enterShelfLongPress(state: ShelfGestureState, movedPx: number): ShelfGestureState {
  if (state.phase !== 'pressing') return state;
  if (movedPx > SHELF_LONG_PRESS_SLOP) return { ...state, phase: 'cancel' };
  return { ...state, phase: 'longpress' };
}

/**
 * 长按态下移动：更新落在哪本书上；滑出架子覆盖区域则标记 outside（松手取消）。
 * 普通触碰（pressing 态）移动超过容差直接取消，绝不误开。
 */
export function moveShelfGesture(
  state: ShelfGestureState,
  input: { localY: number; localX: number; dx: number; dy: number; scrollY: number },
): ShelfGestureState {
  if (state.phase === 'idle') return state;
  if (state.phase === 'pressing') {
    const moved = Math.hypot(input.dx, input.dy);
    return moved > SHELF_LONG_PRESS_SLOP ? { ...state, phase: 'cancel' } : state;
  }
  if (state.phase === 'cancel') return state;

  // longpress：允许上下滑动选书，也允许横向滑出架子（取消区）。
  const outside = input.localX < -SHELF_LONG_PRESS_SLOP || input.localX > SHELF_WIDTH + SHELF_LONG_PRESS_SLOP;
  if (outside) return { ...state, phase: 'longpress', hoverIndex: null, outside: true, pointerY: input.localY };

  const index = shelfIndexAtY(input.localY + input.scrollY, 0);
  return {
    ...state,
    phase: 'longpress',
    hoverIndex: index,
    outside: false,
    pointerY: input.localY,
  };
}

/** 竖排第 N 本书的纵向起点（相对书架内容顶部）。 */
export function shelfBookTop(index: number): number {
  return SHELF_PADDING + index * (SHELF_BOOK_HEIGHT + SHELF_BOOK_GAP);
}

/** 纵向坐标落在第几本书上；落在间隙或架子外返回 null。 */
export function shelfIndexAtY(contentY: number, count: number): number | null {
  if (!Number.isFinite(contentY) || contentY < 0) return null;
  const raw = (contentY - SHELF_PADDING) / (SHELF_BOOK_HEIGHT + SHELF_BOOK_GAP);
  if (!Number.isFinite(raw) || raw < 0) return null;
  const index = Math.floor(raw);
  const within = contentY - shelfBookTop(index);
  // 落在书与书的缝隙里：仍算最近的那本（手指不会正好停在缝隙中央），避免抖动。
  if (index < 0) return null;
  if (count > 0 && index >= count) return null;
  return within >= 0 && within <= SHELF_BOOK_HEIGHT + SHELF_BOOK_GAP ? index : null;
}

/** Test the actual release position against the visible shelf before applying its scroll offset. */
export function shelfHitIndex(x: number, y: number, height: number, scroll: number, count: number): number | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x >= SHELF_WIDTH || y < 0 || y >= height || count <= 0) return null;
  const contentY = y + scroll;
  const index = shelfIndexAtY(contentY, count);
  return index !== null && contentY < shelfBookTop(index) + SHELF_BOOK_HEIGHT ? index : null;
}

/**
 * 抬手结算：
 *   - 长按态且落点在某本上 → 打开那本（返回下标）；
 *   - 长按态但已滑出架子 → 彻底取消，绝不误开；
 *   - 普通触碰（未进入长按就被取消）→ 什么都不做；
 *   - 短按且没移动 → 交给调用方按「点按打开」处理。
 */
export function settleShelfGesture(
  state: ShelfGestureState,
): { openIndex: number | null; cancelled: boolean; tap: boolean } {
  if (state.phase === 'longpress') {
    if (state.outside || state.hoverIndex === null) return { openIndex: null, cancelled: true, tap: false };
    return { openIndex: state.hoverIndex, cancelled: false, tap: false };
  }
  if (state.phase === 'pressing') return { openIndex: null, cancelled: false, tap: true };
  return { openIndex: null, cancelled: true, tap: false };
}

/** 展开动画的起点矩形：书架上那本书的屏幕位置（供查看器从这里「拓开」）。 */
export function bookRectInShelf(rect: ShelfRect, index: number, scrollY = 0): ShelfRect {
  return {
    x: rect.x + SHELF_PADDING,
    y: rect.y + shelfBookTop(index) - scrollY,
    width: SHELF_BOOK_WIDTH,
    height: SHELF_BOOK_HEIGHT,
  };
}

/** 浮卡在屏幕正中的目标矩形：约 90% 宽 × 78% 高。 */
export function floatingCardRect(viewport: { width: number; height: number }, insets: { top: number; bottom: number }): ShelfRect {
  const width = Math.round(viewport.width * 0.9);
  const height = Math.round(viewport.height * 0.78);
  const x = Math.round((viewport.width - width) / 2);
  const y = Math.max(insets.top, Math.round((viewport.height - height) / 2));
  return { x, y, width, height };
}

/** 全屏态矩形：整屏。 */
export function fullscreenCardRect(viewport: { width: number; height: number }): ShelfRect {
  return { x: 0, y: 0, width: viewport.width, height: viewport.height };
}

/**
 * 「⋯」菜单项：悬浮态含 全屏 / 分享 / 保存；全屏态含 退出全屏 / 收纳到书架 / 分享 / 保存。
 * 只有调用方真的提供回调的项才出现 —— 避免点了没反应。
 */
export interface ViewerMenuItem {
  key: 'fullscreen' | 'exitFullscreen' | 'shelve' | 'share' | 'save';
  label: string;
  hint: string;
}

/** Android 返回键与点外部的语义一致：全屏先退回浮卡，浮卡只收纳、不移除文档。 */
export function viewerBackAction(fullscreen: boolean): 'exitFullscreen' | 'stow' {
  return fullscreen ? 'exitFullscreen' : 'stow';
}

export function viewerMenuItems(input: {
  fullscreen: boolean;
  hasShare: boolean;
  hasSave: boolean;
  /** 当前文档是否已在书架上（已在架上就不再给「收纳到书架」） */
  shelved: boolean;
}): ViewerMenuItem[] {
  const items: ViewerMenuItem[] = [];
  if (input.fullscreen) {
    items.push({ key: 'exitFullscreen', label: '退出全屏', hint: '回到悬浮读卡' });
    if (!input.shelved) items.push({ key: 'shelve', label: '收纳到书架', hint: '收进右侧小书架，稍后继续读' });
  } else {
    items.push({ key: 'fullscreen', label: '全屏', hint: '铺满整个屏幕阅读' });
  }
  if (input.hasShare) items.push({ key: 'share', label: '分享', hint: '发给微信好友、邮件，或用别的应用打开' });
  if (input.hasSave) items.push({ key: 'save', label: '保存到手机', hint: '存进「下载」目录，文件管理器里能找到' });
  return items;
}
