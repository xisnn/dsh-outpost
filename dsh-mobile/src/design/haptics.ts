import { NativeModules, Platform } from 'react-native';
import { HAPTIC_STORAGE_KEY, shouldPerformHaptic } from './hapticPolicy';

export type HapticKind = 'tick' | 'tap' | 'longPress' | 'confirm' | 'reject';
const STORAGE_KEY = HAPTIC_STORAGE_KEY;
let enabled = true;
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
    const stored = await getStorage()?.getItem(STORAGE_KEY);
    enabled = stored !== 'false';
  } catch { enabled = true; }
  loaded = true;
  return enabled;
}

export async function setHapticEnabled(next: boolean): Promise<void> {
  enabled = next;
  loaded = true;
  await getStorage()?.setItem(STORAGE_KEY, String(next));
}

export function haptic(kind: HapticKind | false | undefined): void {
  if (!loaded) void loadHapticPreference();
  if (!shouldPerformHaptic(enabled, kind, Platform.OS)) return;
  NativeModules.RureaHaptics?.perform?.(kind);
}

export { HAPTIC_STORAGE_KEY, shouldPerformHaptic };
