/**
 * 主题上下文：提供当前色板 + 切换能力。
 *
 * 所有组件通过 useTheme() 拿 colors，不再直接 import colors。
 * 这样切换主题时整棵树重渲染，无需重启。
 *
 * 品牌（Rurea / Hotaru）由 core/brand 的外部订阅提供，与色板模式正交：
 * 同一套 mode 在不同品牌下解析为各自的浅色/暗夜色板。
 */
import React, { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore } from 'react';
import { useColorScheme } from 'react-native';
import {
  paletteOf,
  themeLabels,
  resolveThemeMode,
  brandNames,
  type BrandId,
  type Palette,
  type ThemeMode,
  type ResolvedThemeMode,
  radius,
  space,
  type,
  weight,
  layout,
  motion,
} from './tokens';
import { getBrandSnapshot, hydrateBrand, subscribeBrand } from '../core/brand';

export interface Theme {
  mode: ThemeMode;
  resolvedMode: ResolvedThemeMode;
  brand: BrandId;
  colors: Palette;
  radius: typeof radius;
  space: typeof space;
  type: typeof type;
  weight: typeof weight;
  layout: typeof layout;
  motion: typeof motion;
  isDark: boolean;
}

interface ThemeContextValue extends Theme {
  setMode: (m: ThemeMode) => void | Promise<void>;
  modes: ThemeMode[];
  brandName: string;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({
  initial = 'light',
  onChange,
  children,
}: {
  initial?: ThemeMode;
  onChange?: (m: ThemeMode) => void | Promise<void>;
  children: React.ReactNode;
}) {
  const [mode, setModeState] = useState<ThemeMode>(initial);
  const systemScheme = useColorScheme();
  const resolvedMode = resolveThemeMode(mode, systemScheme);
  const identity = useSyncExternalStore(subscribeBrand, getBrandSnapshot, getBrandSnapshot);
  const brand = identity.brand;

  const setMode = useCallback(
    (m: ThemeMode) => {
      setModeState(m);
      return onChange?.(m);
    },
    [onChange],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      resolvedMode,
      brand,
      colors: paletteOf(mode, systemScheme, brand),
      radius,
      space,
      type,
      weight,
      layout,
      motion,
      isDark: resolvedMode === 'dark',
      setMode,
      modes: Object.keys(themeLabels) as ThemeMode[],
      brandName: brandNames[brand],
    }),
    [mode, resolvedMode, brand, systemScheme, setMode],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}

export function useThemeOptional(): ThemeContextValue | null {
  return useContext(ThemeContext);
}

/** 在 ThemeProvider 之外（例如桥接层）提前读取已持久化的品牌身份。 */
export { hydrateBrand };
