/**
 * 双品牌开屏浅纸底色与可读性令牌（R27.9.1 方案 A）：
 *
 * 无论浅色还是暗黑模式，开屏层始终与对应品牌 1:1 浅底插画的原生浅纸边缘严格同色：
 * - Rurea：#F9EFF0（与 rurea-splash.jpg 上下羽化边缘及原生 @color/splash_background 逐像素一致）；
 * - Hotaru：#F4E4E5（与 hotaru-splash.jpg 原生浅樱宣纸天空及上下羽化边缘逐像素一致）。
 *
 * 避免暗黑模式下出现「上下黑边 + 中间白方块」以及原生 SplashActivity 到 RN 开屏的白→黑闪跳，
 * 同时确保开屏期间状态栏图标（dark-content）与底部标语/呼吸胶囊在任何系统主题下清晰可读。
 */
import type { BrandId } from '../design/tokens';
import { RUREA_SPLASH_PALETTE } from './rureaSplash';

export interface BrandSplashSurface {
  readonly bg: string;
  readonly ink: string;
  readonly subtitle: string;
  readonly pillBg: string;
  readonly pillBorder: string;
  readonly statusBarStyle: 'dark-content';
}

export const BRAND_SPLASH_SURFACES: Record<BrandId, BrandSplashSurface> = {
  rurea: {
    bg: RUREA_SPLASH_PALETTE.bg,
    ink: RUREA_SPLASH_PALETTE.ink,
    subtitle: RUREA_SPLASH_PALETTE.subtitle,
    pillBg: RUREA_SPLASH_PALETTE.pillBg,
    pillBorder: RUREA_SPLASH_PALETTE.pillBorder,
    statusBarStyle: 'dark-content',
  },
  hotaru: {
    bg: '#F4E4E5',
    ink: '#3B2533',
    subtitle: '#634958',
    pillBg: 'rgba(255, 252, 253, 0.88)',
    pillBorder: 'rgba(161, 68, 110, 0.20)',
    statusBarStyle: 'dark-content',
  },
};

/**
 * 解析当前品牌的开屏浅纸表面色。
 * 按方案 A 约定，isDark 不改变开屏底色，确保暗黑模式下依然零黑边、零闪跳。
 */
export function resolveBrandSplashSurface(
  brand: BrandId,
  _isDark?: boolean,
): BrandSplashSurface {
  return BRAND_SPLASH_SURFACES[brand] ?? BRAND_SPLASH_SURFACES.rurea;
}

/**
 * 根据开屏展示状态与主界面主题解析系统状态栏样式：
 * - 开屏展示期间始终为 dark-content + 对应品牌原生浅纸底色；
 * - 开屏退场后立刻交还主界面浅/暗主题状态栏。
 */
export function resolveSplashStatusBar(params: {
  splashActive: boolean;
  brand: BrandId;
  isDark: boolean;
  themeBg: string;
}): { barStyle: 'dark-content' | 'light-content'; backgroundColor: string } {
  if (params.splashActive) {
    const surface = resolveBrandSplashSurface(params.brand, params.isDark);
    return {
      barStyle: surface.statusBarStyle,
      backgroundColor: surface.bg,
    };
  }
  return {
    barStyle: params.isDark ? 'light-content' : 'dark-content',
    backgroundColor: params.themeBg,
  };
}
