import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { HIG_ROW_MIN_HEIGHT, HIG_ROW_PADDING_H, HIG_ROW_TITLE_SIZE } from '../design/higLayout';
import { useMotionPreference } from '../design/motion';
import { useTheme } from '../design/theme';
import { MotionPressable } from './MotionPressable';

export function CollapsibleDrawer({ title, subtitle, header, headerStyle, accessibilityLabel, accessibilityHint, testID, open, onToggle, disabled = false, overlay, style, children }: {
  title?: string;
  header?: React.ReactNode;
  headerStyle?: StyleProp<ViewStyle>;
  accessibilityHint?: string;
  testID?: string;
  subtitle?: string;
  accessibilityLabel?: string;
  open: boolean;
  onToggle: () => void;
  disabled?: boolean;
  overlay?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const { colors } = useTheme();
  const reduced = useMotionPreference();
  const progress = useRef(new Animated.Value(open ? 1 : 0)).current;
  const [pressed, setPressed] = useState(false);
  const [height, setHeight] = useState(0);
  const measured = height > 0;
  const visible = open || (!reduced && measured);
  // 关闭时上层可能已经清空预览，保留内容到退出结束。
  const lastBody = useRef<React.ReactNode>(null);
  useLayoutEffect(() => {
    if (open || !visible) lastBody.current = open ? children : null;
  }, [children, open, visible]);

  useLayoutEffect(() => {
    const toValue = open ? 1 : 0;
    if (reduced || !measured) {
      if (reduced || !open) progress.setValue(toValue);
      if (!open) setHeight(0);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    });
    animation.start(({ finished }) => { if (finished && !open) setHeight(0); });
    return () => animation.stop();
  }, [open, measured, reduced, progress]);

  const rotate = useMemo(
    () => progress.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] }),
    [progress],
  );
  const translateY = useMemo(
    () => progress.interpolate({ inputRange: [0, 1], outputRange: [-6, 0] }),
    [progress],
  );
  const animatedHeight = useMemo(
    () => Animated.multiply(progress, height),
    [progress, height],
  );
  return (
    <View style={[styles.clip, style, (visible || pressed) && { backgroundColor: pressed ? colors.fillControl : colors.brandWash }]}>
      {overlay}
      <MotionPressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title}
        testID={testID} accessibilityHint={accessibilityHint}
        accessibilityState={{ expanded: open, disabled }} feedback="none" disabled={disabled}
        onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)} onPress={onToggle}
        style={[styles.header, headerStyle, disabled && { opacity: 0.5 }]}>
        {header ?? <View style={styles.heading}>
          <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
          {!!subtitle && <Text style={[styles.subtitle, { color: colors.textTertiary }]}>{subtitle}</Text>}
        </View>}
        <Animated.View accessible={false} style={{ transform: [{ rotate }] }}>
          <View style={[styles.chevron, { borderColor: colors.textSecondary }]} />
        </Animated.View>
      </MotionPressable>
      {visible && (
        <Animated.View pointerEvents={open ? 'auto' : 'none'} accessibilityElementsHidden={!open}
          importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
          style={[styles.clip, !reduced && { height: animatedHeight, opacity: progress }]}>
          <View collapsable={false} style={!reduced && styles.measure}
            onLayout={event => {
              if (!open) return;
              const next = event.nativeEvent.layout.height;
              if (next > 0) setHeight(prev => (Math.abs(prev - next) >= 0.5 ? next : prev));
            }}>
            <Animated.View style={!reduced && { transform: [{ translateY }] }}>
              {open ? children : lastBody.current}
            </Animated.View>
          </View>
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  header: { minHeight: HIG_ROW_MIN_HEIGHT, paddingHorizontal: HIG_ROW_PADDING_H, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  heading: { flex: 1, gap: 4 },
  title: { fontSize: HIG_ROW_TITLE_SIZE, fontWeight: '500' },
  subtitle: { fontSize: 12, lineHeight: 17 },
  chevron: { width: 9, height: 9, marginHorizontal: 3, borderRadius: 1, borderRightWidth: 1.6, borderBottomWidth: 1.6, transform: [{ translateY: -2 }, { rotate: '45deg' }] },
  measure: { position: 'absolute', top: 0, left: 0, right: 0 },
});
