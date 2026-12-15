import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { animateListEdit, useMotionPreference } from '../design/motion';
import React, { useEffect, useRef, useState } from 'react';
import { AppState, KeyboardAvoidingView, StyleSheet, Text, View } from 'react-native';
import { MotionModal, SheetPanel, SheetContentScrollView, SheetScrim } from './MotionModal';
import { MotionPressable } from './MotionPressable';
import { useTheme } from '../design/theme';
import { rureaR21, type TeachConditions, type TeachState } from '../core/rureaR21';

export function TeachRureaSheet({ visible, running, onClose, onSaved }: {
  visible: boolean; running: boolean; onClose: () => void; onSaved: () => void;
}) {
  const reduced = useMotionPreference();
  const tv = useTheme();
  const [goal, setGoal] = useState('');
  const [state, setState] = useState<TeachState>({ phase: 'idle' });
  const [edits, setEdits] = useState<(string | null)[]>([]);
  const [conditions, setConditions] = useState<TeachConditions[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const reviewId = useRef<string | undefined>(undefined);
  const apply = (next: TeachState) => {
    setState(next);
    if (next.phase === 'review' && next.id !== reviewId.current) {
      reviewId.current = next.id;
      setEdits(next.steps.map(step => step.text));
      setConditions(next.steps.map(({ startCondition, postCheck, stopCondition }) => ({ startCondition, postCheck, stopCondition })));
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
      await rureaR21.saveTeach(state.id, edits.map((text, i) => text === null ? null : { ...conditions[i], text }));
      reviewId.current = undefined;
      setEdits([]);
      setGoal('');
      onSaved();
      return { phase: 'idle' };
    });
  };
  const button = (label: string, action: () => void, primary = false, disabled = false) => (
    <MotionPressable accessibilityRole="button" accessibilityState={{ disabled: busy || disabled }} disabled={busy || disabled}
      haptic="tap" onPress={action} style={[styles.button, primary ? styles.primary : null, { backgroundColor: primary ? tv.colors.brand : tv.colors.bgCard, opacity: busy || disabled ? 0.5 : 1 }]}>
      <Text style={{ color: primary ? tv.colors.onBrand : tv.colors.text, fontWeight: '600' }}>{label}</Text>
    </MotionPressable>
  );
  const inputStyle = [styles.input, { color: tv.colors.text, backgroundColor: tv.colors.bgCard, borderColor: tv.colors.borderStrong }];

  return <MotionModal visible={visible} animationType="slide" sheet transparent onRequestClose={onClose}>
    <KeyboardAvoidingView behavior="height" style={styles.backdrop}>
      <SheetScrim color={tv.colors.scrim} />
      <SheetPanel style={[styles.sheet, { backgroundColor: tv.colors.bgRaised }]}>
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={[styles.title, { color: tv.colors.text }]}>{state.phase === 'review' ? '复盘示范' : '教 Rurea'}</Text>
          {button('返回', onClose)}
        </View>
        <SheetContentScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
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
              <View key={index} style={[styles.step, { backgroundColor: tv.colors.bgCard }]}>
                <View style={[styles.badge, { backgroundColor: tv.colors.brandWash }]}>
                  <Text style={{ color: tv.colors.brand, fontWeight: '700' }}>{index + 1}</Text>
                </View>
                <View style={styles.stepBody}>
                  <Text numberOfLines={1} style={{ color: tv.colors.textSecondary, fontSize: 11 }}>{state.steps[index]?.packageName}</Text>
                  <TextInput accessibilityLabel={'示范步骤 '+(index + 1)} style={[styles.stepInput, { color: tv.colors.text }]}
                    underlineColorAndroid="transparent" value={value} maxLength={160} multiline
                    onChangeText={text => setEdits(current => current.map((step, i) => i === index ? text : step))} />
                  {state.steps[index]?.tool && ([['startCondition', '开始时可见的文字'], ['postCheck', '完成后可见的文字'],
                    ['stopCondition', '看到即停的文字（选填）']] as const).map(([key, label]) => <View key={key}>
                      <Text style={{ color: tv.colors.textSecondary }}>{label}</Text>
                      <TextInput accessibilityLabel={label} value={conditions[index]?.[key] ?? ''} style={inputStyle} maxLength={130}
                        onChangeText={text => setConditions(rows => rows.map((row, i) => index === i ? { ...row, [key]: text } : row))} />
                    </View>)}
                </View>
                <MotionPressable accessibilityRole="button" accessibilityLabel={'删除步骤 '+(index + 1)} disabled={busy}
                  accessibilityState={{ disabled: busy }} haptic="tap" style={styles.remove}
                  onPress={() => { animateListEdit(reduced); setEdits(current => current.map((step, i) => i === index ? null : step)); }}>
                  <View style={[styles.deleteIcon, { backgroundColor: tv.colors.dangerWash }]}>
                    <Text style={{ color: tv.colors.danger, fontSize: 20, includeFontPadding: false }}>×</Text>
                  </View>
                </MotionPressable>
              </View>
            ))}
            {button('确认收下', save, true, !edits.some(value => value?.trim()))}
            {button('放弃草稿', discard)}
          </>}
          {!!error && <Text accessibilityRole="alert" style={{ color: tv.colors.warning }}>{error}</Text>}
        </SheetContentScrollView>
      </SheetPanel>
    </KeyboardAvoidingView>
  </MotionModal>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '86%', paddingHorizontal: 18, paddingTop: 8 },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  title: { fontSize: 22, fontWeight: '600' },
  content: { gap: 12, paddingTop: 10, paddingBottom: 32 },
  body: { fontSize: 15, lineHeight: 23 },
  input: { padding: 11, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, minHeight: 50, fontSize: 15 },
  button: { minHeight: 44, paddingHorizontal: 13, paddingVertical: 9, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  primary: { minHeight: 48, alignSelf: 'stretch' },
  step: { flexDirection: 'row', gap: 8, alignItems: 'center', paddingLeft: 10, paddingRight: 4, paddingVertical: 6, borderRadius: 14 },
  badge: { minWidth: 26, minHeight: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  stepBody: { flex: 1, minWidth: 0 },
  stepInput: { fontSize: 15, minHeight: 44, paddingHorizontal: 0, paddingVertical: 2 },
  remove: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  deleteIcon: { width: 28, height: 28, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
