import AsyncStorage from '@react-native-async-storage/async-storage';
import { isBrandId, type BrandId } from '../design/tokens';
import { pickAttachments, pickSingleImage, type PickedFile } from '../core/picker';

export type RureaSceneMode = 'courtyard' | 'daylight' | 'auto';
export type ResolvedRureaScene = 'courtyard' | 'daylight';

export const DEFAULT_RUREA_SCENE_MODE: RureaSceneMode = 'courtyard';

export const RUREA_SCENE_OPTIONS: readonly {
  mode: RureaSceneMode;
  label: string;
  hint: string;
}[] = [
  { mode: 'courtyard', label: '庭院廊下', hint: '默认 · 静谧夜廊' },
  { mode: 'daylight', label: '柔光窗边', hint: '柔和日间光影' },
  { mode: 'auto', label: '随昼夜自动', hint: '06:30–17:30 日间' },
];

export type CallBackgroundSelection =
  | { kind: 'builtin'; brand: BrandId; renderMode?: 'live2d' | 'static'; scene?: RureaSceneMode }
  | { kind: 'custom'; uri: string; name: string };

export function isRureaSceneMode(value: unknown): value is RureaSceneMode {
  return value === 'courtyard' || value === 'daylight' || value === 'auto';
}

export function getRureaSceneMode(selection?: CallBackgroundSelection): RureaSceneMode {
  if (selection?.kind === 'builtin' && selection.brand === 'rurea' && isRureaSceneMode(selection.scene)) {
    return selection.scene;
  }
  return DEFAULT_RUREA_SCENE_MODE;
}

/** Resolve active scenic backdrop: 06:30-17:30 uses daylight window, night uses courtyard. */
export function resolveRureaScene(mode: RureaSceneMode, now?: Date | number): ResolvedRureaScene {
  if (mode === 'daylight') return 'daylight';
  if (mode === 'courtyard') return 'courtyard';
  let hour: number;
  if (typeof now === 'number' && Number.isFinite(now)) {
    hour = ((now % 24) + 24) % 24;
  } else {
    const date = now instanceof Date ? now : new Date();
    hour = date.getHours() + date.getMinutes() / 60;
  }
  return hour >= 6.5 && hour < 17.5 ? 'daylight' : 'courtyard';
}

export const VOICE_CALL_BACKGROUND_KEY = '@dsh/voiceCallBackground';
export const MAX_CALL_BACKGROUND_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);

type BlobFs = {
  dirs: { DocumentDir: string };
  mkdir(path: string): Promise<void>;
  cp(path: string, destination: string): Promise<unknown>;
  stat(path: string): Promise<{ size: number }>;
  unlink(path: string): Promise<unknown>;
  exists?: (path: string) => Promise<boolean>;
  ls?: (path: string) => Promise<string[]>;
};
type BlobModule = {
  fs: BlobFs;
  MediaCollection?: { copyToInternal?: (uri: string, destination: string) => Promise<unknown> };
};

function getBlobModule(): BlobModule {
  // Keep the picker and storage path loadable in JS-only tests and desktop tooling.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('react-native-blob-util') as BlobModule | { default: BlobModule };
  return 'default' in mod ? mod.default : mod;
}

export function extensionForCallBackground(name: string, mime: string | undefined): string | null {
  const fromName = name.toLowerCase().split('.').pop() ?? '';
  if (ALLOWED_EXTENSIONS.has(fromName)) return fromName;
  const fromMime = String(mime ?? '').toLowerCase();
  if (fromMime === 'image/jpeg' || fromMime === 'image/jpg') return 'jpg';
  if (fromMime === 'image/png') return 'png';
  if (fromMime === 'image/webp') return 'webp';
  if (fromMime === 'image/gif') return 'gif';
  return null;
}

function isSelection(value: unknown): value is CallBackgroundSelection {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (item.kind === 'builtin') {
    return isBrandId(item.brand) &&
      (item.renderMode === undefined || item.renderMode === 'static' || item.renderMode === 'live2d') &&
      (item.scene === undefined || isRureaSceneMode(item.scene));
  }
  return (
    item.kind === 'custom' &&
    typeof item.uri === 'string' &&
    item.uri.startsWith('file://') &&
    typeof item.name === 'string'
  );
}

function barePath(uri: string): string {
  return uri.startsWith('file://') ? decodeURIComponent(uri.slice('file://'.length)) : uri;
}

export async function loadCallBackground(defaultBrand: BrandId): Promise<CallBackgroundSelection> {
  try {
    const raw = await AsyncStorage.getItem(VOICE_CALL_BACKGROUND_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isSelection(parsed)) {
        if (parsed.kind === 'custom') {
          try {
            const fs = getBlobModule().fs;
            if (typeof fs.exists === 'function') {
              const ok = await fs.exists(barePath(parsed.uri));
              if (!ok) return { kind: 'builtin', brand: defaultBrand };
            }
          } catch {
            // In JS-only tests without native blob-util, preserve the stored selection.
          }
        }
        return parsed;
      }
    }
  } catch {
    // A corrupt preference should fall back to the current brand.
  }
  return { kind: 'builtin', brand: defaultBrand };
}

export async function saveCallBackground(selection: CallBackgroundSelection): Promise<void> {
  await AsyncStorage.setItem(VOICE_CALL_BACKGROUND_KEY, JSON.stringify(selection));
}

export async function resetCallBackground(defaultBrand: BrandId): Promise<CallBackgroundSelection> {
  if (typeof AsyncStorage.removeItem === 'function') {
    await AsyncStorage.removeItem(VOICE_CALL_BACKGROUND_KEY);
  } else {
    await saveCallBackground({ kind: 'builtin', brand: defaultBrand });
  }
  return { kind: 'builtin', brand: defaultBrand };
}

async function pickBackgroundFile(): Promise<PickedFile | null> {
  if (typeof pickSingleImage === 'function') return pickSingleImage();
  const [picked] = await pickAttachments('images', 'import');
  return picked ?? null;
}

/** Copy a picker result into app-private storage before persisting its URI. */
export async function importCallBackground(): Promise<CallBackgroundSelection | null> {
  const picked = await pickBackgroundFile();
  if (!picked) return null;
  const extension = extensionForCallBackground(picked.name, picked.mime);
  if (!extension) throw new Error('仅支持 JPG、PNG、WebP 或 GIF 图片');
  const source = String(picked.uri ?? '');
  if (!source) throw new Error('无法读取所选图片');
  const blob = getBlobModule();
  const fs = blob.fs;
  const dir = `${fs.dirs.DocumentDir}/voice-call-backgrounds`;
  await fs.mkdir(dir).catch(() => undefined);
  const filename = `background-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${extension}`;
  const target = `${dir}/${filename}`;
  try {
    if (source.startsWith('content://')) {
      const copyContent = blob.MediaCollection?.copyToInternal;
      if (copyContent) await copyContent(source, target);
      else await fs.cp(source, target);
    } else {
      await fs.cp(barePath(source), target);
    }
    const stat = await fs.stat(target);
    if (!Number.isFinite(stat.size) || stat.size <= 0 || stat.size > MAX_CALL_BACKGROUND_BYTES) {
      throw new Error('图片大小需在 20 MB 以内');
    }
    const selection: CallBackgroundSelection = {
      kind: 'custom',
      uri: `file://${target}`,
      name: picked.name || `background.${extension}`,
    };
    await saveCallBackground(selection);
    if (typeof fs.ls === 'function') {
      const entries = await fs.ls(dir).catch(() => []);
      await Promise.all(
        entries
          .filter((entry) => entry !== filename)
          .map((entry) => fs.unlink(`${dir}/${entry}`).catch(() => undefined)),
      );
    }
    return selection;
  } catch (error) {
    await fs.unlink(target).catch(() => undefined);
    throw error;
  }
}
