/**
 * 灵动岛级胶囊光学对齐引擎（Rurea R27.8.1）：
 *
 * 借鉴 iOS Dynamic Island 与 Apple HIG 胶囊视觉平衡法则，提供参数化、可复用的动态计算：
 * 1. 同心端帽几何（Concentric End-Cap）：
 *    设胶囊高 H、端帽半圆半径 R = H / 2；当端点内嵌圆形徽章/头像/圆点/图标容器（尺寸 d）时，
 *    端距 p = max(2, round((H - d) / 2))，内嵌圆角 r_in = max(0, R - p)，彻底消除挤角与偏心感。
 * 2. 非对称动态水平边距补偿（Asymmetric Horizontal Padding）：
 *    - 纯文字（text-only）：两端对称呼吸边距 max(round(0.38 * H), 10)；
 *    - 前导图标 / 圆点（leading-icon / leading-circle）：左侧收紧补偿或走同心公式，右侧文字保留完整边距；
 *    - 后置图标 / 箭头（trailing-icon）：左侧文字保留完整边距，右侧收紧补偿；
 *    - 双侧元素（both）：左右两侧按各自元素类型独立计算；
 *    - 视觉重心偏斜符号（▸ › ▾ ▴ ‹ ← → ↑ ＋ ✓ 等）按光学重心做 ±0.5–1dp 微补偿。
 * 3. Android 垂直光学居中与字面/Cap-Height 对齐：
 *    - 强制 includeFontPadding: false + textAlignVertical: 'center'；
 *    - 图标定高居中光学容器与字号/行高精准共中线。
 */

export type CapsuleLayoutKind =
  | 'text-only'
  | 'leading-icon'
  | 'leading-circle'
  | 'trailing-icon'
  | 'both';

export type CapsuleEndSlot = 'text' | 'icon' | 'circle' | 'dot';

export interface OpticalOffset {
  readonly translateX: number;
  readonly translateY: number;
}

export interface CapsuleOpticsOptions {
  /** 目标胶囊高度（dp），常见 24 / 28 / 32 / 36 / 40 / 44 */
  height: number;
  /** 胶囊两端内容组合 */
  kind: CapsuleLayoutKind;
  /** 左侧元素尺寸（圆形徽章/头像直径、圆点直径或图标容器边长，dp） */
  leadingSize?: number;
  /** 右侧元素尺寸（dp） */
  trailingSize?: number;
  /** 精细指定左侧元素形态（常用于 kind='both' 或区分圆点与同心圆形容器） */
  leadingSlot?: Exclude<CapsuleEndSlot, 'text'>;
  /** 精细指定右侧元素形态 */
  trailingSlot?: Exclude<CapsuleEndSlot, 'text'>;
  /** 文字字号（dp），省略时按高度自动推导 */
  fontSize?: number;
  /** 左侧符号（用于视觉重心微补偿） */
  leadingGlyph?: string;
  /** 右侧符号（用于视觉重心微补偿） */
  trailingGlyph?: string;
}

export interface CapsuleTextStyleSpec {
  readonly includeFontPadding: false;
  readonly textAlignVertical: 'center';
  readonly fontSize: number;
  readonly lineHeight: number;
}

export interface CapsuleContainerStyleSpec {
  readonly minHeight: number;
  readonly borderRadius: number;
  readonly flexDirection: 'row';
  readonly alignItems: 'center';
  readonly justifyContent: 'center';
  readonly paddingLeft: number;
  readonly paddingRight: number;
  readonly gap: number;
}

export interface CapsuleIconContainerSpec {
  readonly width: number;
  readonly height: number;
  readonly borderRadius: number;
  readonly alignItems: 'center';
  readonly justifyContent: 'center';
  readonly transform?: ReadonlyArray<{ translateX: number } | { translateY: number }>;
}

export interface CapsuleOpticsMetrics {
  readonly height: number;
  readonly outerRadius: number;
  readonly kind: CapsuleLayoutKind;
  readonly paddingLeft: number;
  readonly paddingRight: number;
  readonly textPadding: number;
  readonly iconPadding: number;
  readonly gap: number;
  readonly leadingSlot: CapsuleEndSlot;
  readonly trailingSlot: CapsuleEndSlot;
  readonly leadingInnerRadius: number | null;
  readonly trailingInnerRadius: number | null;
  readonly leadingOffset: OpticalOffset;
  readonly trailingOffset: OpticalOffset;
  readonly iconBoxSize: number;
  readonly containerStyle: CapsuleContainerStyleSpec;
  readonly textStyle: CapsuleTextStyleSpec;
  readonly leadingBoxStyle: CapsuleIconContainerSpec | null;
  readonly trailingBoxStyle: CapsuleIconContainerSpec | null;
}

const MIN_CAPSULE_HEIGHT = 18;
const MIN_TEXT_PADDING = 10;
const MIN_ICON_PADDING = 6;
const MIN_CONCENTRIC_INSET = 2;

function roundHalf(value: number): number {
  return Math.round(value * 2) / 2;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 同心端帽端距：p_concentric = max(2, round((H - d) / 2)) */
export function computeConcentricInset(height: number, innerDiameter: number): number {
  const safeH = Math.max(MIN_CAPSULE_HEIGHT, Math.round(height));
  const safeD = clamp(innerDiameter, 2, safeH - MIN_CONCENTRIC_INSET * 2);
  return Math.max(MIN_CONCENTRIC_INSET, Math.round((safeH - safeD) / 2));
}

/** 同心内嵌圆角：r_in = max(0, H / 2 - p) */
export function computeConcentricInnerRadius(height: number, inset: number): number {
  const outerRadius = Math.max(MIN_CAPSULE_HEIGHT, Math.round(height)) / 2;
  return Math.max(0, roundHalf(outerRadius - inset));
}

/** 纯文字端呼吸边距：避开端帽半圆弧切角 */
export function computeTextEndPadding(height: number): number {
  const safeH = Math.max(MIN_CAPSULE_HEIGHT, Math.round(height));
  return Math.max(Math.round(0.38 * safeH), MIN_TEXT_PADDING);
}

/** 图标端收紧补偿：比文字端少 2–4dp，补偿矢量图标画布留白 */
export function computeIconEndPadding(height: number, textPad?: number): number {
  const safeH = Math.max(MIN_CAPSULE_HEIGHT, Math.round(height));
  const baseText = textPad ?? computeTextEndPadding(safeH);
  const compensation = clamp(Math.round(safeH * 0.09), 2, 4);
  return Math.max(MIN_ICON_PADDING, baseText - compensation);
}

/** 元素间距：g ≈ round(0.18 * H)，限制在 4–8dp */
export function computeCapsuleGap(height: number): number {
  const safeH = Math.max(MIN_CAPSULE_HEIGHT, Math.round(height));
  return clamp(Math.round(0.18 * safeH), 4, 8);
}

/** 按胶囊高度推导默认字号 */
export function defaultCapsuleFontSize(height: number): number {
  if (height <= 24) return 11;
  if (height <= 28) return 11.5;
  if (height <= 32) return 12;
  if (height <= 36) return 12.5;
  if (height <= 40) return 13;
  return 13.5;
}

/**
 * 视觉重心偏斜符号微偏移（±0.5–1dp）：
 * 右指三角/箭头/尖括号等几何居中在视觉上会偏左或偏下，按重心做细微补偿。
 */
export function computeGlyphOpticalOffset(glyph?: string): OpticalOffset {
  if (!glyph) return { translateX: 0, translateY: 0 };
  const trimmed = glyph.trim();
  if (!trimmed) return { translateX: 0, translateY: 0 };
  switch (trimmed) {
    case '▶':
      return { translateX: 1, translateY: 0 };
    case '▸':
    case '›':
    case '→':
    case '↗':
      return { translateX: 0.5, translateY: 0 };
    case '◀':
      return { translateX: -1, translateY: 0 };
    case '◂':
    case '‹':
    case '←':
      return { translateX: -0.5, translateY: 0 };
    case '▾':
    case '⌄':
    case '▼':
      return { translateX: 0, translateY: 0.5 };
    case '▴':
    case '⌃':
    case '▲':
    case '↑':
      return { translateX: 0, translateY: -0.5 };
    case '＋':
    case '+':
    case '✓':
    case '✦':
    case '❖':
    case '×':
    case '✕':
      return { translateX: 0, translateY: -0.5 };
    default:
      return { translateX: 0, translateY: 0 };
  }
}

function buildOffsetTransform(
  offset: OpticalOffset,
): ReadonlyArray<{ translateX: number } | { translateY: number }> | undefined {
  const list: Array<{ translateX: number } | { translateY: number }> = [];
  if (offset.translateX !== 0) list.push({ translateX: offset.translateX });
  if (offset.translateY !== 0) list.push({ translateY: offset.translateY });
  return list.length > 0 ? list : undefined;
}

function resolveSlots(options: CapsuleOpticsOptions): {
  leadingSlot: CapsuleEndSlot;
  trailingSlot: CapsuleEndSlot;
} {
  switch (options.kind) {
    case 'text-only':
      return { leadingSlot: 'text', trailingSlot: 'text' };
    case 'leading-icon':
      return { leadingSlot: options.leadingSlot ?? 'icon', trailingSlot: 'text' };
    case 'leading-circle':
      return { leadingSlot: options.leadingSlot ?? 'circle', trailingSlot: 'text' };
    case 'trailing-icon':
      return { leadingSlot: 'text', trailingSlot: options.trailingSlot ?? 'icon' };
    case 'both':
      return {
        leadingSlot: options.leadingSlot ?? 'icon',
        trailingSlot: options.trailingSlot ?? 'icon',
      };
  }
}

function resolveEndPadding(
  slot: CapsuleEndSlot,
  height: number,
  textPad: number,
  iconPad: number,
  size?: number,
): { padding: number; innerRadius: number | null; boxSize: number } {
  if (slot === 'text') {
    return { padding: textPad, innerRadius: null, boxSize: 0 };
  }
  if (slot === 'circle') {
    const diameter = size ?? Math.max(12, Math.round(height * 0.64));
    const inset = computeConcentricInset(height, diameter);
    const innerRadius = computeConcentricInnerRadius(height, inset);
    return { padding: inset, innerRadius, boxSize: diameter };
  }
  if (slot === 'dot') {
    const dotSize = size ?? (height <= 28 ? 6 : 7);
    return { padding: iconPad, innerRadius: roundHalf(dotSize / 2), boxSize: dotSize };
  }
  // 'icon'
  const iconBox = size ?? Math.max(14, Math.round(height * 0.48));
  return { padding: iconPad, innerRadius: null, boxSize: iconBox };
}

/**
 * 计算完整胶囊光学对齐指标，可直接展开到容器、图标框与文本样式。
 */
export function computeCapsuleOptics(options: CapsuleOpticsOptions): CapsuleOpticsMetrics {
  const height = Math.max(MIN_CAPSULE_HEIGHT, Math.round(options.height));
  const outerRadius = roundHalf(height / 2);
  const textPadding = computeTextEndPadding(height);
  const iconPadding = computeIconEndPadding(height, textPadding);
  const gap = computeCapsuleGap(height);
  const fontSize = options.fontSize ?? defaultCapsuleFontSize(height);
  const lineHeight = Math.round(fontSize * 1.25);

  const { leadingSlot, trailingSlot } = resolveSlots(options);
  const left = resolveEndPadding(leadingSlot, height, textPadding, iconPadding, options.leadingSize);
  const right = resolveEndPadding(trailingSlot, height, textPadding, iconPadding, options.trailingSize);

  const leadingOffset = computeGlyphOpticalOffset(options.leadingGlyph);
  const trailingOffset = computeGlyphOpticalOffset(options.trailingGlyph);
  const iconBoxSize = Math.max(
    14,
    left.boxSize || right.boxSize || Math.round(fontSize * 1.15),
  );

  const leadingBoxStyle: CapsuleIconContainerSpec | null =
    leadingSlot === 'text'
      ? null
      : {
          width: left.boxSize,
          height: left.boxSize,
          borderRadius: left.innerRadius ?? 0,
          alignItems: 'center',
          justifyContent: 'center',
          transform: buildOffsetTransform(leadingOffset),
        };

  const trailingBoxStyle: CapsuleIconContainerSpec | null =
    trailingSlot === 'text'
      ? null
      : {
          width: right.boxSize,
          height: right.boxSize,
          borderRadius: right.innerRadius ?? 0,
          alignItems: 'center',
          justifyContent: 'center',
          transform: buildOffsetTransform(trailingOffset),
        };

  const containerStyle: CapsuleContainerStyleSpec = {
    minHeight: height,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: left.padding,
    paddingRight: right.padding,
    gap,
  };

  const textStyle: CapsuleTextStyleSpec = {
    includeFontPadding: false,
    textAlignVertical: 'center',
    fontSize,
    lineHeight,
  };

  return {
    height,
    outerRadius,
    kind: options.kind,
    paddingLeft: left.padding,
    paddingRight: right.padding,
    textPadding,
    iconPadding,
    gap,
    leadingSlot,
    trailingSlot,
    leadingInnerRadius: left.innerRadius,
    trailingInnerRadius: right.innerRadius,
    leadingOffset,
    trailingOffset,
    iconBoxSize,
    containerStyle,
    textStyle,
    leadingBoxStyle,
    trailingBoxStyle,
  };
}

/** 快捷提取容器样式（适合 StyleSheet.create 内联展开） */
export function capsuleContainerStyle(options: CapsuleOpticsOptions): CapsuleContainerStyleSpec {
  return computeCapsuleOptics(options).containerStyle;
}

/** 快捷提取 Android 垂直光学居中文字样式 */
export function capsuleTextStyle(fontSize?: number): CapsuleTextStyleSpec {
  const fs = fontSize ?? 12.5;
  return {
    includeFontPadding: false,
    textAlignVertical: 'center',
    fontSize: fs,
    lineHeight: Math.round(fs * 1.25),
  };
}

/** 快捷提取定高光学居中图标容器样式（带重心偏斜微偏移） */
export function capsuleGlyphBoxStyle(size: number, glyph?: string): CapsuleIconContainerSpec {
  const offset = computeGlyphOpticalOffset(glyph);
  return {
    width: size,
    height: size,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
    transform: buildOffsetTransform(offset),
  };
}
