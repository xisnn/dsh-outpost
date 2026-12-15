import React, {useEffect, useRef} from 'react';
import {StyleSheet, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {OpticalCapsule} from '../components/OpticalCapsule';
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
  const ink = tv.isDark ? tv.colors.brand : tv.colors.textSecondary;
  return <View style={{backgroundColor: tv.colors.bg}}>
    <OpticalCapsule
      height={40}
      kind="both"
      leadingSlot="dot"
      leadingSize={7}
      leading={<View style={[styles.dot, {backgroundColor: tv.colors.brand}]} />}
      trailingGlyph="›"
      label={`通话中 · ${callTime(call.elapsed)} · 点击回到通话`}
      fontSize={13}
      accessibilityRole="button"
      accessibilityLabel="回到语音通话"
      feedback="button"
      onPress={() => nav.push('VoiceCall')}
      style={[
        styles.banner,
        {
          borderColor: tv.colors.accentDim,
          backgroundColor: tv.colors.brandWash,
          marginTop: insets.top + 3,
        },
      ]}
      textStyle={{color: ink, fontWeight: '600', fontVariant: ['tabular-nums']}}
      glyphStyle={{color: ink, fontSize: 15}}
    />
  </View>;
}

const styles = StyleSheet.create({
  banner: {alignSelf: 'center', borderWidth: StyleSheet.hairlineWidth, minHeight: 44, marginVertical: 4},
  dot: {width: 7, height: 7, borderRadius: 3.5},
});
