import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { resumeCardStep, steps, type OnboardingState, type OnboardingStep } from '../core/onboarding';
import { useTheme } from '../design/theme';
import { MotionPressable as Pressable } from './MotionPressable';

const nextStepCopy: Record<OnboardingStep, string> = {
  welcome: '同意数据说明并开始设置',
  model: '配置并验证模型连接',
  phone: '完成手机操作配置',
};

export function OnboardingResumeCard({ state, onContinue, onDismiss }: {
  state: OnboardingState; onContinue: (step: OnboardingStep) => void; onDismiss: () => void;
}) {
  const { colors: c } = useTheme();
  const next = resumeCardStep(state);
  if (!next || state.cardDismissed) return null;
  return (
    <View style={[styles.card, { borderColor: c.borderStrong, backgroundColor: c.bg }]} accessibilityLiveRegion="polite">
      <View style={styles.headRow}>
        <Text style={[styles.kicker, { color: c.brand }]}>继续配置</Text>
        {state.chatOnly ? <Text style={[styles.chatOnlyTag, { color: c.textSecondary }]}>当前只聊天 · 手机操作未就绪</Text> : null}
      </View>
      <View style={styles.dots} accessible accessibilityLabel={steps.map((step) => state[step] === 'done' ? '已完成' : '未完成').join('，')}>
        {steps.map((step) => (
          <View key={step} style={[styles.dot, { backgroundColor: state[step] === 'done' ? c.brand : c.borderStrong }]} />
        ))}
      </View>
      <Text style={[styles.nextLine, { color: c.text }]}>下一步 · {nextStepCopy[next]}</Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="继续配置"
          style={[styles.primaryBtn, { backgroundColor: c.brand }]}
          onPress={() => onContinue(next)}
        >
          <Text style={{ color: c.onBrand, fontWeight: '600' }}>继续配置</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="收起配置卡" style={styles.dismissBtn} onPress={onDismiss}>
          <Text style={{ color: c.textSecondary }}>收起</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 8, marginBottom: 12 },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  kicker: { fontSize: 12, letterSpacing: 2, fontWeight: '600' },
  chatOnlyTag: { fontSize: 12 },
  dots: { flexDirection: 'row', gap: 6 },
  dot: { height: 6, width: 20, borderRadius: 3 },
  nextLine: { fontSize: 15, lineHeight: 22 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 2 },
  primaryBtn: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 10 },
  dismissBtn: { paddingHorizontal: 8, paddingVertical: 9 },
});
