import React from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { steps, type OnboardingStep } from '../core/onboarding';
import { useTheme } from '../design/theme';
import { AgentSettingsScreen } from '../screens/AgentSettingsScreen';
import { BackgroundDisplayScreen } from '../screens/BackgroundDisplayScreen';
import { MotionPressable as Pressable } from './MotionPressable';

export const dataNotice = '你发来的任务、用到的文件片段、屏幕内容和操作结果会发送给你选择的模型服务商。密钥只加密保存在这台手机上。';
const titles = { welcome: '欢迎使用 Rurea', model: '配置模型', phone: '让 Rurea 帮你操作手机' };
const uses = [['▣', '替你操作手机应用'], ['▤', '收集资料，整理成文档'], ['⇄', '在多个应用之间接力办事'], ['✧', '随时提醒，重要操作等你确认']];

export function OnboardingFlow({ step, phoneReady, onNext, onDefer, onChatOnly, onRecheck }: {
  step: OnboardingStep; phoneReady: boolean; onNext: () => void; onDefer: () => void;
  onChatOnly?: () => void; onRecheck?: () => void;
}) {
  const { colors: c } = useTheme();
  const insets = useSafeAreaInsets();
  return <View style={{ flex: 1, paddingTop: insets.top + 12, backgroundColor: c.bg }}>
    <Text style={[styles.kicker, { color: c.brand }]}>RUREA  /  初次见面</Text>
    <Text accessibilityRole="header" style={[styles.title, { color: c.text }]}>{titles[step]}</Text>
    {step === 'welcome' ? <ScrollView contentContainerStyle={styles.content}>
      <Image accessibilityLabel="Rurea 头像" source={require('../rurea/assets/rurea-avatar.jpg')} style={styles.avatar} />
      {uses.map(([icon, title]) => <View key={title} style={styles.row}><Text style={[styles.icon, { color: c.brand }]}>{icon}</Text><Text style={[styles.use, { color: c.text }]}>{title}</Text></View>)}
      <Text style={[styles.notice, { color: c.textSecondary }]}>{dataNotice}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="同意数据发送说明并开始设置" style={[styles.button, { backgroundColor: c.brand }]} onPress={onNext}><Text style={{ color: c.onBrand, fontWeight: '600' }}>同意并开始设置</Text></Pressable>
    </ScrollView> : step === 'model' ? <AgentSettingsScreen page="model" onModelVerified={onNext} /> : <BackgroundDisplayScreen guideOnly phoneReady={phoneReady} onFinish={onNext} onChatOnly={onChatOnly} onRecheck={onRecheck} />}
    <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      <View style={styles.dots} accessible accessibilityLabel={['第一步，共三步','第二步，共三步','第三步，共三步'][steps.indexOf(step)]}>{steps.map(s => <View key={s} style={{ height: 6, width: s === step ? 20 : 6, borderRadius: 3, backgroundColor: s === step ? c.brand : c.borderStrong }} />)}</View>
      <Pressable accessibilityRole="button" accessibilityLabel="稍后设置" onPress={onDefer} style={styles.skip}><Text style={{ color: c.textSecondary }}>稍后设置</Text></Pressable>
    </View>
  </View>;
}
const styles = StyleSheet.create({
  kicker: { marginHorizontal: 24, fontSize: 12, letterSpacing: 2 }, title: { marginHorizontal: 24, marginTop: 6, marginBottom: 12, fontSize: 26, fontFamily: 'serif', fontWeight: '600' },
  content: { paddingHorizontal: 24, paddingVertical: 12, gap: 12 }, avatar: { width: 68, height: 68, borderRadius: 20, marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14 }, icon: { width: 24, fontSize: 21, textAlign: 'center' }, use: { fontSize: 16 }, notice: { marginVertical: 8, fontSize: 14, lineHeight: 22 },
  button: { alignItems: 'center', padding: 15, borderRadius: 14 }, footer: { alignItems: 'center', paddingTop: 12 }, dots: { flexDirection: 'row', gap: 6 }, skip: { padding: 12 },
});
