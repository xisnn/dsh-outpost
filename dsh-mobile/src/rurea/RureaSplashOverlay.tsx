import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';

import {
  RUREA_SPLASH_PALETTE,
  RUREA_SPLASH_TIMING,
  resolveRureaSplashWhisper,
} from '../core/rureaSplash';
import { resolveBrandSplashSurface } from '../core/brandSplash';
import { useReduceMotion } from '../design/useReduceMotion';
import { brandArt } from '../core/brandArt';
import { useBrandIdentity, useDisplayName } from '../core/useBrand';
import { useTheme } from '../design/theme';

interface RureaSplashOverlayProps {
  ready?: boolean;
  onFinished: () => void;
}

export function RureaSplashOverlay({
  ready = true,
  onFinished,
}: RureaSplashOverlayProps) {
  const { width: windowWidth } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const { brand } = useBrandIdentity();
  const displayName = useDisplayName();
  const { isDark } = useTheme();
  // Scheme A: always match each brand's native light paper art edge even in dark mode (0px seam, zero flash).
  const splashSurface = resolveBrandSplashSurface(brand, isDark);
  const splashBg = splashSurface.bg;
  const splashArt = brandArt[brand].splash;
  const enteredAt = useRef(Date.now()).current;
  const [displayReady, setDisplayReady] = useState(false);

  const reveal = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  const exitOpacity = useRef(new Animated.Value(1)).current;
  const exitScale = useRef(new Animated.Value(1)).current;
  const sparkPulse = useRef(new Animated.Value(0)).current;
  const petalDrift = useRef(new Animated.Value(0)).current;
  const exitingRef = useRef(false);
  const finishedRef = useRef(false);

  const artSize = Math.min(Math.max(windowWidth, 280), 520);

  const completeOnce = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onFinished();
  }, [onFinished]);

  const startExit = useCallback(() => {
    if (exitingRef.current) return;
    exitingRef.current = true;
    if (reduceMotion) {
      completeOnce();
      return;
    }
    Animated.parallel([
      Animated.timing(exitOpacity, {
        toValue: 0,
        duration: RUREA_SPLASH_TIMING.exitFadeMs,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(exitScale, {
        toValue: 1.035,
        duration: RUREA_SPLASH_TIMING.exitFadeMs,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) completeOnce();
      else completeOnce();
    });
  }, [completeOnce, exitOpacity, exitScale, reduceMotion]);

  useEffect(() => {
    if (reduceMotion) {
      reveal.setValue(1);
    } else {
      Animated.timing(reveal, {
        toValue: 1,
        duration: RUREA_SPLASH_TIMING.revealMs,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    }

    let sparkLoop: Animated.CompositeAnimation | null = null;
    let petalLoop: Animated.CompositeAnimation | null = null;
    if (!reduceMotion) {
      sparkLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(sparkPulse, {
            toValue: 1,
            duration: 1400,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(sparkPulse, {
            toValue: 0,
            duration: 1400,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );
      petalLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(petalDrift, {
            toValue: 1,
            duration: 6200,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(petalDrift, {
            toValue: 0,
            duration: 0,
            useNativeDriver: true,
          }),
        ]),
      );
      sparkLoop.start();
      petalLoop.start();
    }

    return () => {
      sparkLoop?.stop();
      petalLoop?.stop();
    };
  }, [petalDrift, reduceMotion, reveal, sparkPulse]);

  useEffect(() => {
    const elapsed = Date.now() - enteredAt;
    const badge = ready ? setTimeout(() => setDisplayReady(true), Math.max(0, 780 - elapsed)) : undefined;
    const due = ready ? RUREA_SPLASH_TIMING.minShowcaseMs : RUREA_SPLASH_TIMING.maxShowcaseMs;
    const exit = setTimeout(startExit, Math.max(0, due - elapsed));
    return () => { clearTimeout(badge); clearTimeout(exit); };
  }, [enteredAt, ready, startExit]);

  const artScale = reveal.interpolate({
    inputRange: [0, 1],
    outputRange: [1.035, 1],
  });
  const footerTranslateY = reveal.interpolate({
    inputRange: [0, 1],
    outputRange: [14, 0],
  });
  const goldScale = sparkPulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.88, 1.18],
  });
  const goldOpacity = sparkPulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.64, 1],
  });
  const blueOpacity = sparkPulse.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0.58],
  });
  const petal1X = petalDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 26],
  });
  const petal1Y = petalDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [-8, 38],
  });
  const petal1Rot = petalDrift.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '42deg'],
  });
  const petal1Opacity = petalDrift.interpolate({
    inputRange: [0, 0.15, 0.8, 1],
    outputRange: [0, 0.8, 0.72, 0],
  });
  const petal2X = petalDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [14, -18],
  });
  const petal2Y = petalDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [-6, 32],
  });

  const whisper = resolveRureaSplashWhisper(displayReady);

  return (
    <Animated.View
      needsOffscreenAlphaCompositing
      style={[
        styles.root,
        {
          backgroundColor: splashBg,
          opacity: exitOpacity,
          transform: [{ scale: exitScale }],
        },
      ]}
    >
      <Pressable
        style={styles.pressArea}
        onPress={startExit}
        accessibilityRole="button"
        accessibilityLabel={`${displayName} 开屏动画，轻触跳过`}
      >
        <View style={styles.topSpacer} />

        <Animated.View
          style={[
            styles.artWrap,
            {
              width: artSize,
              height: artSize,
              opacity: reveal,
              transform: [{ scale: artScale }],
            },
          ]}
        >
          <Image
            source={splashArt}
            style={{ width: artSize, height: artSize }}
            resizeMode="contain"
          />
          <View pointerEvents="none" style={styles.particlesLayer}>
            <Animated.View
              style={[
                styles.petal,
                styles.petalOne,
                {
                  opacity: petal1Opacity,
                  transform: [
                    { translateX: petal1X },
                    { translateY: petal1Y },
                    { rotate: petal1Rot },
                  ],
                },
              ]}
            />
            <Animated.View
              style={[
                styles.petal,
                styles.petalTwo,
                {
                  opacity: petal1Opacity,
                  transform: [
                    { translateX: petal2X },
                    { translateY: petal2Y },
                    { rotate: petal1Rot },
                  ],
                },
              ]}
            />
            <Animated.View
              style={[
                styles.spark,
                styles.sparkGoldOne,
                {
                  opacity: goldOpacity,
                  transform: [{ scale: goldScale }],
                },
              ]}
            />
            <Animated.View
              style={[
                styles.spark,
                styles.sparkGoldTwo,
                {
                  opacity: goldOpacity,
                  transform: [{ scale: goldScale }],
                },
              ]}
            />
            <Animated.View
              style={[
                styles.spark,
                styles.sparkBlueOne,
                {
                  opacity: blueOpacity,
                  transform: [{ scale: goldScale }],
                },
              ]}
            />
          </View>
        </Animated.View>

        <View style={styles.bottomSpacer} />

        <Animated.View
          style={[
            styles.footer,
            {
              opacity: reveal,
              transform: [{ translateY: footerTranslateY }],
            },
          ]}
        >
          <Text style={[styles.tagline, { color: splashSurface.subtitle }]}>萤火微明 · 并肩随行</Text>
          <View
            style={[
              styles.pill,
              {
                backgroundColor: splashSurface.pillBg,
                borderColor: splashSurface.pillBorder,
              },
            ]}
          >
            <Animated.View
              style={[
                styles.pillDot,
                {
                  backgroundColor: displayReady
                    ? RUREA_SPLASH_PALETTE.readyMint
                    : RUREA_SPLASH_PALETTE.fireflyGold,
                  transform: [{ scale: goldScale }],
                },
              ]}
            />
            <Text style={[styles.pillText, { color: splashSurface.subtitle }]}>{whisper}</Text>
          </View>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 999,
  },
  pressArea: {
    flex: 1,
    alignItems: 'center',
    paddingBottom: 42,
  },
  topSpacer: {
    flex: 1,
  },
  bottomSpacer: {
    flex: 0.75,
  },
  artWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  particlesLayer: {
    ...StyleSheet.absoluteFillObject,
  },
  petal: {
    position: 'absolute',
    width: 10,
    height: 6,
    borderTopLeftRadius: 8,
    borderBottomRightRadius: 8,
    borderTopRightRadius: 2,
    borderBottomLeftRadius: 3,
    backgroundColor: RUREA_SPLASH_PALETTE.petalRose,
  },
  petalOne: {
    top: '20%',
    left: '28%',
  },
  petalTwo: {
    top: '35%',
    right: '16%',
    width: 8,
    height: 5,
  },
  spark: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderRadius: 999,
  },
  sparkGoldOne: {
    top: '27%',
    right: '21%',
    backgroundColor: RUREA_SPLASH_PALETTE.fireflyGold,
    borderWidth: 1,
    borderColor: RUREA_SPLASH_PALETTE.fireflyCore,
  },
  sparkGoldTwo: {
    top: '46%',
    right: '11%',
    width: 5,
    height: 5,
    backgroundColor: RUREA_SPLASH_PALETTE.fireflyGold,
  },
  sparkBlueOne: {
    top: '60%',
    left: '48%',
    width: 5,
    height: 5,
    backgroundColor: RUREA_SPLASH_PALETTE.starBlue,
  },
  footer: {
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 24,
  },
  tagline: {
    fontFamily: Platform.select({ ios: 'Georgia', android: 'serif', default: 'serif' }),
    fontSize: 13.5,
    letterSpacing: 0.8,
    color: RUREA_SPLASH_PALETTE.subtitle,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: RUREA_SPLASH_PALETTE.pillBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: RUREA_SPLASH_PALETTE.pillBorder,
  },
  pillDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  pillText: {
    fontSize: 12,
    color: RUREA_SPLASH_PALETTE.subtitle,
  },
});
