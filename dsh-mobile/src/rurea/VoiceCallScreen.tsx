import React, {memo, useEffect, useRef, useState} from 'react';
import {Animated, AppState, Easing, Image, Linking, PanResponder, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {MotionPressable as Pressable} from '../components/MotionPressable';
import {useDialog} from '../components/RureaDialog';
import {isVoiceCallPullGesture, shouldCollapseVoiceCall, voiceCallPullTransform} from '../core/gesturePhysics';
import {callActive, callLabels, callTime, type CallState} from '../core/voiceCall';
import {agentClient} from '../core/agent';
import {haptic} from '../design/haptics';
import {useTheme} from '../design/theme';
import {continuity, MOTION, useMotionPreference} from '../design/motion';
import {useNav} from '../nav/NavHost';
import {useCall, callCommand, observeCallLevel, startCall} from './voiceCallStore';
import {CallPortrait} from './CallPortrait';
import {useBrandIdentity, useDisplayName} from '../core/useBrand';

export function CallBanner() {
  const nav = useNav();
  const call = useCall();
  const tv = useTheme();
  const insets = useSafeAreaInsets();
  const previous = useRef(call.state);
  useEffect(() => { void callCommand('read'); }, []);
  useEffect(() => {
    if (call.state === 'Ended' && callActive(previous.current)) {
      nav.popToRoot();
      if (call.sessionId) void agentClient.sessions().then(sessions => {
        if (sessions.activeSessionId !== call.sessionId) return agentClient.switchSession(call.sessionId);
      }).catch(() => {});
    }
    previous.current = call.state;
  }, [call.state, call.sessionId, nav.popToRoot]);
  if (!callActive(call.state) || nav.stack.at(-1)?.name === 'VoiceCall') return null;
  return <View style={{backgroundColor: tv.colors.bg}}>
    <Pressable accessibilityRole="button" accessibilityLabel="回到语音通话" feedback="button" onPress={() => nav.push('VoiceCall')} style={[styles.banner, {borderColor: tv.colors.accentDim, backgroundColor: tv.colors.brandWash, marginTop: insets.top + 3}]}>
      <Text style={{color: tv.isDark ? tv.colors.brand : tv.colors.textSecondary, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums']}}>●  通话中 · {callTime(call.elapsed)} · 点击回到通话  ›</Text>
    </Pressable>
  </View>;
}

const icons = {mute: require('./assets/call-mic.png'), end: require('./assets/call-hangup.png'), speaker: require('./assets/call-speaker.png')};
const Wave = memo(function Wave({state, muted, animate, energy, ink}: {
  state: CallState; muted: boolean; animate: boolean; energy: Animated.Value; ink: string;
}) {
  const phase = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    phase.setValue(0);
    if (!animate || muted) return;
    const sweep = Animated.loop(Animated.timing(phase, {toValue: 1, duration: state === 'Speaking' ? 1250 : state === 'Thinking' ? 2200 : 3400,
      easing: Easing.linear, useNativeDriver: true, isInteraction: false}));
    sweep.start(); return () => sweep.stop();
  }, [animate, muted, state, phase]);
  // A repeated strip draws all 23 columns in one pass. The measured level sets their amplitude.
  const scaleY = muted || !callActive(state) ? 0.1 : animate ? Animated.add(state === 'Speaking' ? 0.62 : 0.32, Animated.multiply(energy, 0.62)) : 0.49;
  return <View style={styles.wave} importantForAccessibility="no-hide-descendants"><Animated.Image accessible={false} fadeDuration={0}
    source={require('./assets/call-wave.png')} resizeMode="stretch" style={{width: 184, height: 22, tintColor: ink, transform: [
      {translateX: animate && !muted ? phase.interpolate({inputRange: [0, 1], outputRange: [0, -92]}) : 0}, {scaleY}]}} /></View>;
});

export function VoiceCallScreen({focused}: {focused: boolean}) {
  const call = useCall();
  const nav = useNav();
  const dialog = useDialog();
  const {colors, isDark, brand} = useTheme();
  const identity = useBrandIdentity();
  const displayName = useDisplayName();
  const reduced = useMotionPreference();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [size, setSize] = useState({width: window.width, height: window.height});
  const [windowFocused, setWindowFocused] = useState(true);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => setForeground(state === 'active'));
    const blur = AppState.addEventListener('blur', () => setWindowFocused(false));
    const focus = AppState.addEventListener('focus', () => setWindowFocused(true));
    return () => { sub.remove(); blur.remove(); focus.remove(); };
  }, []);
  const active = callActive(call.state);
  const animate = !reduced && active && foreground && focused && windowFocused;
  const energy = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!animate || call.muted) { energy.setValue(0); return; }
    const stop = observeCallLevel(call.id, level => Animated.timing(energy, {
      toValue: level, duration: 80, useNativeDriver: true, isInteraction: false,
    }).start());
    return () => { stop(); energy.stopAnimation(); };
  }, [energy, call.id, call.muted, animate]);

  // 立绘区 1:1 向下轻拉微缩并收起回顶部通话横条（严格区分单点打断与顶/底按钮点击）
  const pullY = useRef(new Animated.Value(0)).current;
  const pullScale = useRef(new Animated.Value(1)).current;
  const pullOpacity = useRef(new Animated.Value(1)).current;
  const pullStateRef = useRef({
    topGuard: insets.top + 68,
    bottomGuard: Math.max(200, size.height - 176),
    height: size.height,
    reduced,
    pop: nav.pop,
    dragging: false,
    lastDy: 0,
    running: null as Animated.CompositeAnimation | null,
  });
  pullStateRef.current.topGuard = insets.top + 68;
  pullStateRef.current.bottomGuard = Math.max(200, size.height - 176);
  pullStateRef.current.height = size.height;
  pullStateRef.current.reduced = reduced;
  pullStateRef.current.pop = nav.pop;

  useEffect(() => () => { pullStateRef.current.running?.stop(); }, []);

  const pullPanRef = useRef<ReturnType<typeof PanResponder.create> | null>(null);
  if (!pullPanRef.current && PanResponder?.create) {
    const resetPull = (immediate = false) => {
      pullStateRef.current.running?.stop();
      if (immediate || pullStateRef.current.reduced || typeof Animated.spring !== 'function') {
        pullY.setValue(0);
        pullScale.setValue(1);
        pullOpacity.setValue(1);
        return;
      }
      const anim = Animated.parallel([
        Animated.spring(pullY, {toValue: 0, stiffness: 360, damping: 32, mass: 0.85, overshootClamping: true, useNativeDriver: true}),
        Animated.spring(pullScale, {toValue: 1, stiffness: 360, damping: 32, mass: 0.85, overshootClamping: true, useNativeDriver: true}),
        Animated.timing(pullOpacity, {toValue: 1, duration: 150, easing: continuity, useNativeDriver: true}),
      ]);
      pullStateRef.current.running = anim;
      anim.start();
    };
    pullPanRef.current = PanResponder.create({
      onStartShouldSetPanResponder: (evt) => {
        const y = evt.nativeEvent.pageY;
        return y >= pullStateRef.current.topGuard && y <= pullStateRef.current.bottomGuard;
      },
      onStartShouldSetPanResponderCapture: () => false,
      onMoveShouldSetPanResponderCapture: (evt, g) => {
        const startY = evt.nativeEvent.pageY - g.dy;
        return isVoiceCallPullGesture(startY, g.dx, g.dy, pullStateRef.current.topGuard, pullStateRef.current.bottomGuard);
      },
      onMoveShouldSetPanResponder: (evt, g) => {
        const startY = evt.nativeEvent.pageY - g.dy;
        return isVoiceCallPullGesture(startY, g.dx, g.dy, pullStateRef.current.topGuard, pullStateRef.current.bottomGuard);
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        pullStateRef.current.running?.stop();
        pullStateRef.current.dragging = true;
        pullStateRef.current.lastDy = 0;
      },
      onPanResponderMove: (_evt, g) => {
        if (!pullStateRef.current.dragging) return;
        pullStateRef.current.lastDy = g.dy;
        const t = voiceCallPullTransform(g.dy, pullStateRef.current.height);
        if (!pullStateRef.current.reduced) {
          pullY.setValue(t.translateY);
          pullScale.setValue(t.scale);
        }
        pullOpacity.setValue(t.opacity);
      },
      onPanResponderRelease: (_evt, g) => {
        if (!pullStateRef.current.dragging) return;
        pullStateRef.current.dragging = false;
        if (Math.abs(pullStateRef.current.lastDy) < 1) {
          resetPull(true);
          return;
        }
        if (shouldCollapseVoiceCall(pullStateRef.current.lastDy, g.vy, pullStateRef.current.height)) {
          haptic('tick');
          if (pullStateRef.current.reduced || typeof Animated.timing !== 'function') {
            resetPull(true);
            pullStateRef.current.pop?.();
            return;
          }
          const anim = Animated.parallel([
            Animated.timing(pullY, {toValue: Math.min(220, pullStateRef.current.height * 0.28), duration: MOTION.exit, easing: continuity, useNativeDriver: true}),
            Animated.timing(pullScale, {toValue: 0.88, duration: MOTION.exit, easing: continuity, useNativeDriver: true}),
            Animated.timing(pullOpacity, {toValue: 0, duration: MOTION.exit, easing: continuity, useNativeDriver: true}),
          ]);
          pullStateRef.current.running = anim;
          anim.start(({finished}) => {
            if (finished) {
              pullStateRef.current.pop?.();
              resetPull(true);
            }
          });
          return;
        }
        resetPull(false);
      },
      onPanResponderTerminate: () => {
        if (!pullStateRef.current.dragging) return;
        pullStateRef.current.dragging = false;
        resetPull(false);
      },
    });
  }

  const hotaru = brand === 'hotaru';
  // Ink, accent ink and glass plate are brand-tuned so the caption, labels and dock
  // keep >=4.5:1 over each wallpaper's own light/dark treatment.
  const ink = isDark ? (hotaru ? '#FFF2F7' : '#FFF5FF') : (hotaru ? '#4A2B3B' : '#43354F');
  const violet = isDark ? (hotaru ? '#F7C9D8' : '#E8D8F6') : (hotaru ? '#8A3F63' : '#5F4975');
  const paper = isDark ? (hotaru ? 'rgba(42,24,36,0.88)' : 'rgba(35,27,48,0.88)') : (hotaru ? 'rgba(255,248,250,0.88)' : 'rgba(255,250,248,0.86)');
  const paperBorder = isDark ? (hotaru ? 'rgba(247,201,216,0.24)' : 'rgba(232,216,246,0.22)') : (hotaru ? 'rgba(160,84,120,0.20)' : 'rgba(110,91,146,0.18)');
  const line = call.partial || call.spokenLine || (call.state === 'Thinking' ? call.captions.at(-1) : '');
  const label = call.muted && call.state === 'Listening' ? '已静音' : callLabels[call.state];
  function control(title: string, action: keyof typeof icons, selected = false) {
    const end = action === 'end';
    const color = end ? '#FFFFFF' : selected ? colors.onBrand : violet;
    return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{selected: end ? undefined : selected, disabled: !active && !end}}
      disabled={!active && !end} feedback="button" style={styles.control} onPress={() => {
        if (end && (!active || !call.id)) { void callCommand('end'); nav.popToRoot(); }
        else void callCommand(action);
      }}>
      <View style={[styles.circle, end && styles.endCircle, {backgroundColor: end ? (hotaru ? '#C25A7C' : '#C96F7C') : selected ? colors.brand : paper,
        borderColor: end ? 'rgba(255,255,255,0.45)' : selected ? colors.brand : paperBorder}]}>
        <Image accessible={false} source={icons[action]} style={{width: end ? 30 : 24, height: end ? 30 : 24, tintColor: color}} />
        {action === 'mute' && selected && <View style={[styles.slash, {backgroundColor: color}]} />}
      </View>
      <Text style={[styles.buttonLabel, {color: ink}]}>{title}</Text>
    </Pressable>;
  }
  const fog = isDark ? (hotaru ? 'linear-gradient(to bottom, transparent, rgba(26,14,24,0.93))' : 'linear-gradient(to bottom, transparent, rgba(22,16,32,0.92))')
    : (hotaru ? 'linear-gradient(to bottom, transparent, rgba(253,244,246,0.97))' : 'linear-gradient(to bottom, transparent, rgba(250,243,242,0.96))');
  const maybeAnimatedView = Animated.View as typeof Animated.View | undefined;
  const AnimatedView = maybeAnimatedView ?? View;
  const pullMotionStyle = maybeAnimatedView
    ? {
        opacity: pullOpacity,
        transform: reduced ? [] : [{translateY: pullY}, {scale: pullScale}],
      }
    : undefined;
  return <AnimatedView
    {...(pullPanRef.current ? pullPanRef.current.panHandlers : undefined)}
    onLayout={({nativeEvent: {layout}}) => setSize(prev => prev.width === layout.width && prev.height === layout.height ? prev : {width: layout.width, height: layout.height})}
    style={[styles.page, {backgroundColor: colors.bg}, pullMotionStyle]}>
    <CallPortrait {...size} dark={isDark} animate={animate} energy={energy} brand={identity.brand} />
    <View style={[styles.header, {paddingTop: insets.top + 4}]}>
      <Pressable accessibilityRole="button" accessibilityLabel="更多通话选项" feedback="icon" style={styles.topButton} onPress={() => dialog('通话字幕',
        [...call.captions.map(entry => entry.replace(/^Rurea · /, () => displayName + ' · ')), call.partial, call.status]
          .filter(Boolean).join('\n\n') || '说话后，可以在这里回看本次通话的字幕。',
        [{text: '关闭', style: 'cancel'}, {text: '语音与通话', onPress: () => nav.push('SpeechSettings')}, {text: '回到聊天', onPress: nav.pop}])}>
        <View style={[styles.topDisc, styles.dots, {backgroundColor: paper, borderColor: paperBorder}]}>{[0, 1, 2].map(i => <View key={i} style={[styles.dot, {backgroundColor: ink}]} />)}</View>
      </Pressable>
      <View style={styles.titleBlock}>
        <View style={styles.wordmark}><Text style={[styles.title, {color: ink}]} numberOfLines={1}>{displayName}</Text><Text accessible={false} style={[styles.star, {color: violet}]}>✧</Text></View>
        <Wave state={call.state} muted={call.muted} animate={animate} energy={energy} ink={violet} />
        <View style={styles.stateRow}><Text accessibilityLiveRegion="polite" style={[styles.state, {color: ink}]}>{label}</Text>
          <Text style={[styles.time, {color: ink}]}>{callTime(call.elapsed)}</Text></View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="收起通话" feedback="icon" onPress={nav.pop} style={styles.topButton}>
        <View style={[styles.topDisc, {backgroundColor: paper, borderColor: paperBorder}]}><View style={[styles.chevron, {borderColor: ink}]} /></View>
      </Pressable>
    </View>
    <Pressable accessibilityRole="button" accessible={call.state === 'Speaking' || call.state === 'Thinking'} accessibilityLabel="打断播报" disabled={call.state !== 'Speaking' && call.state !== 'Thinking'}
      onPress={() => void callCommand('interrupt')} feedback="none" style={styles.portraitTarget} />
    <View style={[styles.footer, {paddingBottom: Math.max(20, insets.bottom + 10), experimental_backgroundImage: fog}]} pointerEvents="box-none">
      {call.state === 'Error' ? <View style={[styles.caption, {backgroundColor: paper, borderColor: paperBorder}]}>
        <Text style={[styles.subtitle, {color: ink}]}>{call.status}</Text>
        <View style={styles.recovery}>
          <Pressable accessibilityRole="button" feedback="button" onPress={() => call.status.includes('离线语音包') ? nav.push('SpeechSettings') : void Linking.openSettings()} style={[styles.recoveryBtn, {backgroundColor: colors.brandWash}]}>
            <Text style={{color: violet, fontWeight: '600', fontSize: 13}}>{call.status.includes('离线语音包') ? '安装语音包' : '去设置'}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" feedback="button" onPress={() => void startCall()} style={[styles.recoveryBtn, {backgroundColor: colors.brand}]}>
            <Text style={{color: colors.onBrand, fontWeight: '600', fontSize: 13}}>就地重试</Text>
          </Pressable>
        </View>
      </View> : (!!line || !!call.status) && <View style={[styles.caption, {backgroundColor: paper, borderColor: paperBorder}]}>
        {!!call.status && <View style={[styles.statusPill, {backgroundColor: colors.brandWash}]}>
          <Text style={[styles.statusPillText, {color: violet}]}>{call.status}</Text>
        </View>}
        {!!line && <Text numberOfLines={3} ellipsizeMode="tail" style={[styles.subtitle, {color: ink}]}>{line}</Text>}
        {call.status?.includes('离线语音包') && call.state === 'Listening' && <Pressable accessibilityRole="button" feedback="button"
          onPress={() => nav.push('SpeechSettings')} style={styles.packLink}><Text style={{color: violet}}>安装离线语音包  ›</Text></Pressable>}
      </View>}
      <View style={styles.buttons}>{control('静音', 'mute', call.muted)}{control('挂断', 'end')}{control('扬声器', 'speaker', call.speaker)}</View>
    </View>
  </AnimatedView>;
}
const styles = StyleSheet.create({
  page: {flex: 1, overflow: 'hidden'}, header: {flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 12},
  topButton: {minWidth: 48, minHeight: 48, alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6},
  topDisc: {width: 34, height: 34, borderRadius: 17, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center'},
  chevron: {width: 11, height: 11, borderRightWidth: 1.8, borderBottomWidth: 1.8, transform: [{rotate: '45deg'}], marginTop: -3},
  titleBlock: {alignItems: 'center', flexShrink: 1, paddingTop: 9}, wordmark: {alignItems: 'center', justifyContent: 'center'},
  title: {fontSize: 42, fontFamily: 'serif', fontStyle: 'italic', includeFontPadding: false}, star: {position: 'absolute', right: -19, top: 0, fontSize: 21},
  dots: {flexDirection: 'row', gap: 3}, dot: {width: 3.5, height: 3.5, borderRadius: 2}, wave: {width: 92, height: 23, overflow: 'hidden', justifyContent: 'center'},
  stateRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, flexWrap: 'wrap'}, state: {fontSize: 14, fontWeight: '600'}, time: {fontSize: 14, fontVariant: ['tabular-nums']},
  portraitTarget: {flex: 1}, footer: {paddingTop: 24, paddingHorizontal: 18, alignItems: 'center'}, buttons: {width: '100%', maxWidth: 360, flexDirection: 'row', alignItems: 'flex-end'},
  control: {flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 8}, circle: {width: 58, height: 58, borderRadius: 29, borderWidth: 1, alignItems: 'center', justifyContent: 'center'},
  endCircle: {width: 66, height: 66, borderRadius: 33}, slash: {position: 'absolute', width: 27, height: 2, transform: [{rotate: '45deg'}]},
  buttonLabel: {fontSize: 13.5, fontWeight: '600'},
  caption: {maxWidth: 440, width: '100%', paddingHorizontal: 16, paddingVertical: 12, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, marginBottom: 16, gap: 6},
  statusPill: {alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999},
  statusPillText: {fontSize: 12, fontWeight: '600'},
  subtitle: {fontSize: 15, lineHeight: 23},
  recovery: {flexDirection: 'row', gap: 10, marginTop: 6},
  packLink: {minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center'},
  recoveryBtn: {flex: 1, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12},
  banner: {alignSelf: 'center', borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, marginVertical: 4},
});
