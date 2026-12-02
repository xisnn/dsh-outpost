import React, { useEffect, useRef, useState } from 'react';
import { AppState, KeyboardAvoidingView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { MotionModal } from './MotionModal';
import { MotionPressable } from './MotionPressable';
import { useTheme } from '../design/theme';
import { rureaR21, type TeachState } from '../core/rureaR21';

export function TeachRureaSheet({ visible, running, onClose, onSaved }: {
  visible: boolean; running: boolean; onClose: () => void; onSaved: () => void;
}) {
  const tv = useTheme();
  const [goal, setGoal] = useState('');
  const [state, setState] = useState<TeachState>({ phase: 'idle' });
  const [edits, setEdits] = useState<(string | null)[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const reviewId = useRef<string | undefined>(undefined);
  const apply = (next: TeachState) => {
    setState(next);
    if (next.phase === 'review' && next.id !== reviewId.current) {
      reviewId.current = next.id;
      setEdits(next.steps.map(step => step.text));
    }
  };
  useEffect(() => {
    if (!visible) return;
    let live = true;
    const refresh = () => {
      void rureaR21.teachState().then(next => { if (live) apply(next); })
        .catch(reason => { if (live) setError(reason.message); });
    };
    refresh();
    const app = AppState.addEventListener('change', status => { if (status === 'active') refresh(); });
    const timer = setInterval(() => { if (AppState.currentState === 'active') refresh(); }, 1000);
    return () => { live = false; clearInterval(timer); app.remove(); };
  }, [visible]);

  const act = async (operation: () => Promise<TeachState>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { apply(await operation()); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const discard = () => void act(async () => {
    const next = await rureaR21.discardTeach();
    reviewId.current = undefined;
    setEdits([]);
    setGoal('');
    onClose();
    return next;
  });
  const save = () => {
    if (state.phase !== 'review') return;
    void act(async () => {
      await rureaR21.saveTeach(state.id, edits);
      reviewId.current = undefined;
      setEdits([]);
      setGoal('');
      onSaved();
      return { phase: 'idle' };
    });
  };
  const button = (label: string, action: () => void, primary = false, disabled = false) => (
    <MotionPressable accessibilityRole="button" accessibilityState={{ disabled: busy || disabled }} disabled={busy || disabled}
      haptic="tap" onPress={action} style={[styles.button, { backgroundColor: primary ? tv.colors.accent : tv.colors.bgCard, opacity: disabled ? 0.5 : 1 }]}>
      <Text style={{ color: primary ? tv.colors.bgRaised : tv.colors.text, fontWeight: '600' }}>{label}</Text>
    </MotionPressable>
  );
  const inputStyle = [styles.input, { color: tv.colors.text, backgroundColor: tv.colors.bgCard, borderColor: tv.colors.borderStrong }];

  return <MotionModal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
    <KeyboardAvoidingView behavior="height" style={styles.backdrop}>
      <View style={[styles.sheet, { backgroundColor: tv.colors.bgRaised }]}>
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={[styles.title, { color: tv.colors.text }]}>{state.phase === 'review' ? '复盘示范' : '教 Rurea'}</Text>
          {button('返回', onClose)}
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          {state.phase === 'idle' && <>
            <Text style={[styles.body, { color: tv.colors.textSecondary }]}>示范只在此手机整理操作步骤。Rurea 会记下点按、滚动和界面控件，跳过密码、实际输入值、支付或已禁用的应用。你可以先修改步骤，再决定是否收进技能库。</Text>
            <TextInput accessibilityLabel="示范目标" style={inputStyle} value={goal} onChangeText={setGoal} maxLength={120}
              placeholder="例如：在阅读器找到收藏文章" placeholderTextColor={tv.colors.textFaint} multiline />
            {running && <Text style={{ color: tv.colors.warning }}>当前任务结束后可以开始示范。</Text>}
            {button('开始示范', () => void act(() => rureaR21.startTeach(goal)), true, running || !goal.trim())}
          </>}
          {(state.phase === 'recording' || state.phase === 'paused') && <>
            <Text style={[styles.body, { color: tv.colors.text }]}>{state.phase === 'paused' ? '已暂停' : '正在学习'}。切换到目标应用亲手操作，顶部浮条可以暂停、继续或结束。</Text>
            {button('结束示范', () => void act(rureaR21.finishTeach), true)}
            {button('放弃示范', discard)}
          </>}
          {state.phase === 'review' && <>
            <Text style={[styles.body, { color: tv.colors.textSecondary }]}>{state.goal} · 来自你的示范</Text>
            {state.steps.length === 0 && <Text style={{ color: tv.colors.textSecondary }}>这次没有可保留的步骤。</Text>}
            {edits.map((value, index) => value === null ? null : (
              <View key={index} style={styles.step}>
                <Text style={{ color: tv.colors.textSecondary }}>{state.steps[index]?.packageName}</Text>
                <TextInput accessibilityLabel={'示范步骤 '+(index + 1)} style={inputStyle} value={value} maxLength={160} multiline
                  onChangeText={text => setEdits(current => current.map((step, i) => i === index ? text : step))} />
                {button('删除步骤 '+(index + 1), () => setEdits(current => current.map((step, i) => i === index ? null : step)))}
              </View>
            ))}
            {button('确认收下', save, true, !edits.some(value => value?.trim()))}
            {button('放弃草稿', discard)}
          </>}
          {!!error && <Text accessibilityRole="alert" style={{ color: tv.colors.warning }}>{error}</Text>}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </MotionModal>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(30,21,37,0.28)' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '86%', paddingHorizontal: 18, paddingTop: 8 },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  title: { fontSize: 22, fontWeight: '600' },
  content: { gap: 12, paddingTop: 10, paddingBottom: 32 },
  body: { fontSize: 15, lineHeight: 23 },
  input: { padding: 11, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, minHeight: 50, fontSize: 15 },
  button: { minHeight: 44, paddingHorizontal: 13, paddingVertical: 9, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  step: { gap: 6 },
});
