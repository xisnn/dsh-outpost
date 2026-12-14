export const RUREA_AVATAR_TIMING = {
  floatCycleMs: 3600,
  orbitCycleMs: 14000,
  sparkCycleMs: 2600,
  petalCycleMs: 6800,
  tapRippleMs: 620,
  tapBlinkMs: 210,
  activePulseCycleMs: 1150,
  whisperVisibleMs: 2600,
} as const;

export const RUREA_AVATAR_TAP_WHISPERS = [
  '萤火在侧，有什么想交给我处理？',
  '轻声唤我一句，随时为你亮剑启程。',
  '每一步关键操作，都会先经你确认。',
  '风起花落之时，本机任务已准备就绪。',
  '我在听——直接说想做的事就好。',
] as const;

export type RureaAvatarActivityState = 'idle' | 'active' | 'unconfigured';

export interface RureaAvatarAuraTone {
  state: RureaAvatarActivityState;
  ringRole: 'borderStrong' | 'gold' | 'sakura';
  haloRole: 'brandWash' | 'goldWash' | 'sakuraWash';
  dotRole: 'success' | 'gold' | 'warning';
}

export function pickNextAvatarWhisper(previousIndex: number): { index: number; text: string } {
  const total = RUREA_AVATAR_TAP_WHISPERS.length;
  if (!Number.isFinite(previousIndex) || previousIndex < 0) {
    return { index: 0, text: RUREA_AVATAR_TAP_WHISPERS[0] };
  }
  const nextIndex = (Math.floor(previousIndex) + 1) % total;
  return { index: nextIndex, text: RUREA_AVATAR_TAP_WHISPERS[nextIndex] };
}

export function resolveAvatarAuraTone(state: RureaAvatarActivityState): RureaAvatarAuraTone {
  switch (state) {
    case 'active':
      return {
        state,
        ringRole: 'gold',
        haloRole: 'goldWash',
        dotRole: 'gold',
      };
    case 'unconfigured':
      return {
        state,
        ringRole: 'sakura',
        haloRole: 'sakuraWash',
        dotRole: 'warning',
      };
    default:
      return {
        state: 'idle',
        ringRole: 'borderStrong',
        haloRole: 'brandWash',
        dotRole: 'success',
      };
  }
}
