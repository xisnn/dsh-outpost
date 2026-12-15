/**
 * Rurea × Hotaru Apple HIG 组件视觉结构规范（纯 TS，零原生依赖，双品牌浅暗通用）：
 *
 * 1. Inset Grouped 分组列表比例：屏边留白 16dp、分组卡圆角 16dp、单行行高 ≥44–48dp，
 *    分割线左侧缩进精准对齐文字起始线（绝不压在左侧图标/状态点下方）、末行无分割线；
 * 2. 克制字阶与按钮分级：主标题 16sp、右侧动态值 14.5sp 弱化灰阶、分组标题 13sp 轻置卡片外上方；
 * 3. 同心圆角嵌套：内圆角 = max(0, 外圆角 - 内边距)；
 * 4. 表单/卡片操作按钮右对齐：单一主 CTA 居右，一主一次时次按钮居左、主 CTA 居右。
 */

export const HIG_INSET_MARGIN = 16;
export const HIG_GROUP_RADIUS = 16;
export const HIG_ROW_MIN_HEIGHT = 48;
export const HIG_ROW_COMPACT_MIN_HEIGHT = 44;
export const HIG_ROW_PADDING_H = 16;
export const HIG_ICON_TILE_SIZE = 30;
export const HIG_ICON_TILE_RADIUS = 8;
export const HIG_ICON_GAP = 12;
export const HIG_DOT_SIZE = 7;
export const HIG_DOT_GAP = 10;

export const HIG_ROW_TITLE_SIZE = 16;
export const HIG_ROW_VALUE_SIZE = 14.5;
export const HIG_SECTION_HEADER_SIZE = 13;

/**
 * 计算 Inset Grouped 列表行间分割线的左缩进，精准对齐文字起始线，绝不压在左侧图标或状态点下方。
 */
export function higDividerInset(params: {
  paddingLeft?: number;
  leadingWidth?: number;
  gap?: number;
}): number {
  const paddingLeft = params.paddingLeft ?? HIG_ROW_PADDING_H;
  const leadingWidth = params.leadingWidth ?? 0;
  const gap = leadingWidth > 0 ? (params.gap ?? HIG_ICON_GAP) : 0;
  return Math.max(0, Math.round(paddingLeft + leadingWidth + gap));
}

/** 带 30dp 圆角图标行的分割线左缩进（16 + 30 + 12 = 58dp）。 */
export const HIG_ICON_ROW_DIVIDER_INSET = higDividerInset({
  paddingLeft: HIG_ROW_PADDING_H,
  leadingWidth: HIG_ICON_TILE_SIZE,
  gap: HIG_ICON_GAP,
});

/** 带 7dp 状态点行的分割线左缩进（16 + 7 + 10 = 33dp）。 */
export const HIG_DOT_ROW_DIVIDER_INSET = higDividerInset({
  paddingLeft: HIG_ROW_PADDING_H,
  leadingWidth: HIG_DOT_SIZE,
  gap: HIG_DOT_GAP,
});

/**
 * 同心圆角嵌套公式：内圆角 = 外圆角 - 内边距（至少为 0）。
 */
export function higConcentricRadius(outerRadius: number, inset: number): number {
  if (!Number.isFinite(outerRadius) || !Number.isFinite(inset)) return 0;
  return Math.max(0, Math.round(outerRadius - inset));
}

/** 全站表单/卡片底部操作栏统一右对齐样式（次按钮居左、主 CTA 居右；单一主钮直接居右）。 */
export const HIG_ACTION_ROW = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  justifyContent: 'flex-end' as const,
  flexWrap: 'wrap' as const,
  gap: 10,
};
