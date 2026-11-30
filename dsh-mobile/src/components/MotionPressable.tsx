import React, { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, type PressableProps, type View, type ViewStyle } from 'react-native';
import { MOTION, useMotionPreference } from '../design/motion';
import { haptic, type HapticKind } from '../design/haptics';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
export type MotionPressableProps = PressableProps & {
  feedback?: 'scale' | 'button' | 'icon' | 'row' | 'opacity' | 'none';
  haptic?: HapticKind | false;
};

/** Animate the original touch target, preserving flex, hitSlop and responder behavior. */
export const MotionPressable = forwardRef<View, MotionPressableProps>(function MotionPressable({
  feedback, haptic: hapticKind, style, onPressIn, onPressOut, onPress, ...props
}, ref) {
  const reduced = useMotionPreference();
  const progress = useRef(new Animated.Value(0)).current;
  const running = useRef<Animated.CompositeAnimation | null>(null);
  const [pressed, setPressed] = useState(false);
  const resolved = typeof style === 'function' ? style({ pressed }) : style;
  const base = StyleSheet.flatten(resolved) || {};
  // Full-screen dismiss layers and text-selection surfaces must remain stationary.
  const mode = feedback ?? (props.accessible === false || props.onLongPress || base.position === 'absolute' || !onPress ? 'none' : 'scale');
  const enabled = !reduced && !props.disabled && mode !== 'none';
  const scale = useMemo(() => progress.interpolate({ inputRange: [0, 1], outputRange: [1, mode === 'icon' ? 0.92 : mode === 'button' ? 0.965 : 0.985] }), [mode, progress]);
  const opacity = useMemo(() => progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.82] }), [progress]);
  const brightness = useMemo(() => progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.9] }), [progress]);

  useEffect(() => {
    if (!enabled) {
      running.current?.stop();
      progress.setValue(0);
      if (props.disabled) setPressed(false);
    }
    return () => { running.current?.stop(); };
  }, [enabled, progress, props.disabled]);

  const animate = (next: boolean) => {
    setPressed(next);
    running.current?.stop();
    if (!enabled) { progress.setValue(0); return; }
    running.current = Animated.spring(progress, {
      toValue: next ? 1 : 0, stiffness: 520, damping: 32, mass: 0.65, useNativeDriver: true,
    });
    running.current.start();
  };
  const transform = Array.isArray(base.transform) ? base.transform : [];
  const motionStyle: Animated.WithAnimatedObject<ViewStyle> | undefined = enabled
    ? mode === 'opacity'
      ? { opacity: Animated.multiply(typeof base.opacity === 'number' ? base.opacity : 1, opacity) }
      : mode === 'button'
        ? { opacity: Animated.multiply(typeof base.opacity === 'number' ? base.opacity : 1, brightness),
          ...(typeof base.transform === 'string' ? {} : { transform: [...transform, { scale }] }) }
      : typeof base.transform === 'string' ? undefined : { transform: [...transform, { scale }] }
    : undefined;

  return (
    <AnimatedPressable
      {...props}
      ref={ref}
      android_ripple={mode === 'row' ? props.android_ripple ?? { color: 'rgba(117,100,151,0.10)' } : props.android_ripple}
      style={[resolved, motionStyle, pressed && mode === 'icon' ? { backgroundColor: 'rgba(117,100,151,0.10)' } : null,
      ]}
      onPressIn={event => { animate(true); onPressIn?.(event); }}
      onPressOut={event => { animate(false); onPressOut?.(event); }}
      onPress={event => { haptic(hapticKind ?? (mode === 'button' || mode === 'icon' ? 'tap' : false)); onPress?.(event); }}
    />
  );
});
