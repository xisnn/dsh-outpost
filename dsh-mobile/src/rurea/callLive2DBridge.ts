import type { CallState } from '../core/voiceCall';
import type { BrandId } from '../design/tokens';
import {
  DEFAULT_RUREA_SCENE_MODE,
  isRureaSceneMode,
  type CallBackgroundSelection,
  type ResolvedRureaScene,
  type RureaSceneMode,
} from './callBackgroundStore';

export type Live2DCallMode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'interrupted';

export interface Live2DReadyEvent {
  type: 'ready';
  loadMs: number;
  activeBackground: ResolvedRureaScene;
  backgroundMode: RureaSceneMode;
  bundleBytes: number;
  layerCount: number;
  renderer: string;
}

export interface Live2DStateChangedEvent {
  type: 'stateChanged';
  mode: Live2DCallMode;
  activeBackground: ResolvedRureaScene;
  backgroundMode: RureaSceneMode;
  paused: boolean;
  reducedMotion: boolean;
  customBackgroundActive: boolean;
}

export interface Live2DErrorEvent {
  type: 'error';
  code: string;
  message: string;
  recoverable: boolean;
}

export type Live2DBridgeEvent = Live2DReadyEvent | Live2DStateChangedEvent | Live2DErrorEvent;

export type Live2DHostCommand =
  | { type: 'setCallState'; mode: Live2DCallMode }
  | { type: 'interrupt' }
  | { type: 'pushAudioLevel'; level: number; form?: number }
  | { type: 'setBackgroundMode'; mode: RureaSceneMode; hourOverride?: number; customBackgroundActive?: boolean }
  | { type: 'setCustomBackground'; active: boolean }
  | { type: 'setPaused'; paused: boolean }
  | { type: 'setReducedMotion'; enabled: boolean };

export const LIVE2D_READY_TIMEOUT_MS = 12000;
export const LIVE2D_AUDIO_THROTTLE_MS = 33;
export const LIVE2D_ASSET_ORIGIN = 'https://appassets.androidplatform.net';
export const LIVE2D_ASSET_PATH = '/assets/rurea-webgl2/index.html';

const VALID_MODES = new Set<Live2DCallMode>(['idle', 'listening', 'thinking', 'speaking', 'interrupted']);

export function mapVoiceCallStateToLive2D(state: CallState, prevState?: CallState): Live2DCallMode {
  if (prevState === 'Speaking' && state === 'Listening') return 'interrupted';
  switch (state) {
    case 'Speaking':
      return 'speaking';
    case 'Thinking':
      return 'thinking';
    case 'Listening':
      return 'listening';
    default:
      return 'idle';
  }
}

export function buildLive2DAssetUrl(scene: RureaSceneMode = DEFAULT_RUREA_SCENE_MODE): string {
  const safe = isRureaSceneMode(scene) ? scene : DEFAULT_RUREA_SCENE_MODE;
  return `${LIVE2D_ASSET_ORIGIN}${LIVE2D_ASSET_PATH}?embed=1&bg=${safe}`;
}

export function serializeLive2DCommand(cmd: Live2DHostCommand): string {
  switch (cmd.type) {
    case 'pushAudioLevel': {
      const level = Number.isFinite(cmd.level) ? Math.max(0, Math.min(1, cmd.level)) : 0;
      const form =
        typeof cmd.form === 'number' && Number.isFinite(cmd.form)
          ? Math.max(-1, Math.min(1, cmd.form))
          : undefined;
      return JSON.stringify(form === undefined ? { type: 'pushAudioLevel', level } : { type: 'pushAudioLevel', level, form });
    }
    case 'setCallState': {
      const mode = VALID_MODES.has(cmd.mode) ? cmd.mode : 'idle';
      return JSON.stringify({ type: 'setCallState', mode });
    }
    case 'setBackgroundMode': {
      const mode = isRureaSceneMode(cmd.mode) ? cmd.mode : DEFAULT_RUREA_SCENE_MODE;
      return JSON.stringify({
        type: 'setBackgroundMode',
        mode,
        ...(typeof cmd.hourOverride === 'number' && Number.isFinite(cmd.hourOverride) ? { hourOverride: cmd.hourOverride } : {}),
        ...(typeof cmd.customBackgroundActive === 'boolean' ? { customBackgroundActive: cmd.customBackgroundActive } : {}),
      });
    }
    case 'setCustomBackground':
      return JSON.stringify({ type: 'setCustomBackground', active: Boolean(cmd.active) });
    case 'setPaused':
      return JSON.stringify({ type: 'setPaused', paused: Boolean(cmd.paused) });
    case 'setReducedMotion':
      return JSON.stringify({ type: 'setReducedMotion', enabled: Boolean(cmd.enabled) });
    case 'interrupt':
      return JSON.stringify({ type: 'interrupt' });
  }
}

export function parseLive2DBridgeEvent(raw: string): Live2DBridgeEvent | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  const activeBackground: ResolvedRureaScene = obj.activeBackground === 'daylight' ? 'daylight' : 'courtyard';
  const backgroundMode: RureaSceneMode = isRureaSceneMode(obj.backgroundMode)
    ? obj.backgroundMode
    : DEFAULT_RUREA_SCENE_MODE;

  if (obj.type === 'ready') {
    return {
      type: 'ready',
      loadMs: typeof obj.loadMs === 'number' && Number.isFinite(obj.loadMs) ? obj.loadMs : 0,
      activeBackground,
      backgroundMode,
      bundleBytes: typeof obj.bundleBytes === 'number' && Number.isFinite(obj.bundleBytes) ? obj.bundleBytes : 0,
      layerCount: typeof obj.layerCount === 'number' && Number.isFinite(obj.layerCount) ? obj.layerCount : 0,
      renderer: typeof obj.renderer === 'string' && obj.renderer ? obj.renderer : 'WebGL2',
    };
  }
  if (obj.type === 'stateChanged') {
    const mode = typeof obj.mode === 'string' && VALID_MODES.has(obj.mode as Live2DCallMode)
      ? (obj.mode as Live2DCallMode)
      : 'idle';
    return {
      type: 'stateChanged',
      mode,
      activeBackground,
      backgroundMode,
      paused: Boolean(obj.paused),
      reducedMotion: Boolean(obj.reducedMotion),
      customBackgroundActive: Boolean(obj.customBackgroundActive),
    };
  }
  if (obj.type === 'error') {
    return {
      type: 'error',
      code: typeof obj.code === 'string' && obj.code ? obj.code : 'UNKNOWN',
      message: typeof obj.message === 'string' ? obj.message : '',
      recoverable: Boolean(obj.recoverable),
    };
  }
  return null;
}

export function shouldUseLive2DPortrait(opts: {
  platform?: string;
  hasNativeView: boolean;
  brand: BrandId;
  background?: CallBackgroundSelection;
  failed: boolean;
}): boolean {
  if (opts.platform !== 'android' || !opts.hasNativeView || opts.failed) return false;
  if (opts.background?.kind === 'custom' || opts.background?.renderMode === 'static') return false;
  const portraitBrand = opts.background?.kind === 'builtin' ? opts.background.brand : opts.brand;
  return portraitBrand === 'rurea';
}

export function resolveVoiceCallDarkChrome(opts: {
  isDark: boolean;
  brand: BrandId;
  background?: CallBackgroundSelection;
  live2dReady: boolean;
  live2dFailed?: boolean;
  activeScene: ResolvedRureaScene | null;
}): boolean {
  if (!opts.live2dReady || opts.live2dFailed || !opts.activeScene || opts.background?.kind === 'custom' || opts.background?.renderMode === 'static') {
    return opts.isDark;
  }
  const portraitBrand = opts.background?.kind === 'builtin' ? opts.background.brand : opts.brand;
  if (portraitBrand !== 'rurea') return opts.isDark;
  return opts.activeScene !== 'daylight';
}
