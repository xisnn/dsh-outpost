import React, { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, type GestureResponderEvent, type PressableProps, type View, type ViewStyle } from 'react-native';
import { useMotionPreference } from '../design/motion';
import { haptic, type HapticKind } from '../design/haptics';
import { useThemeOptional } from '../design/theme';
import { brandAlphaColor } from '../core/gesturePhysics';

const AnimatedPressable: typeof Animated.View | any = Animated?.createAnimatedComponent
  ? Animated.createAnimatedComponent(Pressable)
  : Pressable;
export type MotionPressableProps = PressableProps & {
  feedback?: 'scale' | 'button' | 'icon' | 'row' | 'opacity' | 'none';
  haptic?: HapticKind | false;
};

const wrapRef: typeof forwardRef = typeof forwardRef === 'function'
  ? forwardRef
  : (((render: unknown) => render) as unknown as typeof forwardRef);

/** Animate the original touch target, preserving flex, hitSlop and responder behavior. */
export const MotionPressable = wrapRef<View, MotionPressableProps>(function MotionPressable({
  feedback, haptic: hapticKind, style, children, onPressIn, onPressOut, onPress, ...props
}, ref) {
  const reduced = useMotionPreference();
  const tv = useThemeOptional();
  const brandColor = tv?.colors?.brand;
  const progress = useRef(new Animated.Value(0)).current;
  const running = useRef<Animated.CompositeAnimation | null>(null);
  const styleIsFn = typeof style === 'function';
  const [pressed, setPressed] = useState(false);
  const resolved = styleIsFn ? style({ pressed }) : style;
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
      if (props.disabled && styleIsFn) setPressed(false);
    }
    return () => { running.current?.stop(); };
  }, [enabled, progress, props.disabled, styleIsFn]);

  const animate = (next: boolean) => {
    if (styleIsFn) setPressed(next);
    running.current?.stop();
    if (!enabled) { progress.setValue(0); return; }
    running.current = Animated.spring(progress, {
      toValue: next ? 1 : 0, stiffness: 540, damping: 30, mass: 0.6, useNativeDriver: true,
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

  const overlayColor = useMemo(
    () => brandAlphaColor(brandColor, mode === 'icon' ? 0.14 : 0.08),
    [brandColor, mode],
  );

  const showNativeOverlay = enabled && (mode === 'icon' || mode === 'row');
  const content = showNativeOverlay && typeof children !== 'function'
    ? (
      <>
        <Animated.View
          pointerEvents="none"
          accessible={false}
          style={[
            StyleSheet.absoluteFillObject,
            {
              backgroundColor: overlayColor,
              borderRadius: typeof base.borderRadius === 'number' ? base.borderRadius : 0,
              opacity: progress,
            },
          ]}
        />
        {children}
      </>
    )
    : children;

  return (
    <AnimatedPressable
      {...props}
      ref={ref}
      children={content}
      style={[resolved, motionStyle]}
      onPressIn={(event: GestureResponderEvent) => { animate(true); onPressIn?.(event); }}
      onPressOut={(event: GestureResponderEvent) => { animate(false); onPressOut?.(event); }}
      onPress={(event: GestureResponderEvent) => { haptic(hapticKind ?? (mode === 'button' || mode === 'icon' ? 'tap' : false)); onPress?.(event); }}
    />
  );
});
