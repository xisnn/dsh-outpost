import type { Palette } from './tokens';

export function switchColors(colors: Palette, enabled: boolean) {
  return {
    trackColor: { false: colors.borderStrong, true: colors.brandWash },
    thumbColor: enabled ? colors.brand : colors.textTertiary,
  };
}
