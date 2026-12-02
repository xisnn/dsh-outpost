import React, {useEffect, useRef} from 'react';
import {Animated, Easing, Image, Linking, ScrollView, StyleSheet, Text, View} from 'react-native';
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';
import {MotionPressable as Pressable} from '../components/MotionPressable';
import {callActive, callLabels, callTime} from '../core/voiceCall';
import {agentClient} from '../core/agent';
import {useTheme} from '../design/theme';
import {useMotionPreference} from '../design/motion';
import {useNav} from '../nav/NavHost';
import {useCall, callCommand, startCall} from './voiceCallStore';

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
  return <Pressable accessibilityRole="button" onPress={() => nav.push('VoiceCall')} style={[styles.banner, {backgroundColor: tv.colors.brandWash, marginTop: insets.top + 3}]}>
    <Text style={{color: tv.colors.brand}}>通话中 · {callTime(call.elapsed)} · 点击回到通话</Text>
  </Pressable>;
}

export function VoiceCallScreen() {
  const call = useCall();
  const nav = useNav();
  const {colors} = useTheme();
  const reduced = useMotionPreference();
  const breath = useRef(new Animated.Value(0)).current;
  const volume = useRef(new Animated.Value(0)).current;
  const scroll = useRef<ScrollView>(null);
  const active = callActive(call.state);
  useEffect(() => {
    breath.setValue(0);
    if (reduced || !active || call.muted) return;
    const duration = call.state === 'Speaking' ? 540 : call.state === 'Thinking' ? 900 : 1350;
    const cycle = Animated.loop(Animated.sequence([1, 0].map(toValue => Animated.timing(breath,
      {toValue, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: true, isInteraction: false}))));
    cycle.start(); return () => cycle.stop();
  }, [active, reduced, call.muted, call.state, breath]);
  useEffect(() => {
    if (reduced) { volume.setValue(0); return; }
    const change = Animated.timing(volume, {toValue: call.level * 0.12, duration: 130, useNativeDriver: true});
    change.start(); return () => change.stop();
  }, [call.level, volume, reduced]);
  const label = call.muted && call.state === 'Listening' ? '麦克风已静音' : callLabels[call.state];
  const control = (title: string, action: string, selected: boolean, danger = false) => <Pressable accessibilityRole="button" accessibilityLabel={title}
    accessibilityState={{selected, disabled: !active && !danger}} disabled={!active && !danger} style={styles.control} onPress={() => {
      if (danger && (!active || !call.id)) { void callCommand('end'); nav.popToRoot(); }
      else void callCommand(action);
    }}>
    <View style={[styles.circle, {backgroundColor: danger ? colors.danger : selected ? colors.brand : colors.fillControl}]}>
      <Text style={{fontWeight: '600', color: danger || selected ? colors.onBrand : colors.text}}>{title}</Text>
    </View>
  </Pressable>;
  return <SafeAreaView style={[styles.page, {backgroundColor: colors.bg}]}>
    <View style={styles.top}><Text style={{color: colors.textSecondary}}>语音通话 · {callTime(call.elapsed)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="收起通话" onPress={nav.pop} style={styles.collapse}><Text style={{color: colors.brand}}>收起</Text></Pressable></View>
    <View style={styles.center}>
      <Pressable accessibilityRole="button" accessibilityLabel="打断播报" disabled={call.state !== 'Speaking'} onPress={() => void callCommand('interrupt')}>
        <Animated.View style={[styles.halo, {backgroundColor: colors.brandWash, borderColor: colors.accentDim, transform: [{scale: reduced ? 1 : Animated.add(volume, breath.interpolate({inputRange: [0,1], outputRange:[1,1.08]}))}]}]}>
          <View style={[styles.ring, {borderColor: colors.accentDim, backgroundColor: colors.brandWash}]}>
            <Image accessible={false} source={require('./assets/voice-orb-light.png')} style={[styles.orb, {backgroundColor: call.muted ? colors.textTertiary : colors.brand}]} />
          </View>
        </Animated.View>
      </Pressable>
      <Text accessibilityLiveRegion="polite" style={[styles.state, {color: colors.text}]}>{label}</Text>
      {call.state === 'Speaking' && <Text style={{color: colors.textSecondary}}>开口或轻点光球即可打断</Text>}
    </View>
    {call.state === 'Error' ? <View style={[styles.error, {backgroundColor: colors.bgRaised}]}>
      <Text style={{color: colors.text}}>{call.status}</Text>
      <View style={styles.buttons}><Pressable accessibilityRole="button" onPress={() => void Linking.openSettings()} style={styles.collapse}><Text style={{color: colors.brand}}>去设置</Text></Pressable>
        <Pressable accessibilityRole="button" onPress={() => void startCall()} style={styles.collapse}><Text style={{color: colors.brand}}>就地重试</Text></Pressable></View>
    </View> : <View style={styles.subtitles}><ScrollView ref={scroll} onContentSizeChange={() => scroll.current?.scrollToEnd({animated: !reduced})}>
      {call.captions.map((line, i) => <Text key={i} style={[styles.line, {color: colors.text}]}>{line}</Text>)}
      {!!call.partial && <Text style={[styles.line,{color: colors.textSecondary}]}>{call.partial}</Text>}
    </ScrollView>{!!call.status && <Text numberOfLines={2} style={{color: colors.brand}}>{call.status}</Text>}</View>}
    <View style={styles.buttons}>{control('静音', 'mute', call.muted)}{control('免提', 'speaker', call.speaker)}{control('挂断', 'end', false, true)}</View>
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  page: {flex: 1, paddingHorizontal: 22}, top: {flexDirection:'row', justifyContent:'space-between', alignItems:'center'},
  collapse: {minHeight:48, minWidth:56, alignItems:'center', justifyContent:'center'}, center: {flex: 1.4, minHeight:120, alignItems:'center', justifyContent:'center', gap:8},
  halo: {height:144,width:144,borderRadius:72,borderWidth:1,alignItems:'center',justifyContent:'center'},
  ring: {height:112,width:112,borderRadius:56,borderWidth:1,alignItems:'center',justifyContent:'center'}, orb: {height:84,width:84,borderRadius:42},
  state: {fontSize:23,fontWeight:'600',marginTop:12}, subtitles: {flex:0.65,minHeight:40,gap:6}, line: {fontSize:16,lineHeight:24,marginBottom:6},
  error: {borderRadius:18,padding:16}, buttons: {flexDirection:'row',justifyContent:'space-evenly',alignItems:'center',paddingVertical:16},
  control: {minHeight:56,minWidth:56}, circle:{height:60,width:60,borderRadius:30,alignItems:'center',justifyContent:'center'},
  banner:{alignSelf:'center',borderRadius:24,minHeight:44,justifyContent:'center',paddingHorizontal:18,marginVertical:3},
});
