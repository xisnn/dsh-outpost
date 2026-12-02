import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { switchColors } from '../design/switchColors';
import React, { useEffect, useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { agentClient, type SoulPersona } from '../core/agent';
import { useTheme } from '../design/theme';
import { MotionPressable as Pressable } from './MotionPressable';

export function SoulPersonaEditor() {
  const { colors: c } = useTheme();
  const [draft, setDraft] = useState<SoulPersona | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    agentClient.getSoulPersona().then(value => { if (live) setDraft(value); })
      .catch(e => { if (live) setNotice(String(e.message)); });
    return () => { live = false; };
  }, []);
  if (!draft) return <Text style={{ color: c.text }}>{notice || '正在读取人格…'}</Text>;
  const { text, limit, templates } = draft;
  const count = Array.from(text).length;
  const edit = (patch: Partial<SoulPersona>) => { setDraft({ ...draft, ...patch }); setNotice(''); };
  const action = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { setNotice(String((e as Error).message)); } finally { setBusy(false); }
  };
  const button = (label: string, press: () => void, disabled = false, selected = false) => (
    <Pressable key={label} accessibilityRole="button" accessibilityState={{ disabled: busy || disabled, selected }}
      disabled={busy || disabled} onPress={press} style={[styles.secondary, { borderColor: selected ? c.brand : c.border,
        backgroundColor: selected ? c.brandWash : c.fillControl, opacity: busy || disabled ? 0.5 : 1 }]}>
      <Text style={{ color: selected ? c.brand : c.text, textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );
  const entries = Object.entries(templates);
  return <View style={{ gap: 16, marginHorizontal: 18, marginTop: 12, padding: 16, borderRadius: 18, backgroundColor: c.surfaceElevated }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Text style={{ color: c.text, fontWeight: '600' }}>启用自定义人格</Text>
      <Switch accessibilityLabel="启用自定义人格" value={draft.enabled} {...switchColors(c, draft.enabled)} disabled={busy} onValueChange={enabled => edit({ enabled })} />
    </View>
    <Text style={{ color: c.textSecondary }}>起手模板</Text>
    <View style={{ gap: 8 }}>
      {entries.filter((_, index) => index % 2 === 0).map(([first], row) => (
        <View key={first} style={styles.row}>
          {entries.slice(row * 2, row * 2 + 2).map(([name, value]) => button(name, () => edit({ text: value }), false, text === value))}
        </View>
      ))}
    </View>
    <TextInput accessibilityLabel="人格 Markdown 编辑器" editable={!busy} multiline value={text} onChangeText={value => edit({ text: value })}
      textAlignVertical="top" style={{ minHeight: 152, padding: 14, borderWidth: 1, borderRadius: 14,
        color: c.text, borderColor: c.border, backgroundColor: c.surfaceElevated }} />
    <View style={{ gap: 6 }}><Text style={{ color: count > limit ? c.warning : c.textSecondary }}>{count} / {limit} 字{count > limit ? ' · 请缩短后再保存' : ''}</Text>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: c.border }}><View style={{ height: 4, width: `${Math.min(100, count / limit * 100)}%`, backgroundColor: c.brand }} /></View>
    </View>
    <Text style={{ color: c.textSecondary }}>启用后，人格会随对话发送给所选模型。请勿在人格中填写密码、银行卡或 API Key。</Text>
    <Pressable accessibilityRole="button" disabled={busy || count > limit} accessibilityState={{ disabled: busy || count > limit }}
      onPress={() => void action(async () => { await agentClient.saveSoulPersona(draft.enabled, text); setNotice('已保存，下次对话生效'); })}
      style={[styles.save, { backgroundColor: c.brand, opacity: busy || count > limit ? 0.5 : 1 }]}>
      <Text style={{ color: c.onBrand, fontWeight: '600' }}>保存人格</Text>
    </Pressable>
    <View style={styles.row}>
      {button('导入 .md', () => void action(async () => { const body = await agentClient.chooseSoulDocument(null); if (typeof body === 'string') edit({ text: body }); }))}
      {button('导出 .md', () => void action(async () => { if (await agentClient.chooseSoulDocument(text)) setNotice('已导出'); }), count > limit)}
      {button('恢复默认', () => void action(async () => { const value = templates['温润随行']; await agentClient.saveSoulPersona(true, value); edit({ enabled: true, text: value }); setNotice('已恢复默认'); }))}
    </View>
    {!!notice && <Text accessibilityLiveRegion="polite" style={{ color: c.text }}>{notice}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8 },
  secondary: { flex: 1, minHeight: 44, padding: 4, justifyContent: 'center', alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  save: { minHeight: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
