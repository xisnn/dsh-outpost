import { ThemedTextInput as TextInput } from './ThemedTextInput';
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { agentClient, type SoulPersona } from '../core/agent';
import { useTheme } from '../design/theme';
import { MotionPressable as Pressable } from './MotionPressable';

export function SoulPersonaEditor({ session }: { session?: string } = {}) {
  const { colors: c } = useTheme();
  const [draft, setDraft] = useState<SoulPersona | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    (session ? agentClient.buddy<SoulPersona>(session, 'persona') : agentClient.getSoulPersona()).then(value => { if (live) setDraft(value); })
      .catch(e => { if (live) setNotice(String(e.message)); });
    return () => { live = false; };
  }, [session]);
  if (!draft) return <Text style={{ color: c.text }}>{notice || '正在读取人格…'}</Text>;
  const { text, limit, templates } = draft;
  const count = Array.from(text).length;
  const edit = (patch: Partial<SoulPersona>) => { setDraft({ ...draft, ...patch }); setNotice(''); };
  const saveSoulPersona = (enabled: boolean, text: string) => session
    ? agentClient.buddy(session, 'savePersona', {enabled, text})
    : agentClient.saveSoulPersona(enabled, text);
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
  return <View style={{
    gap: 14,
    marginHorizontal: 18,
    marginTop: 14,
    padding: 16,
    borderRadius: 18,
    backgroundColor: c.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }}>
      <View style={{ flex: 1, paddingRight: 10 }}>
        <Text style={{ color: c.text, fontSize: 15.5, fontWeight: '700' }}>启用自定义人格</Text>
        <Text style={{ color: c.textSecondary, fontSize: 12.5, marginTop: 2 }}>自定义 Rurea 的称呼、语气与回应节奏</Text>
      </View>
      {button(draft.enabled ? '已启用' : '已关闭', () => edit({ enabled: !draft.enabled }), false, draft.enabled)}
    </View>
    <Text style={{ color: c.textTertiary, fontSize: 12, fontWeight: '600' }}>起手模板</Text>
    <View style={{ gap: 8 }}>
      {entries.filter((_, index) => index % 2 === 0).map(([first], row) => (
        <View key={first} style={styles.row}>
          {entries.slice(row * 2, row * 2 + 2).map(([name, value]) => button(name, () => edit({ text: value }), false, text === value))}
        </View>
      ))}
    </View>
    <TextInput accessibilityLabel="人格 Markdown 编辑器" editable={!busy} multiline value={text} onChangeText={value => edit({ text: value })}
      textAlignVertical="top" style={{ minHeight: 160, padding: 14, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12,
        color: c.text, borderColor: c.borderStrong, backgroundColor: c.bg, fontSize: 14, lineHeight: 22 }} />
    <View style={{ gap: 6 }}>
      <Text style={{ color: count > limit ? c.danger : c.textSecondary, fontSize: 12.5, fontVariant: ['tabular-nums'] }}>
        {count} / {limit} 字{count > limit ? ' · 请缩短后再保存' : ''}
      </Text>
      <View style={{ height: 5, borderRadius: 2.5, backgroundColor: c.fillControl, overflow: 'hidden' }}>
        <View style={{ height: 5, borderRadius: 2.5, width: `${Math.min(100, count / limit * 100)}%`, backgroundColor: count > limit ? c.danger : c.brand }} />
      </View>
    </View>
    <Text style={{ color: c.textSecondary, fontSize: 12.5, lineHeight: 19 }}>启用后，人格会随对话发送给所选模型。请勿在人格中填写密码、银行卡或 API Key。</Text>
    <Pressable accessibilityRole="button" feedback="button" disabled={busy || count > limit} accessibilityState={{ disabled: busy || count > limit }}
      onPress={() => void action(async () => { await saveSoulPersona(draft.enabled, text); setNotice('已保存，下次对话生效'); })}
      style={[styles.save, { backgroundColor: c.brand, opacity: busy || count > limit ? 0.48 : 1 }]}>
      <Text style={{ color: c.onBrand, fontSize: 15, fontWeight: '600' }}>保存人格</Text>
    </Pressable>
    <View style={styles.row}>
      {button('导入 .md', () => void action(async () => { const body = await agentClient.chooseSoulDocument(null); if (typeof body === 'string') edit({ text: body }); }))}
      {button('导出 .md', () => void action(async () => { if (await agentClient.chooseSoulDocument(text)) setNotice('已导出'); }), count > limit)}
      {button('恢复默认', () => void action(async () => { const value = templates['温润随行']; await saveSoulPersona(true, value); edit({ enabled: true, text: value }); setNotice('已恢复默认'); }))}
    </View>
    {!!notice && <View style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: c.brandWash }}>
      <Text accessibilityLiveRegion="polite" style={{ color: c.brand, fontSize: 13, fontWeight: '600' }}>{notice}</Text>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8 },
  secondary: { flex: 1, minHeight: 44, padding: 4, justifyContent: 'center', alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  save: { minHeight: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
