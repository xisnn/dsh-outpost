import React, { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, type GestureResponderEvent, type PressableProps, type View, type ViewStyle } from 'react-native';
import { useMotionPreference } from '../design/motion';
import { haptic, type HapticKind } from '../design/haptics';
import { useThemeOptional } from '../design/theme';
import { brandAlphaColor } from '../core/gesturePhysics';
import { useNavigationInput } from '../nav/NavigationPane';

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
  feedback, haptic: hapticKind, style, children, onPressIn, onPressOut, onPress, onLongPress, ...props
}, ref) {
  const ownsInput = useNavigationInput();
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
  const mode = feedback ?? (props.accessible === false || onLongPress || base.position === 'absolute' || !onPress ? 'none' : 'scale');
  // 结构化动效节点仅随 reduced/mode 决定，不随 props.disabled 反复拆装；
  // 防止全站按钮在 busy 切换 disabled={true/false} 时触发原生 AnimatedProps 卸载重建与子组件重挂载闪屏。
  const hasMotion = !reduced && mode !== 'none';
  const canAnimate = hasMotion && !props.disabled;
  const scale = useMemo(() => progress.interpolate({ inputRange: [0, 1], outputRange: [1, mode === 'icon' ? 0.92 : mode === 'button' ? 0.965 : 0.985] }), [mode, progress]);
  const opacity = useMemo(() => progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.82] }), [progress]);
  const brightness = useMemo(() => progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.9] }), [progress]);

  useEffect(() => {
    if (!canAnimate) {
      running.current?.stop();
      progress.setValue(0);
      if (props.disabled && styleIsFn) setPressed(false);
    }
    return () => { running.current?.stop(); };
  }, [canAnimate, progress, props.disabled, styleIsFn]);

  const animate = (next: boolean) => {
    if (styleIsFn) setPressed(next);
    running.current?.stop();
    if (!canAnimate) { progress.setValue(mode === 'row' && next && !props.disabled ? 1 : 0); return; }
    running.current = next ? Animated.timing(progress, {
      toValue: 1, duration: 65, useNativeDriver: true,
    }) : Animated.spring(progress, {
      toValue: 0, stiffness: 540, damping: 30, mass: 0.6, useNativeDriver: true,
    });
    running.current.start();
  };

  const baseOpacity = typeof base.opacity === 'number' ? base.opacity : 1;
  const multipliedOpacity = useMemo(
    () => (baseOpacity === 1 ? opacity : Animated.multiply(baseOpacity, opacity)),
    [baseOpacity, opacity],
  );
  const multipliedBrightness = useMemo(
    () => (baseOpacity === 1 ? brightness : Animated.multiply(baseOpacity, brightness)),
    [baseOpacity, brightness],
  );

  const hasCustomTransform = Array.isArray(base.transform) && base.transform.length > 0;
  const baseTransform = Array.isArray(base.transform) ? base.transform : undefined;
  const baseTransformIsString = typeof base.transform === 'string';

  // 无外部 transform 时完全复用缓存对象，杜绝 Fabric 每次重渲染重建 Animated 节点导致点击闪烁。
  const staticMotionStyle = useMemo<Animated.WithAnimatedObject<ViewStyle> | undefined>(() => {
    if (!hasMotion) return undefined;
    if (mode === 'opacity') {
      return { opacity: multipliedOpacity };
    }
    if (mode === 'button') {
      return {
        opacity: multipliedBrightness,
        transform: [{ scale }],
      };
    }
    return { transform: [{ scale }] };
  }, [hasMotion, mode, multipliedBrightness, multipliedOpacity, scale]);

  const motionStyle: Animated.WithAnimatedObject<ViewStyle> | undefined = !hasMotion || mode === 'row'
    ? undefined
    : !hasCustomTransform && !baseTransformIsString
      ? staticMotionStyle
      : mode === 'opacity'
        ? { opacity: multipliedOpacity }
        : mode === 'button'
          ? {
              opacity: multipliedBrightness,
              ...(baseTransformIsString ? {} : { transform: [...(baseTransform ?? []), { scale }] }),
            }
          : baseTransformIsString
            ? undefined
            : { transform: [...(baseTransform ?? []), { scale }] };

  const overlayColor = useMemo(
    () => brandAlphaColor(brandColor, mode === 'icon' ? 0.14 : 0.08),
    [brandColor, mode],
  );

  const showNativeOverlay = mode === 'row' || (hasMotion && mode === 'icon');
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
      onPressIn={(event: GestureResponderEvent) => {
        if (!ownsInput()) return;
        animate(true);
        onPressIn?.(event);
      }}
      onPressOut={(event: GestureResponderEvent) => { animate(false); onPressOut?.(event); }}
      onPress={(event: GestureResponderEvent) => {
        if (!ownsInput()) return;
        haptic(hapticKind ?? (mode === 'button' || mode === 'icon' ? 'tap' : false));
        onPress?.(event);
      }}
      onLongPress={onLongPress && ((event: GestureResponderEvent) => { if (ownsInput()) onLongPress(event); })}
    />
  );
});
