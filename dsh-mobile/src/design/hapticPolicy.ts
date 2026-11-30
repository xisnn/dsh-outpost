import type { HapticKind } from './haptics';

export const HAPTIC_STORAGE_KEY = 'rurea.interactionHaptics.v1';
export function shouldPerformHaptic(settingEnabled: boolean, kind: HapticKind | false | undefined, platform: string): kind is HapticKind {
  return settingEnabled && Boolean(kind) && platform === 'android';
}
