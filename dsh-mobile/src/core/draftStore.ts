import { useSyncExternalStore } from 'react';
import type { AgentAttachment } from './agent';
import { createSingleKeyAtom } from './persistedAtom';

export const COMPOSER_DRAFT_STORAGE_KEY = 'rurea.composerDrafts.v1';

const MAX_THREADS = 24;
const MAX_DRAFT_CHARS = 12_000;

export interface ComposerDraftEntry {
  text: string;
  files: AgentAttachment[];
  updatedAt: number;
}

export type ComposerDraftMap = Record<string, ComposerDraftEntry>;

const EMPTY_DRAFT: { text: string; files: AgentAttachment[] } = { text: '', files: [] };

function sanitizeAttachment(raw: unknown): AgentAttachment | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== 'string' || typeof item.name !== 'string') return null;
  const kind = item.kind === 'image' ? 'image' : 'file';
  return {
    id: item.id,
    name: item.name,
    kind,
    mimeType: typeof item.mimeType === 'string' ? item.mimeType : 'application/octet-stream',
    sizeBytes: typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) ? item.sizeBytes : 0,
    localPath: typeof item.localPath === 'string' ? item.localPath : '',
    uri: typeof item.uri === 'string' ? item.uri : '',
    ...(typeof item.width === 'number' && Number.isFinite(item.width) ? { width: item.width } : {}),
    ...(typeof item.height === 'number' && Number.isFinite(item.height) ? { height: item.height } : {}),
    ...(typeof item.pageCount === 'number' && Number.isFinite(item.pageCount) ? { pageCount: item.pageCount } : {}),
    ...(typeof item.workspacePath === 'string' ? { workspacePath: item.workspacePath } : {}),
    ...(typeof item.screenSourcePackage === 'string' ? { screenSourcePackage: item.screenSourcePackage } : {}),
    ...(typeof item.screenSummary === 'string' ? { screenSummary: item.screenSummary } : {}),
  };
}

function parseDraftMap(raw: string | null): ComposerDraftMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const next: ComposerDraftMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key || !value || typeof value !== 'object') continue;
      const entry = value as Record<string, unknown>;
      const text = typeof entry.text === 'string' ? entry.text.slice(0, MAX_DRAFT_CHARS) : '';
      const files = Array.isArray(entry.files)
        ? entry.files.map(sanitizeAttachment).filter((f): f is AgentAttachment => f !== null)
        : [];
      if (!text && files.length === 0) continue;
      next[key] = {
        text,
        files,
        updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
      };
    }
    return pruneDraftMap(next);
  } catch {
    return {};
  }
}

function pruneDraftMap(map: ComposerDraftMap): ComposerDraftMap {
  const entries = Object.entries(map);
  if (entries.length <= MAX_THREADS) return map;
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  return Object.fromEntries(entries.slice(0, MAX_THREADS));
}

const atom = createSingleKeyAtom<ComposerDraftMap>({
  key: COMPOSER_DRAFT_STORAGE_KEY,
  initial: () => ({}),
  parse: parseDraftMap,
  serialize: (map) => (Object.keys(map).length === 0 ? null : JSON.stringify(map)),
});

export const hydrateDrafts = () => atom.hydrate();
export const subscribeDrafts = (listener: () => void) => atom.subscribe(listener);
export const getDraftMapSnapshot = (): ComposerDraftMap => atom.getSnapshot();
export const isDraftStoreHydrated = (): boolean => atom.isHydrated();

export function getThreadDraft(sessionKey: string): { text: string; files: AgentAttachment[] } {
  const entry = atom.getSnapshot()[sessionKey];
  if (!entry) return EMPTY_DRAFT;
  return { text: entry.text, files: entry.files };
}

export async function saveThreadDraft(
  sessionKey: string,
  text: string,
  files: readonly AgentAttachment[],
  now = Date.now(),
): Promise<void> {
  if (!sessionKey) return;
  const trimmedText = text.slice(0, MAX_DRAFT_CHARS);
  const nextFiles = files.length > 0 ? [...files] : [];
  await atom.set((prev) => {
    const existing = prev[sessionKey];
    if (!trimmedText && nextFiles.length === 0) {
      if (!existing) return prev;
      const copy = { ...prev };
      delete copy[sessionKey];
      return copy;
    }
    if (
      existing &&
      existing.text === trimmedText &&
      existing.files.length === nextFiles.length &&
      existing.files.every((f, i) => f.id === nextFiles[i]?.id && f.localPath === nextFiles[i]?.localPath)
    ) {
      return prev;
    }
    return pruneDraftMap({
      ...prev,
      [sessionKey]: { text: trimmedText, files: nextFiles, updatedAt: now },
    });
  });
}

export async function clearThreadDraft(sessionKey: string): Promise<void> {
  await saveThreadDraft(sessionKey, '', []);
}

export function useThreadDraft(sessionKey: string): { text: string; files: AgentAttachment[] } {
  const map = useSyncExternalStore(subscribeDrafts, getDraftMapSnapshot, getDraftMapSnapshot);
  const entry = map[sessionKey];
  return entry ? { text: entry.text, files: entry.files } : EMPTY_DRAFT;
}

export function __resetDraftStoreForTests(): void {
  atom.reset({});
}
