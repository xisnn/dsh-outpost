import React, {useEffect, useState} from 'react';
import {NativeModules, ScrollView, StyleSheet, Text, View} from 'react-native';
import {Header} from '../components/Header';
import {MotionPressable} from '../components/MotionPressable';
import {useDialog} from '../components/RureaDialog';
import {ThemedTextInput} from '../components/ThemedTextInput';
import {useTheme} from '../design/theme';

type Profile = {id: string; name: string; mode: string; voice: string; speed: number; hasKey: boolean; speech: string; transcription: string; realtime: string; speechModel: string; asrModel: string};
type Snapshot = {selected: string; policy: string; profiles: Profile[]; preset: string;
  pack: {busy: boolean; installed: string; bytes: number; progress: number; total: number}};
const api = NativeModules.RureaSpeechSettings as {
  snapshot(): Promise<string>; save(json: string, key: string, headers: string): Promise<boolean>;
  select(id: string, confirmed: boolean): Promise<boolean>; remove(id: string): Promise<boolean>;
  policy(value: string): Promise<boolean>; audition(): Promise<string>; endPreview(): void;
  installPack(manifest: string, local: boolean): Promise<boolean>; cancelPack(): void; uninstall(): Promise<boolean>;
};
const routes = [['auto', '自动选择'], ['system', '系统优先'], ['offline_pack', '仅离线包']];
const modes = [['compatible', '兼容接口'], ['custom', '自定义端点'], ['realtime', '实时语音']];
const defaults = {name: '', base: 'https://api.openai.com/v1', speech: '', transcription: '', realtime: '', voice: 'alloy',
  speed: '1', speechModel: 'tts-1', asrModel: 'whisper-1', key: '', headers: ''};
const size = (bytes: number) => bytes ? (bytes / 1048576).toFixed(1) + ' MiB' : '0 B';

export function SpeechSettingsScreen({active}: {active: boolean}) {
  const {colors} = useTheme(); const dialog = useDialog();
  const [state, setState] = useState<Snapshot>(); const [status, setStatus] = useState('');
  const [form, setForm] = useState(defaults); const [mode, setMode] = useState('compatible');
  const [editing, setEditing] = useState(false); const [editId, setEditId] = useState<string>(); const [custom, setCustom] = useState(false); const [manifest, setManifest] = useState('');
  const [installing, setInstalling] = useState(false);
  async function refresh() { setState(JSON.parse(await api.snapshot()) as Snapshot); }
  useEffect(() => {
    if (!active) return;
    let live = true;
    const read = () => api.snapshot().then(raw => { if (live) setState(JSON.parse(raw)); }).catch(() => { if (live) setStatus('暂时无法读取语音设置'); });
    void read(); const timer = setInterval(read, 750);
    return () => { live = false; clearInterval(timer); api.endPreview(); };
  }, [active]);
  async function perform(fn: () => Promise<unknown>, message = '') {
    try { const result = await fn(); setStatus(typeof result === 'string' ? result : message); await refresh(); }
    catch (e) { setStatus(e instanceof Error ? e.message : '操作未完成，请重试'); }
  }
  function choose(id: string, name: string) {
    if (id === 'system') { void perform(() => api.select(id, false), '已使用系统音色'); return; }
    dialog('语音数据说明', '使用「' + name + '」时，朗读的文字会发往你填写的语音端点。自动识别使用云端转写时，录音也会发往该端点。切回系统音色可停止此档案的外发。',
      [{text: '取消', style: 'cancel'}, {text: '同意并启用', onPress: () => { void perform(() => api.select(id, true), '已启用「' + name + '」'); }}]);
  }
  const button = (label: string, onPress: () => void, selected = false, disabled = false) => <MotionPressable key={label} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{selected, disabled}} disabled={disabled} onPress={onPress}
    style={[s.button, {borderColor: selected ? colors.brand : colors.border, backgroundColor: selected ? colors.brandWash : colors.bgRaised}]}>
    <Text style={{color: disabled ? colors.textFaint : colors.text}}>{selected ? '✓ ' : ''}{label}</Text></MotionPressable>;
  const field = (key: keyof typeof defaults, label: string, secret = false) => <View key={key}><Text style={{color: colors.textSecondary}}>{label}</Text>
    <ThemedTextInput accessibilityLabel={label} autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" secureTextEntry={secret}
      value={form[key]} onChangeText={value => setForm(old => ({...old, [key]: value}))} style={[s.input, {color: colors.text, borderColor: colors.border}]} /></View>;
  const title = (value: string) => <Text style={[s.title, {color: colors.text}]}>{value}</Text>;
  function edit(p: Profile) {
    setEditId(p.id); setMode(p.mode); setEditing(true);
    setForm({...defaults, name: p.name, base: p.speech.replace(/\/audio\/speech$/, ''), speech: p.speech, transcription: p.transcription, realtime: p.realtime,
      voice: p.voice, speed: String(p.speed), speechModel: p.speechModel, asrModel: p.asrModel});
  }
  function save() {
    const base = form.base.trim().replace(/\/+$/, ''); const id = editId ?? ('voice-' + Date.now().toString(36));
    const payload = {id, name: form.name, mode, voice: form.voice, speed: Number(form.speed), speechModel: form.speechModel,
      asrModel: form.asrModel, speech: mode === 'compatible' ? base + '/audio/speech' : form.speech,
      transcription: mode === 'compatible' ? base + '/audio/transcriptions' : form.transcription, realtime: form.realtime};
    void perform(async () => { await api.save(JSON.stringify(payload), form.key, form.headers); setForm(defaults); setEditing(false); setEditId(undefined); return '档案已保存，选择后可试听'; });
  }
  function install(local: boolean) {
    if (!state) return;
    setInstalling(true); setStatus(local ? '请选择与清单匹配的 ZIP 文件' : '正在安装语音包');
    void perform(async () => (await api.installPack(custom ? manifest : state.preset, local)) ? '离线语音包已安装' : '已取消导入').finally(() => setInstalling(false));
  }
  const pack = state?.pack; const section = [s.section, {backgroundColor: colors.bgRaised}];
  return <View style={{flex: 1, backgroundColor: colors.bg}}><Header title="语音与音色" />
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
      {!!status && <Text accessibilityLiveRegion="polite" style={{color: colors.text}}>{status}</Text>}
      <View style={section}>{title('音色档案')}
        {button('免费系统音色', () => choose('system', ''), state?.selected === 'system')}
        {state?.profiles.map(p => <View key={p.id} style={s.row}>{button(p.name, () => choose(p.id, p.name), state.selected === p.id)}
          {button('编辑「' + p.name + '」', () => edit(p))}
          {button('删除「' + p.name + '」', () => dialog('删除音色档案？', p.name, [{text: '取消', style: 'cancel'}, {text: '删除', style: 'destructive', onPress: () => { void perform(() => api.remove(p.id)); }}]))}</View>)}
        <View style={s.row}>{button('试听当前音色', () => { setStatus('正在试听…'); void perform(() => api.audition()); })}
          {button(editing ? '收起档案表单' : '新建音色档案', () => { setEditing(!editing); setEditId(undefined); setMode('compatible'); setForm(defaults); })}</View>
        {editing && <View style={s.form}>{field('name', '档案名称')}<View style={s.row}>{modes.map(([k,v]) => button(v, () => setMode(k), mode === k))}</View>
          {mode === 'compatible' ? field('base', '服务地址（含 /v1）') : mode === 'realtime' ? field('realtime', '实时 WebSocket 端点') : <>{field('speech', '朗读端点')}{field('transcription', '转写端点（可选）')}</>}
          {field('voice', '音色 ID')}{field('speed', '语速（0.25–4）')}{field('speechModel', '朗读模型')}{field('asrModel', '转写模型')}
          {editId && <Text style={{color: colors.textSecondary}}>同一端点留空可保留凭据；更换端点时请重新输入。</Text>}
          {field('key', 'API Key', true)}{field('headers', '自定义请求头（JSON，可选）', true)}{button('保存音色档案', save)}</View>}
      </View>
      <View style={section}>{title('语音识别')}<View style={s.row}>{routes.map(([k,v]) => button(v, () => { void perform(() => api.policy(k)); }, state?.policy === k))}</View>
        <Text style={{color: colors.textSecondary}}>自动选择可使用已授权的云端转写。系统服务不可用时，优先使用已安装的离线包。</Text></View>
      <View style={section}>{title('离线语音包')}<Text style={{color: colors.text}}>{pack?.installed || '尚未安装'} · 占用 {size(pack?.bytes || 0)}</Text>
        <Text style={{color: colors.textSecondary}}>普通话模型约 42 MiB，解码组件按需安装。支持导入附带解码组件的本地完整包。</Text>
        {button(custom ? '使用预设清单' : '使用自定义清单', () => setCustom(!custom))}
        {custom && <ThemedTextInput accessibilityLabel="语音包清单" placeholder="清单网址或 JSON" placeholderTextColor={colors.textFaint} multiline autoCapitalize="none" autoCorrect={false} value={manifest} onChangeText={setManifest}
          style={[s.input, {color: colors.text, borderColor: colors.border}]} />}
        {pack?.busy || installing ? <><Text style={{color: colors.text}}>{size(pack?.progress || 0)} / {size(pack?.total || 0)}</Text>{button('取消安装', () => api.cancelPack())}</>
          : <View style={s.row}>{button('下载并安装', () => install(false))}{button('从文件导入', () => install(true))}</View>}
        {!!pack?.installed && button('卸载语音包', () => dialog('卸载离线语音包？', '将释放 ' + size(pack.bytes) + ' 空间。',
          [{text: '保留', style: 'cancel'}, {text: '卸载', style: 'destructive', onPress: () => { void perform(() => api.uninstall(), '已卸载离线语音包'); }}]))}
      </View>
    </ScrollView></View>;
}
const s = StyleSheet.create({content: {padding: 16, gap: 12, paddingBottom: 56}, section: {borderRadius: 16, padding: 15, gap: 10},
  title: {fontSize: 18, fontWeight: '600'}, form: {gap: 12}, row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  button: {minHeight: 44, minWidth: 44, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, justifyContent: 'center'},
  input: {minHeight: 46, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, marginTop: 4}});
