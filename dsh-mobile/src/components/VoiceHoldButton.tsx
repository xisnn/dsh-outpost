import React, { useEffect, useRef, useState } from 'react';
import { Animated, AppState, DeviceEventEmitter, NativeModules, PermissionsAndroid, Platform, StyleSheet, Text, View } from 'react-native';
import { voiceHoldDragOffset } from '../core/gesturePhysics';
import { haptic } from '../design/haptics';
import { MOTION, useMotionPreference } from '../design/motion';
import { useTheme } from '../design/theme';
import { releaseVoiceHold, voiceHoldZone, type VoiceHoldZone } from '../core/voiceHold';

const voice = NativeModules.RureaVoiceInput as {
  start(id: string): void;
  stop(id: string): Promise<string>;
  cancel(id: string): void;
} | undefined;
let nextId = 0;
const prompts = { idle: '', listening: '正在聆听 · 上滑发送', release_to_send: '松开 发送', release_to_cancel: '松开 取消' };

export function VoiceHoldButton({ enabled, onResult, onInstallPack }: {
  enabled: boolean; onInstallPack?: () => void;
  onResult: (text: string, send: boolean) => void;
}) {
  const tv = useTheme();
  const installPack = useRef(onInstallPack); installPack.current = onInstallPack;
  const reduceMotion = useMotionPreference();
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  const alpha = useRef(new Animated.Value(1)).current;
  const holdScale = useRef(new Animated.Value(1)).current;
  const buttonTranslateY = useRef(new Animated.Value(0)).current;
  const feedbackTranslateY = useRef(new Animated.Value(0)).current;
  const feedbackScale = useRef(new Animated.Value(1)).current;
  const dragProgress = useRef(new Animated.Value(0)).current;
  const [zone, setZone] = useState<VoiceHoldZone>('idle');
  const [transcript, setTranscript] = useState('');
  const [notice, setNotice] = useState('');
  const [finishing, setFinishing] = useState(false);
  const gesture = useRef<{ id: string; y: number; zone: VoiceHoldZone; started: boolean } | undefined>(undefined);
  const result = useRef(onResult);
  result.current = onResult;

  const resetDragPosition = (immediate = false) => {
    if (immediate || reduceRef.current) {
      buttonTranslateY.setValue(0);
      feedbackTranslateY.setValue(0);
      feedbackScale.setValue(1);
      dragProgress.setValue(0);
      return;
    }
    Animated.parallel([
      Animated.spring(buttonTranslateY, { toValue: 0, stiffness: 420, damping: 30, mass: 0.75, overshootClamping: true, useNativeDriver: true }),
      Animated.spring(feedbackTranslateY, { toValue: 0, stiffness: 420, damping: 30, mass: 0.75, overshootClamping: true, useNativeDriver: true }),
      Animated.spring(feedbackScale, { toValue: 1, stiffness: 420, damping: 28, mass: 0.7, useNativeDriver: true }),
      Animated.timing(dragProgress, { toValue: 0, duration: 150, useNativeDriver: true }),
    ]).start();
  };

  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener('rureaVoiceInput', (event: { id: string; type: string; value: string }) => {
      const active = gesture.current;
      if (!active || active.id !== event.id) return;
      if (event.type === 'partial') {
        setTranscript(event.value);
      } else if (event.type === 'notice') {
        setNotice(event.value);
      } else {
        active.started = false;
        setNotice(event.value);
        if (event.value.includes('安装离线语音包')) installPack.current?.();
      }
    });
    return () => {
      subscription.remove();
      if (gesture.current) voice?.cancel(gesture.current.id);
      gesture.current = undefined;
    };
  }, []);

  const feedbackVisible = zone !== 'idle' || !!notice;
  useEffect(() => {
    if (!feedbackVisible || reduceMotion) { alpha.setValue(1); return; }
    alpha.setValue(0.55);
    const animation = Animated.timing(alpha, { toValue: 1, duration: MOTION.toggle, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [alpha, feedbackVisible, reduceMotion]);

  useEffect(() => {
    const target = zone === 'idle' ? 1 : zone === 'release_to_cancel' ? 0.94 : zone === 'release_to_send' ? 1.12 : 1.07;
    if (reduceMotion) { holdScale.setValue(1); feedbackScale.setValue(1); return; }
    const animation = Animated.spring(holdScale, { toValue: target, stiffness: 460, damping: 26, mass: 0.65, useNativeDriver: true });
    animation.start();
    if (zone === 'release_to_send' || zone === 'release_to_cancel') {
      const pulseTarget = zone === 'release_to_send' ? 1.04 : 0.96;
      Animated.sequence([
        Animated.spring(feedbackScale, { toValue: pulseTarget, stiffness: 520, damping: 22, mass: 0.55, useNativeDriver: true }),
        Animated.spring(feedbackScale, { toValue: 1, stiffness: 420, damping: 28, mass: 0.65, useNativeDriver: true }),
      ]).start();
    }
    return () => animation.stop();
  }, [holdScale, feedbackScale, zone, reduceMotion]);

  if (Platform.OS !== 'android' || !voice) return null;

  const begin = async (y: number) => {
    if (!enabled || finishing || gesture.current) return;
    const current = { id: String(++nextId), y, zone: 'listening' as VoiceHoldZone, started: false };
    gesture.current = current;
    resetDragPosition(true);
    setZone('listening');
    setNotice('');
    setTranscript('');
    haptic('longPress');
    try {
      const permission = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
      if (!(await PermissionsAndroid.check(permission))) {
        const granted = await PermissionsAndroid.request(permission, {
          title: '按住说话需要麦克风', message: '语音将由你选择的识别服务转写。', buttonPositive: '继续', buttonNegative: '取消',
        });
        if (gesture.current === current || !gesture.current) {
          setNotice(granted === PermissionsAndroid.RESULTS.GRANTED
            ? '麦克风已授权，请再次按住说话。' : '未获麦克风权限，可以继续键入消息。');
        }
        return;
      }
      if (gesture.current !== current) return;
      current.started = true;
      voice.start(current.id);
    } catch {
      setNotice('麦克风暂不可用，可以继续键入消息。');
    }
  };

  const move = (y: number) => {
    const current = gesture.current;
    if (!current) return;
    const rise = current.y - y;
    const drag = voiceHoldDragOffset(rise);
    if (!reduceRef.current) {
      buttonTranslateY.setValue(drag.buttonY);
      feedbackTranslateY.setValue(drag.feedbackY);
      dragProgress.setValue(drag.progress);
    }
    const next = voiceHoldZone(current.y, y);
    if (next === current.zone) return;
    current.zone = next;
    setZone(next);
    haptic(next === 'release_to_cancel' ? 'reject' : next === 'release_to_send' ? 'confirm' : 'tick');
  };

  const end = async (cancelled: boolean) => {
    const current = gesture.current;
    if (!current) return;
    resetDragPosition(false);
    const action = cancelled ? 'cancel' : releaseVoiceHold(current.zone);
    if (action === 'cancel' || !current.started) {
      gesture.current = undefined;
      voice.cancel(current.id);
      setZone('idle');
      setTranscript('');
      if (action === 'cancel') haptic('reject');
      return;
    }
    setFinishing(true);
    try {
      const text = (await voice.stop(current.id)).trim();
      if (gesture.current !== current || AppState.currentState !== 'active') return;
      if (text) {
        haptic(action === 'send' ? 'confirm' : 'tick');
        result.current(text, action === 'send');
        setNotice('');
      } else {
        setNotice(previous => previous || '没有听清，请再按住说一次。');
      }
    } catch {
      setNotice('语音识别暂不可用，可以继续键入消息。');
    } finally {
      if (gesture.current === current) gesture.current = undefined;
      setFinishing(false);
      setZone('idle');
      setTranscript('');
    }
  };

  const tint = zone === 'release_to_send' ? tv.colors.success : zone === 'release_to_cancel' ? tv.colors.danger : tv.colors.brand;
  const wash = zone === 'release_to_send' ? tv.colors.successWash : zone === 'release_to_cancel' ? tv.colors.dangerWash : tv.colors.brandWash;
  const ink = zone === 'idle' ? tv.colors.brand : tv.colors.onBrand;
  return <View style={styles.anchor}>
    {feedbackVisible ? (
      <Animated.View
        pointerEvents="none"
        style={[
          styles.feedback,
          {
            opacity: alpha,
            backgroundColor: tv.colors.surfaceElevated,
            borderColor: tint,
            transform: reduceMotion ? [] : [{ translateY: feedbackTranslateY }, { scale: feedbackScale }],
          },
        ]}
      >
        <View style={[styles.feedbackPill, { backgroundColor: wash }]}>
          <View style={[styles.feedbackDot, { backgroundColor: tint }]} />
          <Text accessibilityLiveRegion="polite" style={{ color: tint, fontWeight: '600', fontSize: 13 }}>
            {finishing ? '正在转写…' : zone === 'listening' && notice ? notice : prompts[zone] || notice}
          </Text>
        </View>
        {zone !== 'idle' && !finishing && !reduceMotion ? (
          <View style={[styles.progressTrack, { backgroundColor: tv.colors.fillControl }]}>
            <Animated.View
              style={[
                styles.progressFill,
                {
                  backgroundColor: tint,
                  transform: [{ scaleX: dragProgress }],
                },
              ]}
            />
          </View>
        ) : null}
        {zone !== 'idle' && !finishing && <Text style={{ color: tv.colors.textTertiary, fontSize: 11, marginTop: 6 }}>松手写入草稿 · 上滑直发 · 继续上滑取消</Text>}
        {!!transcript && <Text numberOfLines={3} style={{ color: tv.colors.text, fontSize: 14, lineHeight: 20, marginTop: 6 }}>{transcript}</Text>}
      </Animated.View>
    ) : null}
    <Animated.View accessible accessibilityRole="button" accessibilityLabel="按住说话" accessibilityHint="上滑发送，继续上滑取消"
      accessibilityState={{ disabled: !enabled, busy: finishing }}
      onStartShouldSetResponder={() => enabled && !finishing}
      onResponderGrant={event => { void begin(event.nativeEvent.pageY); }}
      onResponderMove={event => { if (!finishing) move(event.nativeEvent.pageY); }}
      onResponderRelease={event => { move(event.nativeEvent.pageY); void end(false); }}
      onResponderTerminationRequest={() => false}
      onResponderTerminate={() => { void end(true); }}
      style={[
        styles.control,
        {
          backgroundColor: zone === 'idle' ? tv.colors.brandWash : tint,
          opacity: enabled ? 1 : 0.5,
          transform: reduceMotion ? [] : [{ translateY: buttonTranslateY }, { scale: holdScale }],
        },
      ]}>
      <View pointerEvents="none" style={styles.mic}>
        <View style={[styles.capsule, { backgroundColor: ink }]} />
        <View style={[styles.arc, { borderColor: ink }]} />
        <View style={[styles.stem, { backgroundColor: ink }]} />
        <View style={[styles.foot, { backgroundColor: ink }]} />
      </View>
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  anchor: { zIndex: 10 },
  control: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  mic: { width: 20, height: 22, alignItems: 'center' },
  capsule: { width: 8, height: 13, borderRadius: 4 },
  arc: { position: 'absolute', top: 8, width: 16, height: 10, borderWidth: 2, borderTopWidth: 0, borderBottomLeftRadius: 8, borderBottomRightRadius: 8 },
  stem: { position: 'absolute', top: 17, width: 2, height: 4 },
  foot: { position: 'absolute', bottom: 0, width: 10, height: 2, borderRadius: 1 },
  feedback: { position: 'absolute', bottom: 54, right: 0, width: 236, padding: 12, borderRadius: 16, borderWidth: 1, elevation: 8 },
  feedbackPill: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  feedbackDot: { width: 6, height: 6, borderRadius: 3 },
  progressTrack: { height: 3, borderRadius: 1.5, marginTop: 8, overflow: 'hidden' },
  progressFill: { width: '100%', height: '100%', borderRadius: 1.5 },
});
