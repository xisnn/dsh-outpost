import {NativeModules} from 'react-native';
import type {AgentDeliverable} from './agent';
import type {ThemeMode} from '../design/tokens';
import {loadHapticPreference, loadHapticIntensity, setHapticEnabled, setHapticIntensity, type HapticIntensity} from '../design/haptics';

const native = NativeModules?.OutpostAgent;
export const localConfiguration = {
  paused: (): Promise<boolean> => native.getRureaPaused(),
  setPaused: (value: boolean): Promise<boolean> => native.setRureaPaused(value),
  outputs: async (): Promise<AgentDeliverable[]> => JSON.parse(await native.listOutputs()),
  deleteOutput: (path: string): Promise<void> => native.deleteOutput(path),
  preview: async (path: string): Promise<{image?: string; text?: string} | null> => {
    const raw = await native.previewOutput(path); return raw ? JSON.parse(raw) : null;
  },
  async transfer(save: boolean, password: string, theme: ThemeMode) {
    const haptics = await loadHapticPreference(); const intensity = await loadHapticIntensity();
    return native.transferConfiguration(save, password, JSON.stringify({theme, haptics, intensity})) as Promise<string | null>;
  },
  async applyAppearance(setMode: (mode: ThemeMode) => void | Promise<void>) {
    const raw = await native.pendingAppearance(); if (!raw) return;
    const style = JSON.parse(raw) as {theme: ThemeMode; haptics: boolean; intensity: HapticIntensity};
    await setHapticEnabled(style.haptics); await setHapticIntensity(style.intensity); await setMode(style.theme);
    await native.appliedAppearance(raw);
  },
};
