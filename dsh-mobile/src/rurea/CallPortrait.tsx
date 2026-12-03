import React, {memo, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, Easing, Image, StyleSheet, View} from 'react-native';
import {RUREA_AVATAR_TIMING} from '../core/rureaAvatarMotion';

const openFrame = require('./assets/rurea-voice-call-bg.jpg');
// Lossless crop of rurea-voice-call-bg-blink.jpg at (445,434), sized in source pixels.
const closedEye = require('./assets/call-eyelid.png');
const petals = [0.02, 0.17, 0.31, 0.52, 0.68];

function useBlink(enabled: boolean) {
  const elapsed = useRef(new Animated.Value(0)).current;
  const duration = RUREA_AVATAR_TIMING.tapBlinkMs;
  const opacity = useMemo(() => elapsed.interpolate({
    inputRange: [0, 55, duration - 65, duration],
    outputRange: [0, 1, 1, 0],
  }), [elapsed, duration]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let animation: Animated.CompositeAnimation;
    const schedule = (previousBlinkMs: number) => {
      elapsed.setValue(0);
      animation = Animated.timing(elapsed, {
        toValue: duration, duration, delay: 5500 + Math.random() * 3000 - previousBlinkMs,
        easing: Easing.linear, useNativeDriver: true, isInteraction: false,
      });
      animation.start(({finished}) => { if (active && finished) schedule(duration); });
    };
    schedule(0);
    return () => {
      active = false;
      animation.stop();
      elapsed.setValue(0);
    };
  }, [enabled, elapsed, duration]);
  return enabled ? opacity : 0;
}

const Petal = memo(function Petal({index, width, height}: {index: number; width: number; height: number}) {
  const time = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const drift = Animated.loop(Animated.timing(time, {toValue: 1, duration: 9700 + index * 770,
      easing: Easing.linear, useNativeDriver: true, isInteraction: false}));
    drift.start(); return () => drift.stop();
  }, [time, index]);
  const phase = Animated.modulo(Animated.add(time, index * 0.213), 1);
  return <Animated.View style={[styles.petal, {left: width * petals[index], width: 5 + index % 3, opacity: 0.38 + index % 3 * 0.1,
    transform: [{translateY: phase.interpolate({inputRange: [0, 1], outputRange: [-12, height + 12]})},
      {translateX: phase.interpolate({inputRange: [0, 0.24, 0.55, 0.78, 1], outputRange: [0, 41, 12, 65, 50]})},
      {rotate: phase.interpolate({inputRange: [0, 1], outputRange: ['-38deg', '206deg']})}]}]} />;
});

// This layer owns the portrait frames. A future loop can share its cover rectangle and static poster.
export const CallPortrait = memo(function CallPortrait({width, height, animate, dark, energy}: {
  width: number; height: number; animate: boolean; dark: boolean; energy: Animated.Value;
}) {
  const [loaded, setLoaded] = useState(false);
  const eyelidOpacity = useBlink(animate && loaded);
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    pulse.setValue(0);
    if (!animate) return;
    const cycle = Animated.loop(Animated.sequence([1, 0].map(toValue => Animated.timing(pulse,
      {toValue, duration: 2200, easing: Easing.inOut(Easing.sin), useNativeDriver: true, isInteraction: false}))));
    cycle.start(); return () => cycle.stop();
  }, [animate, pulse]);
  const scale = Math.max(width / 768, height / 1376);
  const frame = {width: 768 * scale, height: 1376 * scale};
  const left = (width - frame.width) / 2, top = (height - frame.height) / 2;
  const moon = 840 * scale;
  return <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
    <Image accessible={false} source={openFrame} resizeMode="stretch" fadeDuration={0} style={[styles.absolute, frame, {left, top}]} />
    <Animated.Image accessible={false} source={closedEye} resizeMode="stretch" fadeDuration={0} onLoad={() => setLoaded(true)}
      style={[styles.absolute, {left: left + 445 * scale, top: top + 434 * scale, width: 98 * scale, height: 67 * scale, opacity: eyelidOpacity}]} />
    {dark && <View style={[StyleSheet.absoluteFill, {backgroundColor: 'rgba(32,21,49,0.56)'}]} />}
    <Animated.Image source={require('./assets/call-moon.png')} style={[styles.absolute,
      {width: moon, height: moon, left: left + 377 * scale - moon / 2, top: top + 498 * scale - moon / 2,
        opacity: animate ? pulse.interpolate({inputRange: [0, 1], outputRange: [0.12, 0.29]}) : 0.17,
        transform: [{scale: animate ? Animated.add(1, Animated.add(Animated.multiply(pulse, 0.016), Animated.multiply(energy, 0.024))) : 1}] }]} />
    {animate && petals.map((_, index) => <Petal key={index} index={index} width={width} height={height} />)}
  </View>;
});

const styles = StyleSheet.create({absolute: {position: 'absolute'},
  petal: {position: 'absolute', height: 10, borderTopLeftRadius: 7, borderBottomRightRadius: 7, borderTopRightRadius: 2, backgroundColor: '#F4CDDA'}});
