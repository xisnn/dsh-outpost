import React, {memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {
  Animated,
  DeviceEventEmitter,
  Easing,
  findNodeHandle,
  Image,
  Platform,
  requireNativeComponent,
  StyleSheet,
  UIManager,
  View,
} from 'react-native';
import {RUREA_AVATAR_TIMING} from '../core/rureaAvatarMotion';
import {brandArt} from '../core/brandArt';
import type {CallState} from '../core/voiceCall';
import type {BrandId} from '../design/tokens';
import {
  getRureaSceneMode,
  type CallBackgroundSelection,
  type ResolvedRureaScene,
  type RureaSceneMode,
} from './callBackgroundStore';
import {
  LIVE2D_AUDIO_THROTTLE_MS,
  LIVE2D_READY_TIMEOUT_MS,
  mapVoiceCallStateToLive2D,
  parseLive2DBridgeEvent,
  shouldUseLive2DPortrait,
  type Live2DCallMode,
  type Live2DErrorEvent,
  type Live2DReadyEvent,
} from './callLive2DBridge';

// Lossless crop of rurea-voice-call-bg-blink.jpg at (445,434), sized in source pixels.
const closedEye = require('./assets/call-eyelid.png');
const petals = [0.02, 0.17, 0.31, 0.52, 0.68];

const NativeCallBackgroundView =
  Platform?.OS === 'android' && typeof requireNativeComponent === 'function'
    ? requireNativeComponent<{uri: string; playing: boolean; style?: object}>('RureaCallBackgroundView')
    : null;

type BridgeMessage = {viewTag?: number; seq?: number; data?: string};

type NativeCallLive2DProps = {
  callState: Live2DCallMode;
  backgroundMode: RureaSceneMode;
  paused: boolean;
  reducedMotion: boolean;
  interruptSeq: number;
  onBridgeMessage?: (event: {nativeEvent?: BridgeMessage}) => void;
  style?: object;
};

const NativeCallLive2DView =
  Platform?.OS === 'android' && typeof requireNativeComponent === 'function'
    ? requireNativeComponent<NativeCallLive2DProps>('RureaCallLive2DView')
    : null;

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

const Petal = memo(function Petal({index, width, height, tint}: {index: number; width: number; height: number; tint: string}) {
  const time = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const drift = Animated.loop(Animated.timing(time, {toValue: 1, duration: 9700 + index * 770,
      easing: Easing.linear, useNativeDriver: true, isInteraction: false}));
    drift.start(); return () => drift.stop();
  }, [time, index]);
  const phase = Animated.modulo(Animated.add(time, index * 0.213), 1);
  return <Animated.View style={[styles.petal, {left: width * petals[index], width: 5 + index % 3, opacity: 0.38 + index % 3 * 0.1,
    backgroundColor: tint,
    transform: [{translateY: phase.interpolate({inputRange: [0, 1], outputRange: [-12, height + 12]})},
      {translateX: phase.interpolate({inputRange: [0, 0.24, 0.55, 0.78, 1], outputRange: [0, 41, 12, 65, 50]})},
      {rotate: phase.interpolate({inputRange: [0, 1], outputRange: ['-38deg', '206deg']})}]}]} />;
});

export interface CallPortraitProps {
  width: number;
  height: number;
  animate: boolean;
  dark: boolean;
  energy: Animated.Value;
  brand: BrandId;
  background?: CallBackgroundSelection;
  backgroundPending?: boolean;
  callState?: CallState;
  live2dMode?: Live2DCallMode;
  paused?: boolean;
  reducedMotion?: boolean;
  interruptSeq?: number;
  audioLevelSource?: (listener: (level: number) => void) => () => void;
  onActiveSceneChange?: (scene: ResolvedRureaScene | null) => void;
  onWebGLReady?: (info: Live2DReadyEvent) => void;
  onWebGLError?: (err: Live2DErrorEvent) => void;
}

// This layer owns the portrait frames, Rurea offline WebGL2 2.5D portrait, and custom backgrounds.
export const CallPortrait = memo(function CallPortrait({
  width,
  height,
  animate,
  dark,
  energy,
  brand,
  background,
  backgroundPending,
  callState,
  live2dMode,
  paused,
  reducedMotion,
  interruptSeq = 0,
  audioLevelSource,
  onActiveSceneChange,
  onWebGLReady,
  onWebGLError,
}: CallPortraitProps) {
  const [loaded, setLoaded] = useState(false);
  const [glReady, setGlReady] = useState(false);
  const [glFailed, setGlFailed] = useState(false);
  const glReadyRef = useRef(false);
  const glFailedRef = useRef(false);
  const live2dRef = useRef<unknown>(null);
  const lastMessage = useRef<BridgeMessage>({});
  const lastAudioSentAtRef = useRef(0);

  const portraitBrand = background?.kind === 'builtin' ? background.brand : brand;
  const art = brandArt[portraitBrand];
  const customBackground = background?.kind === 'custom' ? {uri: background.uri} : null;
  const sceneMode = getRureaSceneMode(background);
  const liveRequested = !backgroundPending && shouldUseLive2DPortrait({
    platform: Platform?.OS,
    hasNativeView: !!NativeCallLive2DView,
    brand,
    background,
    failed: false,
  });
  const useLive2D = liveRequested && !glFailed;
  const effectivePaused = paused ?? !animate;
  const effectiveReduced = reducedMotion ?? !animate;
  const effectiveLive2DMode = live2dMode ?? mapVoiceCallStateToLive2D(callState ?? 'Idle');
  const fallbackActive = !(useLive2D && glReady);
  const fallbackAnimate = animate && fallbackActive;

  const hasBlink = !customBackground && art.hasBlink;
  const eyelidOpacity = useBlink(fallbackAnimate && loaded && hasBlink);
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    pulse.setValue(0);
    if (!fallbackAnimate) return;
    const cycle = Animated.loop(Animated.sequence([1, 0].map(toValue => Animated.timing(pulse,
      {toValue, duration: 2200, easing: Easing.inOut(Easing.sin), useNativeDriver: true, isInteraction: false}))));
    cycle.start(); return () => cycle.stop();
  }, [fallbackAnimate, pulse]);

  useEffect(() => {
    if (!liveRequested) {
      glFailedRef.current = false;
      setGlFailed(false);
      lastMessage.current = {};
      glReadyRef.current = false;
      setGlReady(false);
      onActiveSceneChange?.(null);
    }
  }, [liveRequested, onActiveSceneChange]);

  useEffect(() => {
    if (!useLive2D || glReady) return;
    const timer = setTimeout(() => {
      if (glReadyRef.current || glFailedRef.current) return;
      glReadyRef.current = false;
      glFailedRef.current = true;
      setGlReady(false);
      setGlFailed(true);
      onActiveSceneChange?.(null);
      onWebGLError?.({
        type: 'error',
        code: 'READY_TIMEOUT',
        message: 'WebGL2 portrait ready timeout',
        recoverable: false,
      });
    }, LIVE2D_READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [useLive2D, glReady, onActiveSceneChange, onWebGLError]);

  useEffect(() => {
    if (!useLive2D || !glReady || effectivePaused || !audioLevelSource) return;
    return audioLevelSource((level) => {
      const now = Date.now();
      if (now - lastAudioSentAtRef.current < LIVE2D_AUDIO_THROTTLE_MS) return;
      lastAudioSentAtRef.current = now;
      if (typeof findNodeHandle !== 'function' || typeof UIManager?.dispatchViewManagerCommand !== 'function') return;
      const handle = findNodeHandle(live2dRef.current as Parameters<typeof findNodeHandle>[0]);
      if (handle == null) return;
      const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
      UIManager.dispatchViewManagerCommand(handle, 'pushAudioLevel', [clamped]);
    });
  }, [useLive2D, glReady, effectivePaused, audioLevelSource]);

  const receive = useCallback(({viewTag, seq, data: raw}: BridgeMessage) => {
    if (!useLive2D || glFailedRef.current || typeof raw !== 'string') return;
    const nativeTag = typeof findNodeHandle === 'function'
      ? findNodeHandle(live2dRef.current as Parameters<typeof findNodeHandle>[0])
      : null;
    if (viewTag != null && nativeTag != null && viewTag !== nativeTag) return;
    const last = lastMessage.current;
    if (seq == null ? last.data === raw : seq <= (last.seq ?? 0)) return;
    const parsed = parseLive2DBridgeEvent(raw);
    if (!parsed) return;
    lastMessage.current = {seq, data: raw};
    if (parsed.type === 'ready') {
      if (glReadyRef.current) return;
      glReadyRef.current = true;
      setGlReady(true);
      onActiveSceneChange?.(parsed.activeBackground);
      onWebGLReady?.(parsed);
      return;
    }
    if (parsed.type === 'stateChanged') {
      if (glReadyRef.current) {
        onActiveSceneChange?.(parsed.activeBackground);
      }
      return;
    }
    if (parsed.type === 'error') {
      glReadyRef.current = false;
      setGlReady(false);
      onActiveSceneChange?.(null);
      if (!parsed.recoverable) {
        glFailedRef.current = true;
        setGlFailed(true);
      }
      onWebGLError?.(parsed);
    }
  }, [useLive2D, onActiveSceneChange, onWebGLReady, onWebGLError]);
  useLayoutEffect(() => {
    if (!useLive2D) return;
    const sub = DeviceEventEmitter.addListener('RureaCallLive2DEvent', receive);
    return () => sub.remove();
  }, [useLive2D, receive]);
  const scale = Math.max(width / 768, height / 1376);
  const frame = {width: 768 * scale, height: 1376 * scale};
  const left = (width - frame.width) / 2, top = (height - frame.height) / 2;
  // Rurea's moon sits behind the sword-wielding portrait; Hotaru's wallpaper already paints its own soft moon,
  // so the additive halo is only drawn for the brand whose frame needs it.
  const moon = 840 * scale;
  const petalTint = portraitBrand === 'hotaru' ? '#F7C9D8' : '#F4CDDA';
  return <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
    {customBackground ? (
      NativeCallBackgroundView ? (
        <NativeCallBackgroundView uri={customBackground.uri} playing={animate} style={StyleSheet.absoluteFill} />
      ) : (
        <Image accessible={false} source={customBackground} resizeMode="cover" fadeDuration={0} style={StyleSheet.absoluteFill} />
      )
    ) : (
      <Image accessible={false} source={art.callBackground} resizeMode="stretch" fadeDuration={0} style={[styles.absolute, frame, {left, top}]} />
    )}
    {hasBlink && fallbackActive ? <Animated.Image accessible={false} source={closedEye} resizeMode="stretch" fadeDuration={0} onLoad={() => setLoaded(true)}
      style={[styles.absolute, {left: left + 445 * scale, top: top + 434 * scale, width: 98 * scale, height: 67 * scale, opacity: eyelidOpacity}]} /> : null}
    {dark && fallbackActive && <View style={[StyleSheet.absoluteFill, {backgroundColor: portraitBrand === 'hotaru' ? 'rgba(38,20,34,0.58)' : 'rgba(32,21,49,0.56)'}]} />}
    {portraitBrand === 'rurea' && !customBackground && fallbackActive ? <Animated.Image source={require('./assets/call-moon.png')} style={[styles.absolute,
      {width: moon, height: moon, left: left + 377 * scale - moon / 2, top: top + 498 * scale - moon / 2,
        opacity: fallbackAnimate ? pulse.interpolate({inputRange: [0, 1], outputRange: [0.12, 0.29]}) : 0.17,
        transform: [{scale: fallbackAnimate ? Animated.add(1, Animated.add(Animated.multiply(pulse, 0.016), Animated.multiply(energy, 0.024))) : 1}] }]} /> : null}
    {!customBackground && fallbackAnimate && petals.map((_, index) => <Petal key={index} index={index} width={width} height={height} tint={petalTint} />)}
    {useLive2D && NativeCallLive2DView ? (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <NativeCallLive2DView
          ref={live2dRef as never}
          callState={effectiveLive2DMode}
          backgroundMode={sceneMode}
          paused={effectivePaused}
          reducedMotion={effectiveReduced}
          interruptSeq={interruptSeq}
          onBridgeMessage={({nativeEvent}) => nativeEvent && receive(nativeEvent)}
          style={StyleSheet.absoluteFill}
        />
      </View>
    ) : null}
  </View>;
});

const styles = StyleSheet.create({absolute: {position: 'absolute'},
  petal: {position: 'absolute', height: 10, borderTopLeftRadius: 7, borderBottomRightRadius: 7, borderTopRightRadius: 2}});
