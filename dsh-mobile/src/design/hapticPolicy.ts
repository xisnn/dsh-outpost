import type { HapticKind } from './haptics';

export type HapticIntensity = 'gentle' | 'standard' | 'crisp';

export const HAPTIC_STORAGE_KEY = 'rurea.interactionHaptics.v1';
export const HAPTIC_INTENSITY_STORAGE_KEY = 'rurea.interactionHapticsIntensity.v1';

export function normalizeHapticIntensity(raw: string | null | undefined): HapticIntensity {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === 'gentle' || value === 'standard' || value === 'crisp') return value;
  return 'standard';
}

export function shouldPerformHaptic(settingEnabled: boolean, kind: HapticKind | false | undefined, platform: string): kind is HapticKind {
  return settingEnabled && Boolean(kind) && platform === 'android';
}
