import type {AgentDeliverable} from './agent';
import type {ThemeMode} from '../design/tokens';
import {loadHapticPreference, loadHapticIntensity, setHapticEnabled, setHapticIntensity, type HapticIntensity} from '../design/haptics';
import {getOutpostAgentNative} from './outpostBridge';

interface LocalConfigNative {
  getRureaPaused(): Promise<boolean>;
  setRureaPaused(value: boolean): Promise<boolean>;
  listOutputs(): Promise<string>;
  deleteOutput(path: string): Promise<void>;
  openHtmlOutput(path: string, threadId: string | null): Promise<boolean>;
  previewOutput(path: string): Promise<string | null>;
  transferConfiguration(save: boolean, password: string, appearanceJson: string): Promise<string | null>;
  pendingAppearance(): Promise<string | null>;
  appliedAppearance(raw: string): Promise<void>;
}

const native = (): LocalConfigNative => getOutpostAgentNative<LocalConfigNative>()!;

export const localConfiguration = {
  paused: (): Promise<boolean> => native().getRureaPaused(),
  setPaused: (value: boolean): Promise<boolean> => native().setRureaPaused(value),
  outputs: async (): Promise<AgentDeliverable[]> => JSON.parse(await native().listOutputs()),
  deleteOutput: (path: string): Promise<void> => native().deleteOutput(path),
  openHtmlOutput: (path: string, threadId: string | null): Promise<boolean> => native().openHtmlOutput(path, threadId),
  preview: async (path: string): Promise<{image?: string; text?: string} | null> => {
    const raw = await native().previewOutput(path); return raw ? JSON.parse(raw) : null;
  },
  async transfer(save: boolean, password: string, theme: ThemeMode) {
    const haptics = await loadHapticPreference(); const intensity = await loadHapticIntensity();
    return native().transferConfiguration(save, password, JSON.stringify({theme, haptics, intensity})) as Promise<string | null>;
  },
  async applyAppearance(setMode: (mode: ThemeMode) => void | Promise<void>) {
    const raw = await native().pendingAppearance(); if (!raw) return;
    const style = JSON.parse(raw) as {theme: ThemeMode; haptics: boolean; intensity: HapticIntensity};
    await setHapticEnabled(style.haptics); await setHapticIntensity(style.intensity); await setMode(style.theme);
    await native().appliedAppearance(raw);
  },
};
