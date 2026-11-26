/**
 * Pure state & timing helpers for the Rurea splash screen (aligned with HotaruSplashOverlay).
 */
export const RUREA_SPLASH_TIMING = {
  minShowcaseMs: 1150,
  maxShowcaseMs: 1650,
  exitFadeMs: 340,
  revealMs: 820,
  titleDelayMs: 240,
} as const;

export const RUREA_SPLASH_PALETTE = {
  bg: '#F9EFF0',
  ink: '#464258',
  subtitle: '#6D6680',
  wisteria: '#756497',
  fireflyGold: '#F7D291',
  fireflyCore: '#FFFDF8',
  starBlue: '#A8C4F0',
  petalRose: 'rgba(238, 178, 192, 0.72)',
  readyMint: '#5F8575',
  pillBg: 'rgba(255, 255, 255, 0.88)',
  pillBorder: 'rgba(117, 100, 151, 0.20)',
} as const;

export function resolveRureaSplashWhisper(ready: boolean): string {
  return ready ? 'Rurea 已就绪 · 萤火与剑意连通' : '正在唤醒萤火与 Rurea…';
}

export function shouldDismissRureaSplash(elapsedMs: number, ready: boolean): boolean {
  if (elapsedMs < RUREA_SPLASH_TIMING.minShowcaseMs) return false;
  return ready || elapsedMs >= RUREA_SPLASH_TIMING.maxShowcaseMs;
}
