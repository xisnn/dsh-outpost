/**
 * 基础视觉组件：渐变底、头像、卡片、分隔线。
 *
 * RN 没有 CSS gradient，用多层半透明 View 叠加模拟。
 * 所有颜色都来自 useTheme()，随主题切换。
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HIG_INSET_MARGIN, HIG_SECTION_HEADER_SIZE } from '../design/higLayout';
import { useTheme } from '../design/theme';
import { capsuleContainerStyle, capsuleTextStyle } from '../rurea/capsuleOptics';

/** Shared measured collapse; omitted `open` preserves initially open callers. */
export { MotionCollapse as Collapse } from './MotionCollapse';

/** 多层叠加模拟线性渐变（从上到下） */
export function GradientFill({
  stops,
  style,
  borderRadius = 0,
}: {
  stops: readonly string[];
  style?: object;
  borderRadius?: number;
}) {
  if (stops.length < 2) return null;
  const layers = stops.length - 1;
  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { borderRadius, overflow: 'hidden' }, style]}
    >
      {stops.slice(0, layers).map((c, i) => (
        <View key={i} style={{ flex: 1, backgroundColor: c }} />
      ))}
    </View>
  );
}

/** 圆形头像 */
export function Avatar({
  label,
  size = 44,
  emoji,
}: {
  label: string;
  size?: number;
  /** 自定义 emoji 头像（优先于首字母） */
  emoji?: string;
}) {
  const t = useTheme();
  const ch = emoji ?? ((label || '?').trim().charAt(0).toUpperCase() || '?');
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <GradientFill stops={[t.colors.iconFrom, t.colors.iconTo]} borderRadius={size / 2} />
      <Text
        style={{
          color: t.colors.iconText,
          fontSize: emoji ? size * 0.5 : size * 0.42,
          fontWeight: t.weight.semibold,
        }}
      >
        {ch}
      </Text>
    </View>
  );
}

/** 方块图标（工作区用） */
export function Tile({
  label,
  size = 46,
  emoji,
}: {
  label: string;
  size?: number;
  /** 自定义 emoji 头像（优先于首字母） */
  emoji?: string;
}) {
  const t = useTheme();
  const ch = emoji ?? ((label || '?').trim().charAt(0).toUpperCase() || '?');
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: t.radius.md,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <GradientFill stops={[t.colors.iconFrom, t.colors.iconTo]} borderRadius={t.radius.md} />
      <Text
        style={{
          color: t.colors.iconText,
          fontSize: emoji ? size * 0.48 : size * 0.4,
          fontWeight: t.weight.semibold,
        }}
      >
        {ch}
      </Text>
    </View>
  );
}

/** 细描边卡片 */
export function Card({
  children,
  style,
  tone = 'default',
}: {
  children: React.ReactNode;
  style?: object;
  tone?: 'default' | 'accent' | 'danger' | 'success';
}) {
  const t = useTheme();
  const border =
    tone === 'accent'
      ? t.colors.accentDim
      : tone === 'danger'
        ? t.colors.danger
        : tone === 'success'
          ? t.colors.success
          : t.colors.toolBorder;
  return (
    <View
      style={[
        {
          backgroundColor: t.colors.toolBg,
          borderRadius: t.radius.lg,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: border,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** 状态点 */
export function Dot({ color, size = 6 }: { color: string; size?: number }) {
  return (
    <View
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }}
    />
  );
}

/** 胶囊标签（应用全站光学对齐规则） */
export function Pill({
  text,
  color,
  bg,
}: {
  text: string;
  color?: string;
  bg?: string;
}) {
  const t = useTheme();
  const containerOptics = capsuleContainerStyle({
    height: 22,
    kind: 'text-only',
    fontSize: t.type.micro,
  });
  return (
    <View
      style={[
        containerOptics,
        {
          alignSelf: 'flex-start',
          backgroundColor: bg ?? t.colors.bgOverlay,
        },
      ]}
    >
      <Text
        style={[
          capsuleTextStyle(t.type.micro),
          {
            color: color ?? t.colors.textSecondary,
            fontWeight: t.weight.medium,
          },
        ]}
      >
        {text}
      </Text>
    </View>
  );
}

/** 水平分隔线 */
export function Divider({ style }: { style?: object }) {
  const t = useTheme();
  return (
    <View
      style={[
        { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border },
        style,
      ]}
    />
  );
}

/** 带标题的分组外上方轻标题（Apple HIG Inset Grouped：13sp 轻置卡片外上方，去横线噪音） */
export function SectionLabel({ text, right }: { text: string; right?: string }) {
  const t = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: HIG_INSET_MARGIN + 4,
        marginTop: t.space.xl,
        marginBottom: t.space.sm,
      }}
    >
      <Text
        accessibilityRole="header"
        style={{
          color: t.colors.textSecondary,
          fontSize: HIG_SECTION_HEADER_SIZE,
          lineHeight: 19,
          fontWeight: t.weight.medium,
          letterSpacing: 0.2,
        }}
      >
        {text}
      </Text>
      {right ? (
        <Text
          style={{
            color: t.colors.textTertiary,
            fontSize: HIG_SECTION_HEADER_SIZE,
            fontWeight: t.weight.medium,
            fontVariant: ['tabular-nums'],
          }}
        >
          {right}
        </Text>
      ) : null}
    </View>
  );
}
