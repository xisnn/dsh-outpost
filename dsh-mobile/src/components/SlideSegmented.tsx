/**
 * 可滑动的分段控件（segmented control）。
 *
 * 交互：
 *   - 点击某项 → 指示块滑过去
 *   - 按住横向拖动 → 指示块跟手，松手吸附到最近一项
 *
 * 为什么不用 PanResponder：它和子元素的 Pressable 抢手势，
 * Fabric 下实测收不到事件。这里整个控件就是一个 Pressable，
 * 用 onPressIn/onPressOut 拿坐标，onResponderMove 做跟手。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { clamp, segmentedDragPosition } from '../core/gesturePhysics';
import { continuity, MOTION, useMotionPreference } from '../design/motion';
import { haptic } from '../design/haptics';
import { useTheme } from '../design/theme';
import { capsuleTextStyle, computeConcentricInnerRadius } from '../rurea/capsuleOptics';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

const PADDING = 3;
const DRAG_THRESHOLD = 8;

export function SlideSegmented<T extends string>({
  options,
  value,
  onChange,
  itemWidth,
  compact,
  accessibilityLabel,
}: {
  options: Array<SegmentOption<T>>;
  value: T;
  onChange: (v: T) => void;
  itemWidth?: number;
  compact?: boolean;
  accessibilityLabel?: string;
}) {
  const tv = useTheme();
  const reduceMotion = useMotionPreference();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  const count = options.length;
  const maxIndex = Math.max(1, count - 1);
  const index = Math.max(0, options.findIndex((o) => o.value === value));

  const [boxWidth, setBoxWidth] = useState(0);
  const slide = useRef(new Animated.Value(index)).current;
  const stretch = useRef(new Animated.Value(1)).current;
  const targetIndex = useRef(index);
  const dragging = useRef(false);
  const startPageX = useRef(0);
  const boxPageX = useRef(0);
  const moved = useRef(false);
  const lastCrossedIndex = useRef(index);
  const lastMoveRef = useRef<{ x: number; t: number; vx: number }>({ x: 0, t: 0, vx: 0 });

  const tabW = itemWidth ?? (boxWidth > 0 && count > 0 ? (boxWidth - PADDING * 2) / count : 0);

  const settle = useCallback((target: number, vx = 0) => {
    slide.stopAnimation();
    stretch.stopAnimation();
    targetIndex.current = target;
    if (reduceMotion) {
      stretch.setValue(1);
      slide.setValue(target);
      return;
    }
    Animated.timing(stretch, { toValue: 1.08, duration: 80, easing: continuity, useNativeDriver: true }).start(({ finished }) => {
      if (finished) Animated.timing(stretch, { toValue: 1, duration: MOTION.segment - 80, easing: continuity, useNativeDriver: true }).start();
    });
    const velocity = tabW > 0 ? clamp((vx * 1000) / tabW, -12, 12) : 0;
    if (typeof Animated.spring === 'function') {
      Animated.spring(slide, {
        toValue: target,
        velocity,
        stiffness: 360,
        damping: 32,
        mass: 0.85,
        overshootClamping: true,
        useNativeDriver: true,
      }).start();
      return;
    }
    Animated.timing(slide, {
      toValue: target,
      duration: MOTION.segment,
      easing: continuity,
      useNativeDriver: true,
    }).start();
  }, [reduceMotion, slide, stretch, tabW]);

  // 只在选中项或系统动态偏好改变时过渡，流式内容重渲染不会重启动画。
  const previousIndex = useRef(index);
  useEffect(() => {
    dragging.current = false;
    moved.current = false;
    if (reduceMotion || previousIndex.current === index) {
      slide.stopAnimation();
      stretch.stopAnimation();
      stretch.setValue(1);
      slide.setValue(index);
      targetIndex.current = index;
    } else if (targetIndex.current !== index) {
      settle(index);
    }
    previousIndex.current = index;

  }, [index, settle, slide]);

  useEffect(() => () => { slide.stopAnimation(); stretch.stopAnimation(); }, [slide, stretch]);

  const indexAt = useCallback(
    (innerX: number) => {
      if (!tabW) return 0;
      const i = Math.round((innerX - tabW / 2) / tabW);
      return Math.max(0, Math.min(count - 1, i));
    },
    [count, tabW],
  );

  const onLayout = (e: LayoutChangeEvent) => {
    setBoxWidth(e.nativeEvent.layout.width);
  };

  const handlePressIn = (e: GestureResponderEvent) => {
    slide.stopAnimation();
    stretch.stopAnimation();
    startPageX.current = e.nativeEvent.pageX;
    boxPageX.current = e.nativeEvent.pageX - e.nativeEvent.locationX;
    moved.current = false;
    dragging.current = true;
    lastCrossedIndex.current = index;
    lastMoveRef.current = { x: e.nativeEvent.pageX, t: Date.now(), vx: 0 };
  };

  const handleMove = (e: GestureResponderEvent) => {
    if (!dragging.current || !tabW) return;
    const now = Date.now();
    const dt = Math.max(1, now - lastMoveRef.current.t);
    const vx = (e.nativeEvent.pageX - lastMoveRef.current.x) / dt;
    lastMoveRef.current = { x: e.nativeEvent.pageX, t: now, vx };
    if (Math.abs(e.nativeEvent.pageX - startPageX.current) > DRAG_THRESHOLD) moved.current = true;
    if (!moved.current || reduceMotion) return;
    const innerX = e.nativeEvent.pageX - boxPageX.current;
    const rawPos = (innerX - tabW / 2) / tabW;
    const pos = segmentedDragPosition(rawPos, count - 1);
    const crossed = Math.max(0, Math.min(count - 1, Math.round(rawPos)));
    if (crossed !== lastCrossedIndex.current) {
      lastCrossedIndex.current = crossed;
      haptic('tick');
    }
    stretch.setValue(1.05);
    slide.setValue(pos);
  };

  const handleCancel = () => {
    if (!dragging.current) return;
    dragging.current = false;
    moved.current = false;
    settle(index, 0);
  };

  const handleRelease = (e: GestureResponderEvent) => {
    const wasMoved = moved.current;
    const releaseVx = wasMoved ? lastMoveRef.current.vx : 0;
    dragging.current = false;
    moved.current = false;
    if (!tabW) {
      settle(index, 0);
      return;
    }
    const innerX = e.nativeEvent.pageX - boxPageX.current;
    const target = indexAt(innerX);
    settle(target, releaseVx);

    const next = options[target];
    if (next && next.value !== value) {
      if (!wasMoved || lastCrossedIndex.current !== target) haptic('tick');
      onChange(next.value);
    }
  };

  const translateX = slide.interpolate({
    inputRange: [0, maxIndex],
    outputRange: [0, tabW * maxIndex],
  });
  const activeLabel = options[index]?.label ?? '';

  return (
    <Pressable
      style={[styles.track, compact ? styles.trackCompact : null]}
      onLayout={onLayout}
      onPressIn={handlePressIn}
      onPressOut={handleCancel}
      onPress={handleRelease}
      onTouchCancel={handleCancel}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderMove={handleMove}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel ?? '选项'}
      accessibilityValue={{ text: activeLabel }}
      accessibilityActions={[
        { name: 'increment', label: '下一个' },
        { name: 'decrement', label: '上一个' },
      ]}
      onAccessibilityAction={(e) => {
        const name = e.nativeEvent.actionName;
        const delta = name === 'increment' ? 1 : name === 'decrement' ? -1 : 0;
        if (!delta) return;
        const next = Math.max(0, Math.min(count - 1, index + delta));
        const opt = options[next];
        if (opt && opt.value !== value) { haptic('tick'); onChange(opt.value); }
      }}
    >
      {tabW > 0 ? (
        <Animated.View
          style={[styles.thumb, { width: tabW, transform: [{ translateX }, { scaleX: stretch }] }]}
          pointerEvents="none"
        />
      ) : null}

      {options.map((o) => {
        const active = o.value === value;
        return (
          <View
            key={o.value}
            style={[styles.tab, itemWidth ? { width: itemWidth } : { flex: 1 }]}
            pointerEvents="none"
            accessible={false}
          >
            <Text
              style={[
                styles.label,
                compact ? styles.labelCompact : null,
                active && styles.labelActive,
              ]}
              numberOfLines={1}
            >
              {o.label}
            </Text>
          </View>
        );
      })}
    </Pressable>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const pillRadius = tv.radius?.pill ?? 999;
  const isDarkSurface = tv.isDark ?? C.bg === '#131118';
  const trackBg = (isDarkSurface ? C.bgRaised : C.fillControl) ?? C.fillControl;
  const thumbBg = (isDarkSurface ? C.bgHover : C.surfaceElevated) ?? C.bgRaised;
  const thumbInnerRadius = computeConcentricInnerRadius(44, PADDING);
  return StyleSheet.create({
    track: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      padding: PADDING,
      borderRadius: pillRadius,
      backgroundColor: trackBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    trackCompact: { minHeight: 38, borderRadius: pillRadius, padding: 2 },
    thumb: {
      position: 'absolute',
      top: PADDING,
      bottom: PADDING,
      left: PADDING,
      borderRadius: thumbInnerRadius,
      backgroundColor: thumbBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      elevation: isDarkSurface ? 2 : 2,
      shadowColor: isDarkSurface ? '#09070E' : '#2E243B',
      shadowOpacity: isDarkSurface ? 0.28 : 0.08,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
    },
    tab: {
      paddingVertical: 6,
      alignItems: 'center',
      justifyContent: 'center',
    },
    label: {
      ...capsuleTextStyle(tv.type.sm),
      color: C.textSecondary,
      fontWeight: tv.weight.medium,
    },
    labelCompact: {
      ...capsuleTextStyle(tv.type.xs),
      paddingVertical: 1,
    },
    labelActive: { color: C.text, fontWeight: tv.weight.semibold },
  });
}
