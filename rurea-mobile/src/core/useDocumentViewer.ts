/**
 * R26.3 文档查看器 + 小书架的跨组件状态：极简外部订阅（与 core/brand / documentShelfStore 同构）。
 *
 * 文档的四个真实入口（聊天内链接、附件、产出卡、文件卡/文件库）分散在组件树深处，
 * 靠逐层传 props 接线既侵入又容易漏。这里用模块级状态 + useSyncExternalStore：
 *   - 任何入口在自己的 onPress 里调用 `openDocument(...)`；
 *   - 宿主（挂在 App 根部）订阅状态，渲染唯一的悬浮查看器；
 *   - 小书架只在聊天页显示（宿主按当前页面决定）。
 *
 * 规则（对应用户确认的语义）：
 *   - 点开文档 → 从点击位置展开到屏幕正中（浮卡）；
 *   - 点卡片外空白处 / 菜单「收纳到书架」 → 折页收进小书架；
 *   - ✕ → 从查看器与书架彻底移除该引用，源文件保留；
 *   - 从原链接再次点开已收纳的文档 → 不重复入架，从书架上那本书的位置展开。
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import {
  findShelfEntry,
  shelfKeyOf,
  type ShelfEntry,
  type ShelfRect,
} from './documentShelf';
import {
  getShelfSnapshot,
  hydrateShelf,
  shelve,
  subscribeShelf,
  unshelve,
} from './documentShelfStore';
import { agentClient } from './agent';
import { consumeTapPoint, tapPointToRect } from './tapPoint';

export interface DocumentEntry {
  /** 文件名（展示用） */
  name: string;
  /** 打开所需的 uri（本地缓存路径或工作区相对路径） */
  uri: string;
  /** 可选的 Office 文件 base64 读取器；调用方需保持引用稳定 */
  readBytes?: () => Promise<string>;
  readLayout?: (page: number) => ReturnType<typeof agentClient.officePreview>;
  /** 转发（系统分享面板） */
  onShare?: () => void | Promise<unknown>;
  /** 保存到手机 */
  onSave?: () => void | Promise<unknown>;
  /** 读取失败时重新下载并打开 */
  onRetry?: () => void;
}

interface ViewerState {
  open: DocumentEntry | null;
  originRect: ShelfRect | null;
}

const closed: ViewerState = { open: null, originRect: null };

let current: ViewerState = closed;
const listeners = new Set<() => void>();

function publish(next: ViewerState) {
  current = next;
  listeners.forEach((listener) => listener());
}

function subscribeViewer(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getViewerSnapshot(): ViewerState {
  return current;
}

/** Mounted shelf supplies the visible slot after accounting for placement and scroll. */
let locateBook: ((index: number) => ShelfRect | null) | null = null;
export function registerShelfLayout(locate: NonNullable<typeof locateBook>) {
  locateBook = locate;
  return () => { if (locateBook === locate) locateBook = null; };
}

export function workspaceDocument(name: string, uri: string): DocumentEntry {
  return { name, uri,
    readBytes: () => agentClient.readWorkspaceDocument(uri),
    readLayout: /\.(docx|xlsx|pptx)$/i.test(name) ? page => agentClient.officePreview(uri, page) : undefined,
    onShare: () => agentClient.shareWorkspaceDocument(uri),
    onSave: () => agentClient.saveWorkspaceDocument(uri),
  };
}

export function openDocument(entry: DocumentEntry, originRect?: ShelfRect | null): void {
  const tap = tapPointToRect(consumeTapPoint());
  const existing = findShelfEntry(getShelfSnapshot().entries, shelfKeyOf(entry.uri, entry.name));
  const slot = existing ? locateBook?.(existing.index) : null;
  publish({ open: entry, originRect: slot ?? originRect ?? tap });
}

export function openFromShelf(entry: ShelfEntry, from: ShelfRect): void {
  // Older shelves store workspace documents as relative paths and imports as absolute URIs.
  const source = /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(entry.uri)
    ? { name: entry.name, uri: entry.uri } : workspaceDocument(entry.name, entry.uri);
  publish({ open: source, originRect: from });
}

export function stowDocument(): void {
  const entry = current.open;
  if (!entry) return;
  const key = shelfKeyOf(entry.uri, entry.name);
  const list = getShelfSnapshot().entries;
  const index = findShelfEntry(list, key)?.index ?? list.length;
  void shelve({ key, name: entry.name, uri: entry.uri });
  publish({ open: null, originRect: locateBook?.(index) ?? current.originRect });
}

/** ✕：从查看器与书架彻底移除该引用（源文件不动）。 */
export function dismissDocument(): void {
  const open = current.open;
  publish(closed);
  if (!open) return;
  const key = shelfKeyOf(open.uri, open.name);
  if (!key) return;
  void unshelve(key);
}

export interface DocumentViewerController {
  open: DocumentEntry | null;
  originRect: ShelfRect | null;
  entries: readonly ShelfEntry[];
  shelved: boolean;
  stow: () => void;
  dismiss: () => void;
  openFromShelf: (entry: ShelfEntry, from: ShelfRect) => void;
}

/** 宿主用：订阅查看器与书架状态。 */
export function useDocumentViewer(): DocumentViewerController {
  const viewer = useSyncExternalStore(subscribeViewer, getViewerSnapshot, getViewerSnapshot);
  const { entries } = useSyncExternalStore(subscribeShelf, getShelfSnapshot, getShelfSnapshot);

  useEffect(() => {
    void hydrateShelf();
  }, []);

  const shelved = useMemo(() => {
    if (!viewer.open) return false;
    return Boolean(findShelfEntry(entries, shelfKeyOf(viewer.open.uri, viewer.open.name)));
  }, [entries, viewer.open]);

  const stow = useCallback(() => stowDocument(), []);
  const dismiss = useCallback(() => dismissDocument(), []);
  const openShelf = useCallback((entry: ShelfEntry, from: ShelfRect) => openFromShelf(entry, from), []);

  return {
    open: viewer.open,
    originRect: viewer.originRect,
    entries,
    shelved,
    stow,
    dismiss,
    openFromShelf: openShelf,
  };
}

/** 测试用：重置内存状态（不触碰存储）。 */
export function __resetViewerForTests(): void {
  publish(closed);
}
