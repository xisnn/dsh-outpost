import { RUREA_SPLASH_PALETTE } from './rureaSplash';

export function resolveSplashStatusBar(params: {
  splashActive: boolean;
  isDark: boolean;
  themeBg: string;
}): { barStyle: 'dark-content' | 'light-content'; backgroundColor: string } {
  if (params.splashActive) {
    return {
      barStyle: 'dark-content',
      backgroundColor: RUREA_SPLASH_PALETTE.bg,
    };
  }
  return {
    barStyle: params.isDark ? 'light-content' : 'dark-content',
    backgroundColor: params.themeBg,
  };
}
