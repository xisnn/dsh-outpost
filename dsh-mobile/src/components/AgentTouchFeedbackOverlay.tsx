import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import type { AgentTouchFeedbackEvent } from '../core/touchFeedback';
import { useReduceMotion } from '../design/useReduceMotion';
import { useTheme } from '../design/theme';
import { FireflyTrail } from './FireflyTrail';

function Firefly({ event, width, height, reduced }: { event: AgentTouchFeedbackEvent; width: number; height: number; reduced: boolean }) {
  const tv = useTheme();
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.timing(progress, { toValue: 1, duration: reduced ? 300 : event.kind === 'long_press' ? 800 : 650, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [event.id, progress, reduced, event.kind]);
  const x = event.x * width;
  const y = event.y * height;
  const line = event.kind === 'scroll' || event.kind === 'drag';
  const toX = (event.toX ?? event.x) * width;
  const toY = (event.toY ?? event.y) * height;
  const length = Math.max(8, Math.hypot(toX - x, toY - y));
  const opacity = progress.interpolate({ inputRange: [0, .18, 1], outputRange: [0, 1, 0] });
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 1 : .45, reduced ? 1 : 2.4] });
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {line ? <Animated.View style={{ opacity }}><FireflyTrail x={x} y={y} toX={toX} toY={toY} color={tv.colors.gold} opacity={.35 + length / Math.max(1, width) * .45} /></Animated.View> : null}
    <Animated.View style={{ position: 'absolute', left: (line ? toX : x) - 14, top: (line ? toY : y) - 14, width: 28, height: 28,
      borderRadius: 14, borderWidth: 1.5, borderColor: tv.colors.brand, backgroundColor: tv.colors.goldWash, opacity,
      transform: reduced ? [] : [{ scale }] }} />
    {!reduced && !line ? <Animated.View style={{ position: 'absolute', left: x - 7, top: y - 7, width: 14, height: 14,
      borderRadius: 7, borderWidth: 1, borderColor: tv.colors.gold, opacity, transform: [{ scale }] }} /> : null}
    {event.label && width > 180 ? <Animated.Text style={{ position: 'absolute', left: Math.min(width - 90, Math.max(4, x - 30)), top: Math.min(height - 24, y + 18),
      color: tv.colors.text, backgroundColor: tv.colors.surfaceElevated, borderRadius: 9, paddingHorizontal: 6, paddingVertical: 2,
      fontSize: 9, opacity }}>{event.kind === 'tap' ? '点击' : event.kind === 'long_press' ? '长按' : event.kind === 'drag' ? '拖拽' : '滚动'} · {event.label}</Animated.Text> : null}
  </View>;
}

export function AgentTouchFeedbackOverlay({ events, width, height }: { events: AgentTouchFeedbackEvent[]; width: number; height: number }) {
  const reduced = useReduceMotion();
  return <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityLabel="AI 副屏触点萤火光效">
    {events.map(event => <Firefly key={event.id} event={event} width={width} height={height} reduced={reduced} />)}
  </View>;
}
