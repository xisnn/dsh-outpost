import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, Easing, Image, StyleSheet, View } from 'react-native';

import { MotionPressable } from './MotionPressable';
import { RUREA_AVATAR_TIMING, resolveAvatarAuraTone } from '../core/rureaAvatarMotion';
import { useTheme } from '../design/theme';
import { useReduceMotion } from '../design/useReduceMotion';
import { useBrandAvatar, useDisplayName } from '../core/useBrand';
import { avatars, BuddyAvatar, resolveBuddyAvatarSource } from './BuddyAvatar';

export interface RureaLiveAvatarProps {
  variant?: 'hero' | 'compact';
  size?: number;
  active?: boolean;
  visible?: boolean;
  unconfigured?: boolean;
  statusDotColor?: string;
  onTap?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  imageAccessibilityLabel?: string;
  /** 当前伙伴的头像值。未传时继续使用当前品牌头像。 */
  avatarValue?: string;
  reduceMotionOverride?: boolean;
}

export function RureaLiveAvatar({
  variant = 'hero',
  size,
  active = false,
  visible = true,
  unconfigured = false,
  statusDotColor,
  onTap,
  accessibilityLabel,
  accessibilityHint,
  imageAccessibilityLabel,
  avatarValue,
  reduceMotionOverride,
}: RureaLiveAvatarProps) {
  const { colors: C } = useTheme();
  const brandAvatar = useBrandAvatar();
  const buddySource = resolveBuddyAvatarSource(avatarValue);
  const legacyBuddyAvatar = avatarValue && avatars[avatarValue] ? avatarValue : undefined;
  const avatar = buddySource
    ? {source: buddySource, live: buddySource, blink: null}
    : brandAvatar;
  const displayName = useDisplayName();
  const systemReduceMotion = useReduceMotion();
  const reduceMotion = reduceMotionOverride ?? systemReduceMotion;
  const shouldAnimate = !reduceMotion;

  const isHero = variant === 'hero';
  const stageSize = size ?? (isHero ? 96 : 22);
  const discSize = isHero ? Math.round(stageSize * 0.74) : stageSize;
  const frameSize = isHero ? discSize + 4 : discSize;
  const orbitSize = stageSize - 8;
  const haloSize = stageSize - 10;

  const tone = useMemo(
    () => resolveAvatarAuraTone(active ? 'active' : unconfigured ? 'unconfigured' : 'idle'),
    [active, unconfigured],
  );
  const ringColor = C[tone.ringRole];
  const haloColor = C[tone.haloRole];
  const compactDotSize = useMemo(() => Math.max(6, Math.round(stageSize * 0.36)), [stageSize]);

  // Hero GPU animation drivers
  const floatDriver = useRef(new Animated.Value(0)).current;
  const orbitDriver = useRef(new Animated.Value(0)).current;
  const sparkDriver = useRef(new Animated.Value(0)).current;
  const petalDriver = useRef(new Animated.Value(0)).current;
  const tapBounce = useRef(new Animated.Value(1)).current;
  const tapBlink = useRef(new Animated.Value(0)).current;
  const tapRippleScale = useRef(new Animated.Value(0.88)).current;
  const tapRippleOpacity = useRef(new Animated.Value(0)).current;

  // Compact active aura driver
  const activePulse = useRef(new Animated.Value(0)).current;

  // 前后台切换恢复节拍：Android Fabric 在后台切回或页面复现后可能丢失循环驱动，强制归零重启。
  const [resumeTick, setResumeTick] = useState(0);
  const appStateRef = useRef<string>(typeof AppState?.currentState === 'string' ? AppState.currentState : 'active');
  useEffect(() => {
    if (!shouldAnimate || typeof AppState?.addEventListener !== 'function') return;
    const sub = AppState.addEventListener('change', (nextState) => {
      const wasActive = appStateRef.current === 'active';
      appStateRef.current = nextState;
      if (!wasActive && nextState === 'active') {
        setResumeTick((tick) => tick + 1);
      }
    });
    return () => sub?.remove?.();
  }, [shouldAnimate]);

  // Hero 持续循环与 active 解耦：发消息/回复切换 running 时绝不中断旋转光环；每次启动前必须归零防卡死在 1。
  useEffect(() => {
    if (!isHero) return;
    if (!shouldAnimate || !visible) {
      floatDriver.stopAnimation?.();
      orbitDriver.stopAnimation?.();
      sparkDriver.stopAnimation?.();
      petalDriver.stopAnimation?.();
      floatDriver.setValue(0);
      orbitDriver.setValue(0);
      sparkDriver.setValue(0);
      petalDriver.setValue(0);
      if (!shouldAnimate) {
        tapBounce.setValue(1);
        tapBlink.setValue(0);
        tapRippleOpacity.setValue(0);
      }
      return;
    }

    floatDriver.stopAnimation?.();
    orbitDriver.stopAnimation?.();
    sparkDriver.stopAnimation?.();
    petalDriver.stopAnimation?.();
    floatDriver.setValue(0);
    orbitDriver.setValue(0);
    sparkDriver.setValue(0);
    petalDriver.setValue(0);

    const floatLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(floatDriver, {
          toValue: 1,
          duration: RUREA_AVATAR_TIMING.floatCycleMs / 2,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(floatDriver, {
          toValue: 0,
          duration: RUREA_AVATAR_TIMING.floatCycleMs / 2,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
      { resetBeforeIteration: true },
    );

    const orbitLoop = Animated.loop(
      Animated.timing(orbitDriver, {
        toValue: 1,
        duration: RUREA_AVATAR_TIMING.orbitCycleMs,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
      { resetBeforeIteration: true },
    );

    const sparkLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(sparkDriver, {
          toValue: 1,
          duration: RUREA_AVATAR_TIMING.sparkCycleMs / 2,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(sparkDriver, {
          toValue: 0,
          duration: RUREA_AVATAR_TIMING.sparkCycleMs / 2,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
      { resetBeforeIteration: true },
    );

    const petalLoop = Animated.loop(
      Animated.timing(petalDriver, {
        toValue: 1,
        duration: RUREA_AVATAR_TIMING.petalCycleMs,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
      { resetBeforeIteration: true },
    );

    const runningLoops = [floatLoop, orbitLoop, sparkLoop, petalLoop];
    for (const loop of runningLoops) loop.start();

    return () => {
      for (const loop of runningLoops) loop.stop();
    };
  }, [floatDriver, isHero, orbitDriver, petalDriver, resumeTick, shouldAnimate, sparkDriver, tapBlink, tapBounce, tapRippleOpacity, visible]);

  // Compact 头像脉动独立管理，与 Hero 旋转完全隔离
  useEffect(() => {
    if (isHero) return;
    if (!shouldAnimate || !visible || !active) {
      activePulse.stopAnimation?.();
      activePulse.setValue(0);
      return;
    }

    activePulse.stopAnimation?.();
    activePulse.setValue(0);
    const pulseLoop = Animated.loop(
      Animated.timing(activePulse, {
        toValue: 1,
        duration: RUREA_AVATAR_TIMING.activePulseCycleMs,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
        isInteraction: false,
      }),
      { resetBeforeIteration: true },
    );
    pulseLoop.start();
    return () => {
      pulseLoop.stop();
    };
  }, [active, activePulse, isHero, resumeTick, shouldAnimate, visible]);

  const handleHeroTap = () => {
    if (shouldAnimate) {
      tapBlink.setValue(0);
      tapRippleScale.setValue(0.88);
      tapRippleOpacity.setValue(0.62);
      tapBounce.setValue(0.93);

      Animated.parallel([
        Animated.sequence([
          Animated.timing(tapBlink, {
            toValue: 1,
            duration: 75,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(tapBlink, {
            toValue: 0,
            duration: Math.max(95, RUREA_AVATAR_TIMING.tapBlinkMs - 75),
            easing: Easing.in(Easing.cubic),
            useNativeDriver: true,
          }),
        ]),
        Animated.spring(tapBounce, {
          toValue: 1,
          friction: 5,
          tension: 210,
          useNativeDriver: true,
        }),
        Animated.timing(tapRippleScale, {
          toValue: 1.4,
          duration: RUREA_AVATAR_TIMING.tapRippleMs,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(tapRippleOpacity, {
          toValue: 0,
          duration: RUREA_AVATAR_TIMING.tapRippleMs,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    }
    onTap?.();
  };

  if (!isHero) {
    const auraScale = activePulse.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1.34] });
    const auraOpacity = activePulse.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0.65, 0.52, 0] });
    const dotScale = activePulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.18, 1] });
    const compactRingSize = stageSize + 6;

    return (
      <View
        style={[
          styles.compactWrap,
          { width: stageSize, height: stageSize },
        ]}
      >
        {active && shouldAnimate ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.compactAura,
              {
                width: compactRingSize,
                height: compactRingSize,
                borderRadius: compactRingSize / 2,
                borderColor: C.gold,
                opacity: auraOpacity,
                transform: [{ scale: auraScale }],
              },
            ]}
          />
        ) : null}
        <View
          style={[
            styles.compactCircle,
            {
              width: stageSize,
              height: stageSize,
              borderRadius: stageSize / 2,
              backgroundColor: C.brandWash,
              borderColor: active ? C.gold : C.borderStrong,
            },
          ]}
        >
          {legacyBuddyAvatar ? (
            <BuddyAvatar value={legacyBuddyAvatar} size={stageSize} />
          ) : (
            <Image
              source={avatar.source}
              style={{ width: stageSize, height: stageSize, borderRadius: stageSize / 2 }}
              resizeMode="cover"
              accessibilityLabel={imageAccessibilityLabel}
            />
          )}
        </View>
        {statusDotColor && (active || unconfigured) ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.compactDot,
              {
                width: compactDotSize,
                height: compactDotSize,
                borderRadius: compactDotSize / 2,
                backgroundColor: statusDotColor,
                borderColor: C.bg,
                transform: active && shouldAnimate ? [{ scale: dotScale }] : undefined,
              },
            ]}
          />
        ) : null}
      </View>
    );
  }

  const floatY = floatDriver.interpolate({ inputRange: [0, 1], outputRange: [2.2, -3.4] });
  const floatScale = floatDriver.interpolate({ inputRange: [0, 1], outputRange: [1, 1.018] });
  const haloScale = floatDriver.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.07] });
  const haloOpacity = floatDriver.interpolate({ inputRange: [0, 1], outputRange: [0.42, 0.78] });
  const orbitRotate = orbitDriver.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const sparkScale = sparkDriver.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1.22] });
  const sparkOpacity = sparkDriver.interpolate({ inputRange: [0, 1], outputRange: [0.76, 1] });
  const starScale = sparkDriver.interpolate({ inputRange: [0, 1], outputRange: [1.15, 0.75] });
  const starOpacity = sparkDriver.interpolate({ inputRange: [0, 1], outputRange: [0.95, 0.45] });
  const petalX = petalDriver.interpolate({ inputRange: [0, 1], outputRange: [-18, 22] });
  const petalY = petalDriver.interpolate({ inputRange: [0, 1], outputRange: [-14, 16] });
  const petalRotate = petalDriver.interpolate({ inputRange: [0, 1], outputRange: ['-16deg', '28deg'] });
  const petalOpacity = petalDriver.interpolate({
    inputRange: [0, 0.18, 0.8, 1],
    outputRange: [0, 0.88, 0.75, 0],
  });

  const discStyle = { width: discSize, height: discSize, borderRadius: discSize / 2 };

  const stageContent = (
    <View style={[styles.heroStage, { width: stageSize, height: stageSize }]}>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.heroHalo,
          {
            width: haloSize,
            height: haloSize,
            borderRadius: haloSize / 2,
            backgroundColor: haloColor,
            opacity: shouldAnimate ? haloOpacity : 0.46,
            transform: shouldAnimate ? [{ scale: haloScale }] : undefined,
          },
        ]}
      />

      {shouldAnimate ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.tapRipple,
            {
              width: frameSize + 6,
              height: frameSize + 6,
              borderRadius: (frameSize + 6) / 2,
              borderColor: C.gold,
              opacity: tapRippleOpacity,
              transform: [{ scale: tapRippleScale }],
            },
          ]}
        />
      ) : null}

      <Animated.View
        pointerEvents="none"
        style={[
          styles.orbitRing,
          {
            width: orbitSize,
            height: orbitSize,
            borderRadius: orbitSize / 2,
            borderTopColor: ringColor,
            borderRightColor: C.accentBright,
            transform: shouldAnimate ? [{ rotate: orbitRotate }] : undefined,
          },
        ]}
      >
        <View style={[styles.orbitBeadPrimary, { backgroundColor: C.gold }]} />
        <View style={[styles.orbitBeadSecondary, { backgroundColor: C.accentBright }]} />
      </Animated.View>

      <Animated.View style={shouldAnimate ? { transform: [{ scale: tapBounce }] } : undefined}>
        <Animated.View
          style={[
            styles.heroFrame,
            {
              width: frameSize,
              height: frameSize,
              borderRadius: frameSize / 2,
              backgroundColor: C.brandWash,
              borderColor: ringColor,
              transform: shouldAnimate ? [{ translateY: floatY }, { scale: floatScale }] : undefined,
            },
          ]}
        >
          <View
            style={[
              styles.heroInner,
              discStyle,
              { backgroundColor: C.surfaceElevated },
            ]}
          >
            {legacyBuddyAvatar ? (
              <BuddyAvatar value={legacyBuddyAvatar} size={discSize} />
            ) : (
              <Image
                source={visible && shouldAnimate ? avatar.live : avatar.source}
                style={discStyle}
                resizeMode="cover"
                accessibilityLabel={imageAccessibilityLabel}
              />
            )}
            {shouldAnimate && avatar.blink ? (
              <Animated.View
                pointerEvents="none"
                style={[StyleSheet.absoluteFillObject, { opacity: tapBlink }]}
              >
                <Image
                  source={avatar.blink}
                  style={discStyle}
                  resizeMode="cover"
                />
              </Animated.View>
            ) : null}
          </View>
        </Animated.View>
      </Animated.View>

      {shouldAnimate ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.sakuraPetal,
            {
              backgroundColor: C.sakura,
              opacity: petalOpacity,
              transform: [{ translateX: petalX }, { translateY: petalY }, { rotate: petalRotate }],
            },
          ]}
        />
      ) : null}

      <Animated.View
        pointerEvents="none"
        style={[
          styles.starSpark,
          {
            backgroundColor: C.gold,
            opacity: shouldAnimate ? starOpacity : 0.72,
            transform: shouldAnimate
              ? [{ rotate: '45deg' }, { scale: starScale }]
              : [{ rotate: '45deg' }],
          },
        ]}
      />

      <Animated.View
        pointerEvents="none"
        style={[
          styles.fireflySpark,
          {
            backgroundColor: C.gold,
            borderColor: C.bg,
            opacity: shouldAnimate ? sparkOpacity : 0.92,
            transform: shouldAnimate ? [{ scale: sparkScale }] : undefined,
          },
        ]}
      />
    </View>
  );

  return (
    <MotionPressable
      onPress={handleHeroTap}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `与 ${displayName} 互动`}
      accessibilityHint={accessibilityHint ?? `轻触可让 ${displayName} 眨眼并显示问候`}
      style={styles.heroPressable}
    >
      {stageContent}
    </MotionPressable>
  );
}

const styles = StyleSheet.create({
  compactWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  compactAura: {
    position: 'absolute',
    borderWidth: 1.5,
  },
  compactCircle: {
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  compactDot: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    borderWidth: 1.5,
  },
  heroPressable: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroStage: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  heroHalo: {
    position: 'absolute',
  },
  tapRipple: {
    position: 'absolute',
    borderWidth: 1.5,
  },
  orbitRing: {
    position: 'absolute',
    borderWidth: 1.2,
    borderColor: 'transparent',
  },
  orbitBeadPrimary: {
    position: 'absolute',
    top: 4,
    right: 12,
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  orbitBeadSecondary: {
    position: 'absolute',
    left: 10,
    bottom: 8,
    width: 3.5,
    height: 3.5,
    borderRadius: 1.75,
    opacity: 0.72,
  },
  heroFrame: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.2,
  },
  heroInner: {
    overflow: 'hidden',
    position: 'relative',
  },
  sakuraPetal: {
    position: 'absolute',
    top: 22,
    left: 20,
    width: 7,
    height: 4.5,
    borderTopLeftRadius: 5,
    borderTopRightRadius: 2,
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 5,
  },
  starSpark: {
    position: 'absolute',
    top: 11,
    right: 12,
    width: 4.5,
    height: 4.5,
    borderRadius: 1,
  },
  fireflySpark: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    width: 11,
    height: 11,
    borderRadius: 5.5,
    borderWidth: 2,
  },
});
