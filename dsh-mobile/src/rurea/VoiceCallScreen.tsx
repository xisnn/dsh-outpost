import React, {memo, useEffect, useRef, useState} from 'react';
import {Animated, AppState, Easing, Image, Linking, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {MotionPressable as Pressable} from '../components/MotionPressable';
import {useDialog} from '../components/RureaDialog';
import {callActive, callLabels, callTime, type CallState} from '../core/voiceCall';
import {agentClient} from '../core/agent';
import {useTheme} from '../design/theme';
import {useMotionPreference} from '../design/motion';
import {useNav} from '../nav/NavHost';
import {useCall, callCommand, startCall} from './voiceCallStore';
import {CallPortrait} from './CallPortrait';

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
    <Pressable accessibilityRole="button" onPress={() => nav.push('VoiceCall')} style={[styles.banner, {backgroundColor: tv.colors.brandWash, marginTop: insets.top + 3}]}>
      <Text style={{color: tv.isDark ? tv.colors.brand : tv.colors.textSecondary}}>通话中 · {callTime(call.elapsed)} · 点击回到通话</Text>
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
  const {colors, isDark} = useTheme();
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
    const ramp = Animated.timing(energy, {toValue: call.level, duration: 140, useNativeDriver: true, isInteraction: false});
    ramp.start(); return () => ramp.stop();
  }, [energy, call.level, call.muted, animate]);
  const ink = isDark ? '#FFF5FF' : '#483B53';
  const violet = isDark ? '#E8D8F6' : '#67517E';
  const paper = isDark ? 'rgba(48,35,62,0.86)' : 'rgba(255,249,247,0.82)';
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
      <View style={[styles.circle, end && styles.endCircle, {backgroundColor: end ? '#D48C94' : selected ? colors.brand : paper,
        borderColor: 'rgba(255,255,255,0.78)'}]}>
        <Image accessible={false} source={icons[action]} style={{width: end ? 30 : 24, height: end ? 30 : 24, tintColor: color}} />
        {action === 'mute' && selected && <View style={[styles.slash, {backgroundColor: color}]} />}
      </View>
      <Text style={[styles.buttonLabel, {color: ink}]}>{title}</Text>
    </Pressable>;
  }
  const fog = isDark ? 'linear-gradient(to bottom, transparent, rgba(35,23,48,0.86))' : 'linear-gradient(to bottom, transparent, rgba(251,240,242,0.94))';
  return <View onLayout={({nativeEvent: {layout}}) => setSize(prev => prev.width === layout.width && prev.height === layout.height ? prev : {width: layout.width, height: layout.height})}
    style={[styles.page, {backgroundColor: colors.bg}]}>
    <CallPortrait {...size} dark={isDark} animate={animate} energy={energy} />
    <View style={[styles.header, {paddingTop: insets.top + 2}]}>
      <Pressable accessibilityRole="button" accessibilityLabel="收起通话" onPress={nav.pop} style={styles.topButton}>
        <View style={[styles.topDisc, {backgroundColor: paper}]}><View style={[styles.chevron, {borderColor: ink}]} /></View>
      </Pressable>
      <View style={styles.titleBlock}>
        <View style={styles.wordmark}><Text style={[styles.title, {color: ink}]}>Rurea</Text><Text accessible={false} style={[styles.star, {color: violet}]}>✧</Text></View>
        <Wave state={call.state} muted={call.muted} animate={animate} energy={energy} ink={violet} />
        <View style={styles.stateRow}><Text accessibilityLiveRegion="polite" style={[styles.state, {color: ink}]}>{label}</Text>
          <Text style={[styles.time, {color: ink}]}>{callTime(call.elapsed)}</Text></View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="更多通话选项" style={styles.topButton} onPress={() => dialog('通话字幕',
        [...call.captions, call.partial, call.status].filter(Boolean).join('\n\n') || '说话后，可以在这里回看本次通话的字幕。',
        [{text: '关闭', style: 'cancel'}, {text: '语音与音色', onPress: () => nav.push('SpeechSettings')}, {text: '回到聊天', onPress: nav.pop}])}>
        <View style={[styles.topDisc, styles.dots, {backgroundColor: paper}]}>{[0, 1, 2].map(i => <View key={i} style={[styles.dot, {backgroundColor: ink}]} />)}</View>
      </Pressable>
    </View>
    <Pressable accessibilityRole="button" accessible={call.state === 'Speaking' || call.state === 'Thinking'} accessibilityLabel="打断播报" disabled={call.state !== 'Speaking' && call.state !== 'Thinking'}
      onPress={() => void callCommand('interrupt')} feedback="none" style={styles.portraitTarget} />
    <View style={[styles.footer, {paddingBottom: Math.max(18, insets.bottom + 8), experimental_backgroundImage: fog}]} pointerEvents="box-none">
      {call.state === 'Error' ? <View style={[styles.caption, {backgroundColor: paper}]}>
        <Text style={{color: ink}}>{call.status}</Text>
        <View style={styles.recovery}>
          <Pressable accessibilityRole="button" onPress={() => call.status.includes('离线语音包') ? nav.push('SpeechSettings') : void Linking.openSettings()} style={styles.topButton}><Text style={{color: violet}}>{call.status.includes('离线语音包') ? '安装语音包' : '去设置'}</Text></Pressable>
          <Pressable accessibilityRole="button" onPress={() => void startCall()} style={styles.topButton}><Text style={{color: violet}}>就地重试</Text></Pressable>
        </View>
      </View> : (!!line || !!call.status) && <View style={[styles.caption, {backgroundColor: paper}]}>
        {!!line && <Text numberOfLines={3} ellipsizeMode="tail" style={[styles.subtitle, {color: ink}]}>{line}</Text>}
        {!!call.status && <Text style={{color: violet}}>{call.status}</Text>}
      </View>}
      <View style={styles.buttons}>{control('静音', 'mute', call.muted)}{control('挂断', 'end')}{control('扬声器', 'speaker', call.speaker)}</View>
    </View>
  </View>;
}
const styles = StyleSheet.create({
  page: {flex: 1, overflow: 'hidden'}, header: {flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 12},
  topButton: {minWidth: 48, minHeight: 48, alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6},
  topDisc: {width: 31, height: 31, borderRadius: 16, alignItems: 'center', justifyContent: 'center'},
  chevron: {width: 12, height: 12, borderRightWidth: 1.7, borderBottomWidth: 1.7, transform: [{rotate: '45deg'}]},
  titleBlock: {alignItems: 'center', flexShrink: 1, paddingTop: 9}, wordmark: {alignItems: 'center', justifyContent: 'center'},
  title: {fontSize: 42, fontFamily: 'serif', fontStyle: 'italic', includeFontPadding: false}, star: {position: 'absolute', right: -19, top: 0, fontSize: 21},
  dots: {flexDirection: 'row', gap: 3}, dot: {width: 3.5, height: 3.5, borderRadius: 2}, wave: {width: 92, height: 23, overflow: 'hidden', justifyContent: 'center'},
  stateRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, flexWrap: 'wrap'}, state: {fontSize: 14, fontWeight: '500'}, time: {fontSize: 14, fontVariant: ['tabular-nums']},
  portraitTarget: {flex: 1}, footer: {paddingTop: 20, paddingHorizontal: 18, alignItems: 'center'}, buttons: {width: '100%', maxWidth: 360, flexDirection: 'row', alignItems: 'flex-end'},
  control: {flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 7}, circle: {width: 56, height: 56, borderRadius: 28, borderWidth: 1, alignItems: 'center', justifyContent: 'center'},
  endCircle: {width: 64, height: 64, borderRadius: 32}, slash: {position: 'absolute', width: 27, height: 2, transform: [{rotate: '45deg'}]},
  buttonLabel: {fontSize: 14, fontWeight: '500'}, caption: {maxWidth: 440, width: '100%', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 16, marginBottom: 14},
  subtitle: {fontSize: 15, lineHeight: 22}, recovery: {flexDirection: 'row', justifyContent: 'space-around'},
  banner: {alignSelf: 'center', borderRadius: 24, minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, marginVertical: 3},
});
