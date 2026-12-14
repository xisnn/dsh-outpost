/**
 * R26.3「小书架」跨对话共用状态：基于共享 `createPersistedAtom` 的外部订阅 + 持久化。
 *
 * 与 core/brand 同一套模式（useSyncExternalStore），不引入 Context，
 * 任何入口（聊天内链接 / 附件 / 产出卡 / 文件卡与文件库）收纳的文档都进同一个架子。
 *
 * 规则：
 *   - 只有 ✕ 会把一份文档从书架移除；书架永远不做上限淘汰；
 *   - 位置（停靠边 + 纵向偏移）持久化，重启后仍在原处；
 *   - 书架本身是纯数据，不含任何渲染逻辑。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  shelveEntry,
  unshelveEntry,
  type ShelfEntry,
  type ShelfSide,
} from './documentShelf';
import { createPersistedAtom } from './persistedAtom';

const SHELF_KEY = '{{SECRET_wq8m4k1d}}';
const SHELF_SIDE_KEY = '{{SECRET_t7c2pz9x}}';
const SHELF_OFFSET_KEY = '{{SECRET_r4v6nb2q}}';

export interface ShelfState {
  entries: readonly ShelfEntry[];
  side: ShelfSide;
  /** 相对可用纵向范围顶部的偏移（dp）。用偏移而不是绝对 y，键盘 / 输入条高度变化时不会漂。 */
  offsetY: number;
}

const defaultState: ShelfState = { entries: [], side: 'end', offsetY: 0 };

function readState(): Promise<ShelfState> {
  return AsyncStorage.multiGet([SHELF_KEY, SHELF_SIDE_KEY, SHELF_OFFSET_KEY])
    .then((pairs) => {
      const map = new Map(pairs);
      const raw = map.get(SHELF_KEY);
      let entries: ShelfEntry[] = [];
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) {
            entries = parsed
              .filter((item): item is { key?: unknown; name?: unknown; uri?: unknown } => Boolean(item) && typeof item === 'object')
              .map((item, index) => ({
                key: typeof item.key === 'string' ? item.key : '',
                name: typeof item.name === 'string' ? item.name : '',
                uri: typeof item.uri === 'string' ? item.uri : '',
                index,
              }))
              .filter((item) => item.key !== '' && item.name !== '');
          }
        } catch {
          entries = [];
        }
      }
      const side: ShelfSide = map.get(SHELF_SIDE_KEY) === 'start' ? 'start' : 'end';
      const offset = Number(map.get(SHELF_OFFSET_KEY));
      return {
        entries,
        side,
        offsetY: Number.isFinite(offset) && offset >= 0 ? offset : 0,
      };
    })
    .catch(() => defaultState);
}

let writes = Promise.resolve();
function writeState(next: ShelfState): Promise<void> {
  writes = writes
    .then(() =>
      AsyncStorage.multiSet([
        [SHELF_KEY, JSON.stringify(next.entries.map(({ key, name, uri }) => ({ key, name, uri })))],
        [SHELF_SIDE_KEY, next.side],
        [SHELF_OFFSET_KEY, String(Math.round(next.offsetY))],
      ]),
    )
    .catch(() => {
      // 持久化失败不影响当前会话内的书架；下次启动从旧值恢复。
    });
  return writes;
}

const atom = createPersistedAtom<ShelfState>({
  initial: defaultState,
  load: readState,
  save: writeState,
});

export function subscribeShelf(listener: () => void) {
  return atom.subscribe(listener);
}

export function getShelfSnapshot(): ShelfState {
  return atom.getSnapshot();
}

export function isShelfHydrated(): boolean {
  return atom.isHydrated();
}

export function hydrateShelf(): Promise<ShelfState> {
  return atom.hydrate();
}

async function persist(update: (state: ShelfState) => ShelfState): Promise<ShelfState> {
  if (!atom.isHydrated()) await atom.hydrate();
  return atom.set(update);
}

/** 收纳一份文档：同一文档只入架一次，保留原位置。 */
export function shelve(entry: { key: string; name: string; uri: string }): Promise<ShelfState> {
  return persist((state) => ({ ...state, entries: shelveEntry(state.entries, entry) }));
}

/** 只有 ✕ 会走这里：彻底移除该引用（源文件不动）。 */
export function unshelve(key: string): Promise<ShelfState> {
  return persist((state) => ({ ...state, entries: unshelveEntry(state.entries, key) }));
}

/** 记住停靠边与纵向位置。 */
export function rememberShelfPlacement(side: ShelfSide, offsetY: number): Promise<ShelfState> {
  const safeOffset = Number.isFinite(offsetY) && offsetY >= 0 ? offsetY : 0;
  const current = atom.getSnapshot();
  if (side === current.side && Math.round(safeOffset) === Math.round(current.offsetY)) {
    return Promise.resolve(current);
  }
  return persist((state) => ({ ...state, side, offsetY: safeOffset }));
}

/** 测试用：重置内存状态（不触碰存储）。 */
export function __resetShelfForTests(): void {
  atom.reset(defaultState);
}
