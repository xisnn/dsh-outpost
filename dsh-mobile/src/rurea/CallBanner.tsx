import React, {useEffect, useRef} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {MotionPressable as Pressable} from '../components/MotionPressable';
import {agentClient} from '../core/agent';
import {callActive, callTime} from '../core/voiceCall';
import {useTheme} from '../design/theme';
import {useNav} from '../nav/NavHost';
import {callCommand, useCall} from './voiceCallStore';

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

const styles = StyleSheet.create({
  banner: {alignSelf: 'center', borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, marginVertical: 4},
});
