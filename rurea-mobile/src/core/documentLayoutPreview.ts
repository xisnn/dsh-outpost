/**
 * 多页排版预览状态机、逐页加载调度器与每文件缓存（零 react-native 依赖，供组件与单测共用）。
 *
 * 设计要点：
 * - 首帧立即请求第 1 页并立刻产出可展示状态；
 * - 拿到总页数后按顺序逐页加载其余页面（页数很多时分批渐进加载，滚到接近前沿时继续续载）；
 * - 单页失败只影响该页槽位，不毁掉已加载页面，支持局部重试；
 * - 每文件独立缓存（LRU 上限防内存泄漏），切文档 / 关闭 / 重开 / 排版与正文互切时不串页、不闪白；
 * - 完整支持取消令牌（alive 检查），过期异步回调绝不污染新文档。
 */

export interface LayoutPageResponse {
  pages: number;
  ink: number;
  image: string;
}

export type LayoutPageReader = (page: number) => Promise<LayoutPageResponse>;

export type LayoutPageStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface LayoutPageSlot {
  /** 1-based 页码 */
  page: number;
  status: LayoutPageStatus;
  image?: string;
  /** 图片真实宽高比（宽 / 高），加载前为 undefined（UI 默认按 A4 竖版占位） */
  aspectRatio?: number;
  error?: string;
}

export interface LayoutDocumentState {
  status: 'loading' | 'ready' | 'error';
  totalPages: number;
  pages: LayoutPageSlot[];
  error?: string;
}

export interface PageFrame {
  y: number;
  height: number;
}

/** A4 竖版默认宽高比（1 / 1.414），首帧加载前用于防布局跳动。 */
export const DEFAULT_LAYOUT_ASPECT_RATIO = 1 / 1.414;
export const MIN_LAYOUT_ASPECT_RATIO = 0.4;
export const MAX_LAYOUT_ASPECT_RATIO = 2.5;

/** 页数很多时的单批顺序加载页数与滚动预取提前量。 */
export const LAYOUT_BATCH_SIZE = 8;
export const LAYOUT_PREFETCH_AHEAD = 3;

/** 每文件缓存最大条目数（LRU 淘汰）。 */
export const MAX_CACHED_DOCUMENTS = 6;

/** 根据实测图片宽高计算安全宽高比（异常尺寸回退至 A4 竖版）。 */
export function resolvePageAspectRatio(
  width?: number,
  height?: number,
  fallback = DEFAULT_LAYOUT_ASPECT_RATIO,
): number {
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return fallback;
  }
  const ratio = width / height;
  if (!Number.isFinite(ratio) || ratio <= 0) return fallback;
  return Math.min(MAX_LAYOUT_ASPECT_RATIO, Math.max(MIN_LAYOUT_ASPECT_RATIO, ratio));
}

/** 创建初始加载态。 */
export function createLoadingLayoutState(): LayoutDocumentState {
  return { status: 'loading', totalPages: 0, pages: [] };
}

/** 收到第 1 页响应后初始化完整页面槽位（第 1 页立即 ready，其余按总页数建立占位）。 */
export function initLayoutFromFirstPage(first: LayoutPageResponse): LayoutDocumentState {
  const totalPages = Math.max(1, Math.floor(Number(first.pages) || 1));
  const pages: LayoutPageSlot[] = [];
  for (let p = 1; p <= totalPages; p += 1) {
    if (p === 1) {
      pages.push({ page: 1, status: 'ready', image: first.image });
    } else {
      pages.push({ page: p, status: 'idle' });
    }
  }
  return { status: 'ready', totalPages, pages };
}

/** 不可变更新单页槽位（保持其他页引用稳定，避免整表重绘）。 */
export function patchLayoutPage(
  state: LayoutDocumentState,
  page: number,
  patch: Partial<Omit<LayoutPageSlot, 'page'>>,
): LayoutDocumentState {
  if (state.status !== 'ready' || page < 1 || page > state.pages.length) return state;
  const idx = page - 1;
  const prev = state.pages[idx];
  const nextSlot: LayoutPageSlot = { ...prev, ...patch, page };
  if (
    prev.status === nextSlot.status &&
    prev.image === nextSlot.image &&
    prev.aspectRatio === nextSlot.aspectRatio &&
    prev.error === nextSlot.error
  ) {
    return state;
  }
  const nextPages = state.pages.slice();
  nextPages[idx] = nextSlot;
  return { ...state, pages: nextPages };
}

/** 计算给定总页数与当前请求页码对应的本批加载上限。 */
export function computeBatchTarget(
  totalPages: number,
  currentTarget: number,
  visiblePage = 1,
  batchSize = LAYOUT_BATCH_SIZE,
  prefetchAhead = LAYOUT_PREFETCH_AHEAD,
): number {
  if (totalPages <= 0) return 0;
  const safeBatch = Math.max(1, Math.floor(batchSize));
  const safeAhead = Math.max(0, Math.floor(prefetchAhead));
  const base = Math.max(currentTarget, safeBatch);
  const desired = visiblePage + safeAhead > base ? visiblePage + safeBatch : base;
  return Math.min(totalPages, Math.max(1, desired));
}

/** 找到 [1..targetEnd] 中下一个尚未加载（idle）的页码；全部就绪/失败返回 null。 */
export function nextIdlePageInRange(state: LayoutDocumentState, targetEnd: number): number | null {
  if (state.status !== 'ready') return null;
  const limit = Math.min(state.totalPages, Math.max(0, Math.floor(targetEnd)));
  for (let p = 1; p <= limit; p += 1) {
    if (state.pages[p - 1]?.status === 'idle') return p;
  }
  return null;
}

/**
 * 依据当前滚动位置和各页测量框计算当前阅读页（1-based）。
 * 无测量数据时回退为 1。
 */
export function resolveCurrentVisiblePage(input: {
  scrollY: number;
  viewportHeight: number;
  contentHeight: number;
  pageFrames: Readonly<Record<number, PageFrame>>;
  totalPages: number;
}): number {
  const total = Math.max(1, Math.floor(input.totalPages || 1));
  if (total <= 1) return 1;

  const scrollY = Number.isFinite(input.scrollY) ? Math.max(0, input.scrollY) : 0;
  const viewportHeight = Number.isFinite(input.viewportHeight) ? Math.max(0, input.viewportHeight) : 0;
  const contentHeight = Number.isFinite(input.contentHeight) ? Math.max(0, input.contentHeight) : 0;

  if (scrollY <= 8) return 1;
  if (contentHeight > 0 && viewportHeight > 0 && scrollY + viewportHeight >= contentHeight - 16) {
    return total;
  }

  const anchorY = scrollY + viewportHeight * 0.38;
  let bestPage = 1;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let p = 1; p <= total; p += 1) {
    const frame = input.pageFrames[p];
    if (!frame || frame.height <= 0) continue;
    const top = frame.y;
    const bottom = frame.y + frame.height;
    if (anchorY >= top && anchorY <= bottom) return p;
    const dist = anchorY < top ? top - anchorY : anchorY - bottom;
    if (dist < bestDistance) {
      bestDistance = dist;
      bestPage = p;
    }
  }
  return bestPage;
}

/** 简单有界 LRU 缓存，按文件键隔离保存排版/正文状态。 */
export class BoundedDocumentCache<T> {
  private readonly map = new Map<string, T>();
  private readonly maxEntries: number;

  constructor(maxEntries = MAX_CACHED_DOCUMENTS) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  get(key: string): T | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: T): void {
    if (!key) return;
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  size(): number {
    return this.map.size;
  }
}

export interface MultiPageLayoutLoaderOptions {
  fileKey: string;
  readLayout: LayoutPageReader;
  cache?: BoundedDocumentCache<LayoutDocumentState>;
  batchSize?: number;
  prefetchAhead?: number;
  onChange: (state: LayoutDocumentState) => void;
}

/**
 * 顺序多页排版加载控制器：
 * - 首帧加载第 1 页并立即回调 onChange；
 * - 随后按页码顺序逐页拉取 [2..targetEnd]；
 * - 任一非首页失败仅标记该页 error，不中断后续页面；
 * - 支持 extendThrough / retryPage / setAspectRatio / cancel；
 * - cancel 后任何在途 Promise 完成都不会触发 onChange，也不会污染缓存。
 */
export class MultiPageLayoutLoader {
  private readonly fileKey: string;
  private readonly readLayout: LayoutPageReader;
  private readonly cache?: BoundedDocumentCache<LayoutDocumentState>;
  private readonly batchSize: number;
  private readonly prefetchAhead: number;
  private readonly onChange: (state: LayoutDocumentState) => void;

  private alive = true;
  private state: LayoutDocumentState;
  private targetEnd = 0;
  private pumping = false;
  private priorityQueue: number[] = [];

  constructor(options: MultiPageLayoutLoaderOptions) {
    this.fileKey = options.fileKey;
    this.readLayout = options.readLayout;
    this.cache = options.cache;
    this.batchSize = options.batchSize ?? LAYOUT_BATCH_SIZE;
    this.prefetchAhead = options.prefetchAhead ?? LAYOUT_PREFETCH_AHEAD;
    this.onChange = options.onChange;

    const cached = options.cache?.get(options.fileKey);
    if (cached && cached.status === 'ready') {
      // 复用已有缓存：把上次未完成时的 loading 复位为 idle 以便继续加载
      this.state = {
        ...cached,
        pages: cached.pages.map((slot) => (slot.status === 'loading' ? { ...slot, status: 'idle' } : slot)),
      };
      this.targetEnd = computeBatchTarget(this.state.totalPages, 0, 1, this.batchSize, this.prefetchAhead);
    } else {
      this.state = createLoadingLayoutState();
    }
  }

  getState(): LayoutDocumentState {
    return this.state;
  }

  isAlive(): boolean {
    return this.alive;
  }

  private commit(next: LayoutDocumentState): void {
    if (!this.alive) return;
    this.state = next;
    if (next.status === 'ready') {
      this.cache?.set(this.fileKey, next);
    }
    this.onChange(next);
  }

  /** 启动首帧与后台顺序加载。 */
  async start(): Promise<void> {
    if (!this.alive) return;
    if (this.state.status === 'ready') {
      this.onChange(this.state);
      await this.pumpQueue();
      return;
    }

    this.commit(createLoadingLayoutState());
    try {
      const first = await this.readLayout(1);
      if (!this.alive) return;
      const initialized = initLayoutFromFirstPage(first);
      this.targetEnd = computeBatchTarget(initialized.totalPages, 0, 1, this.batchSize, this.prefetchAhead);
      this.commit(initialized);
      await this.pumpQueue();
    } catch (e) {
      if (!this.alive) return;
      this.commit({
        status: 'error',
        totalPages: 0,
        pages: [],
        error: e instanceof Error ? e.message : '排版预览加载失败',
      });
    }
  }

  /** 滚动到 visiblePage 附近时推进加载前沿，触发下一批顺序加载。 */
  extendForVisiblePage(visiblePage: number): void {
    if (!this.alive || this.state.status !== 'ready') return;
    const nextTarget = computeBatchTarget(
      this.state.totalPages,
      this.targetEnd,
      visiblePage,
      this.batchSize,
      this.prefetchAhead,
    );
    if (nextTarget > this.targetEnd) {
      this.targetEnd = nextTarget;
    }
    // 如果用户快速跳到远处的未加载页，把该页加入优先队列
    const clamped = Math.max(1, Math.min(this.state.totalPages, Math.floor(visiblePage)));
    if (this.state.pages[clamped - 1]?.status === 'idle' && !this.priorityQueue.includes(clamped)) {
      this.priorityQueue.push(clamped);
    }
    void this.pumpQueue();
  }

  /** 单页局部重试（不破坏其他已加载页面）。 */
  async retryPage(page: number): Promise<void> {
    if (!this.alive) return;
    if (this.state.status !== 'ready') {
      await this.start();
      return;
    }
    if (page < 1 || page > this.state.totalPages) return;
    const slot = this.state.pages[page - 1];
    if (!slot || slot.status === 'loading' || slot.status === 'ready') return;
    this.commit(patchLayoutPage(this.state, page, { status: 'idle', error: undefined }));
    if (!this.priorityQueue.includes(page)) {
      this.priorityQueue.unshift(page);
    }
    if (page > this.targetEnd) this.targetEnd = page;
    await this.pumpQueue();
  }

  /** 记录实测图片宽高比并同步写回缓存。 */
  recordPageAspectRatio(page: number, width: number, height: number): void {
    if (!this.alive || this.state.status !== 'ready') return;
    const ratio = resolvePageAspectRatio(width, height);
    const updated = patchLayoutPage(this.state, page, { aspectRatio: ratio });
    if (updated !== this.state) {
      this.commit(updated);
    }
  }

  /** 取消所有未落盘回调（切文档 / 关闭查看器时调用）。 */
  cancel(): void {
    this.alive = false;
    this.priorityQueue = [];
  }

  private dequeueNextPage(): number | null {
    while (this.priorityQueue.length > 0) {
      const p = this.priorityQueue.shift()!;
      if (this.state.pages[p - 1]?.status === 'idle') return p;
    }
    return nextIdlePageInRange(this.state, this.targetEnd);
  }

  private async pumpQueue(): Promise<void> {
    if (this.pumping || !this.alive || this.state.status !== 'ready') return;
    this.pumping = true;
    try {
      while (this.alive && this.state.status === 'ready') {
        const page = this.dequeueNextPage();
        if (page === null) break;
        this.commit(patchLayoutPage(this.state, page, { status: 'loading', error: undefined }));
        try {
          const res = await this.readLayout(page);
          if (!this.alive) return;
          this.commit(
            patchLayoutPage(this.state, page, {
              status: 'ready',
              image: res.image,
              error: undefined,
            }),
          );
        } catch (e) {
          if (!this.alive) return;
          this.commit(
            patchLayoutPage(this.state, page, {
              status: 'error',
              error: e instanceof Error ? e.message : `第 ${page} 页加载失败`,
            }),
          );
        }
      }
    } finally {
      this.pumping = false;
    }
  }
}
