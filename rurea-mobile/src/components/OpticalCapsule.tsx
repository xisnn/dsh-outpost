/**
 * 全站统一光学胶囊组件（基于 capsuleOptics.ts 动态引擎）：
 * - 支持可点击与静态两种形态；
 * - 自动计算同心端帽、非对称水平边距补偿、光学重心微偏移与 Android 垂直居中；
 * - 图标与状态圆点放入定高光学居中容器，与中英文字面中线精准齐平。
 */
import React, { useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  type AccessibilityRole,
  type AccessibilityState,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { MotionPressable } from './MotionPressable';
import { type HapticKind } from '../design/haptics';
import {
  computeCapsuleOptics,
  type CapsuleLayoutKind,
  type CapsuleOpticsOptions,
} from '../rurea/capsuleOptics';

export interface OpticalCapsuleProps {
  /** 胶囊目标高度（dp） */
  height?: number;
  /** 显式指定布局类型；省略时根据 leading / trailing 自动推导 */
  kind?: CapsuleLayoutKind;
  leadingSlot?: CapsuleOpticsOptions['leadingSlot'];
  trailingSlot?: CapsuleOpticsOptions['trailingSlot'];
  leadingSize?: number;
  trailingSize?: number;
  /** 左侧符号（字符串会自动应用光学重心偏移并定高居中） */
  leadingGlyph?: string;
  /** 右侧符号（字符串会自动应用光学重心偏移并定高居中） */
  trailingGlyph?: string;
  /** 自定义左侧元素（如状态圆点或圆形头像/徽章） */
  leading?: React.ReactNode;
  /** 自定义右侧元素 */
  trailing?: React.ReactNode;
  /** 胶囊正文 */
  label: string;
  fontSize?: number;
  numberOfLines?: number;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  glyphStyle?: StyleProp<TextStyle>;
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  hitSlop?: number | { top?: number; bottom?: number; left?: number; right?: number };
  feedback?: 'button' | 'icon' | 'scale' | 'opacity' | 'none';
  haptic?: HapticKind | false;
  accessibilityRole?: AccessibilityRole;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
}

function inferKind(props: OpticalCapsuleProps): CapsuleLayoutKind {
  if (props.kind) return props.kind;
  const hasLeading = Boolean(props.leading || props.leadingGlyph);
  const hasTrailing = Boolean(props.trailing || props.trailingGlyph);
  if (hasLeading && hasTrailing) return 'both';
  if (hasLeading) {
    return props.leadingSlot === 'circle' ? 'leading-circle' : 'leading-icon';
  }
  if (hasTrailing) return 'trailing-icon';
  return 'text-only';
}

export function OpticalCapsule(props: OpticalCapsuleProps) {
  const {
    height = 34,
    leadingSlot,
    trailingSlot,
    leadingSize,
    trailingSize,
    leadingGlyph,
    trailingGlyph,
    leading,
    trailing,
    label,
    fontSize,
    numberOfLines = 1,
    style,
    textStyle,
    glyphStyle,
    onPress,
    onLongPress,
    disabled = false,
    hitSlop,
    feedback = 'button',
    haptic,
    accessibilityRole = 'button',
    accessibilityLabel,
    accessibilityHint,
    accessibilityState,
  } = props;

  const kind = inferKind(props);
  const optics = useMemo(
    () =>
      computeCapsuleOptics({
        height,
        kind,
        leadingSlot,
        trailingSlot,
        leadingSize,
        trailingSize,
        fontSize,
        leadingGlyph,
        trailingGlyph,
      }),
    [height, kind, leadingSlot, trailingSlot, leadingSize, trailingSize, fontSize, leadingGlyph, trailingGlyph],
  );

  const content = (
    <>
      {leading ? (
        <View style={optics.leadingBoxStyle ?? undefined}>{leading}</View>
      ) : leadingGlyph ? (
        <View style={optics.leadingBoxStyle ?? undefined} accessible={false}>
          <Text
            style={[
              styles.glyph,
              { fontSize: optics.textStyle.fontSize + 0.5 },
              glyphStyle,
            ]}
            allowFontScaling={false}
          >
            {leadingGlyph}
          </Text>
        </View>
      ) : null}

      <Text
        style={[optics.textStyle, styles.label, textStyle]}
        numberOfLines={numberOfLines}
      >
        {label}
      </Text>

      {trailing ? (
        <View style={optics.trailingBoxStyle ?? undefined}>{trailing}</View>
      ) : trailingGlyph ? (
        <View style={optics.trailingBoxStyle ?? undefined} accessible={false}>
          <Text
            style={[
              styles.glyph,
              { fontSize: optics.textStyle.fontSize + 0.5 },
              glyphStyle,
            ]}
            allowFontScaling={false}
          >
            {trailingGlyph}
          </Text>
        </View>
      ) : null}
    </>
  );

  if (onPress || onLongPress) {
    return (
      <MotionPressable
        onPress={onPress}
        onLongPress={onLongPress}
        disabled={disabled}
        hitSlop={hitSlop}
        feedback={feedback}
        haptic={haptic}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint}
        accessibilityState={accessibilityState}
        style={[optics.containerStyle, style]}
      >
        {content}
      </MotionPressable>
    );
  }

  return (
    <View
      style={[optics.containerStyle, style]}
      accessibilityLabel={accessibilityLabel}
    >
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  label: {
    flexShrink: 1,
  },
  glyph: {
    includeFontPadding: false,
    textAlignVertical: 'center',
    fontWeight: '600',
  },
});
