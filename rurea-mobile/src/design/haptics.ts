import { NativeModules, Platform } from 'react-native';
import {
  HAPTIC_INTENSITY_STORAGE_KEY,
  HAPTIC_STORAGE_KEY,
  normalizeHapticIntensity,
  shouldPerformHaptic,
  type HapticIntensity,
} from './hapticPolicy';

export type HapticKind = 'tick' | 'tap' | 'longPress' | 'confirm' | 'reject';
export type { HapticIntensity };

const STORAGE_KEY = HAPTIC_STORAGE_KEY;
const INTENSITY_KEY = HAPTIC_INTENSITY_STORAGE_KEY;
let enabled = true;
let intensity: HapticIntensity = 'standard';
let loaded = false;
type Storage = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> };
let storage: Storage | null | undefined;
function getStorage(): Storage | null {
  if (storage !== undefined) return storage;
  try { storage = require('@react-native-async-storage/async-storage').default as Storage; }
  catch { storage = null; }
  return storage;
}

export async function loadHapticPreference(): Promise<boolean> {
  try {
    const store = getStorage();
    const [storedEnabled, storedIntensity] = await Promise.all([
      store?.getItem(STORAGE_KEY) ?? Promise.resolve(null),
      store?.getItem(INTENSITY_KEY) ?? Promise.resolve(null),
    ]);
    enabled = storedEnabled !== 'false';
    intensity = normalizeHapticIntensity(storedIntensity);
  } catch {
    enabled = true;
    intensity = 'standard';
  }
  loaded = true;
  return enabled;
}

export async function loadHapticIntensity(): Promise<HapticIntensity> {
  if (!loaded) await loadHapticPreference();
  return intensity;
}

export async function setHapticEnabled(next: boolean): Promise<void> {
  enabled = next;
  loaded = true;
  await getStorage()?.setItem(STORAGE_KEY, String(next));
}

export async function setHapticIntensity(next: HapticIntensity): Promise<void> {
  intensity = normalizeHapticIntensity(next);
  loaded = true;
  await getStorage()?.setItem(INTENSITY_KEY, intensity);
}

export function haptic(kind: HapticKind | false | undefined): void {
  if (!loaded) void loadHapticPreference();
  if (!shouldPerformHaptic(enabled, kind, Platform.OS)) return;
  if (typeof NativeModules.RureaHaptics?.performWithIntensity === 'function') {
    NativeModules.RureaHaptics.performWithIntensity(kind, intensity);
  } else {
    NativeModules.RureaHaptics?.perform?.(kind);
  }
}

export {
  HAPTIC_INTENSITY_STORAGE_KEY,
  HAPTIC_STORAGE_KEY,
  normalizeHapticIntensity,
  shouldPerformHaptic,
};
