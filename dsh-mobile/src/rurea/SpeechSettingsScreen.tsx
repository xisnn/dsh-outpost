import React, {useEffect, useState} from 'react';
import {AppState, NativeModules, ScrollView, StyleSheet, Text, View} from 'react-native';
import {Header} from '../components/Header';
import {MotionPressable} from '../components/MotionPressable';
import {useDialog} from '../components/RureaDialog';
import {SlideSegmented} from '../components/SlideSegmented';
import {ThemedTextInput} from '../components/ThemedTextInput';
import {useTheme} from '../design/theme';

type Profile = {id: string; name: string; mode: string; voice: string; speed: number; hasKey: boolean; speech: string; transcription: string; realtime: string; realtimeModel: string; speechModel: string; asrModel: string};
type Snapshot = {selected: string; policy: string; profiles: Profile[]; preset: string;
  pack: {busy: boolean; installed: string; bytes: number; progress: number; total: number}};
const api = NativeModules.RureaSpeechSettings as {
  snapshot(): Promise<string>; save(json: string, key: string, headers: string): Promise<boolean>;
  select(id: string, confirmed: boolean): Promise<boolean>; remove(id: string): Promise<boolean>;
  policy(value: string): Promise<boolean>; audition(): Promise<string>; endPreview(): void;
  installPack(manifest: string, local: boolean): Promise<boolean>; cancelPack(): void; uninstall(): Promise<boolean>;
};
const routeOptions = [
  {value: 'auto', label: '自动选择'},
  {value: 'system', label: '系统优先'},
  {value: 'offline_pack', label: '仅离线包'},
];
const modeOptions = [
  {value: 'compatible', label: '兼容接口'},
  {value: 'custom', label: '自定义端点'},
  {value: 'realtime', label: '实时语音'},
];
const defaults = {name: '', base: 'https://api.openai.com/v1', speech: '', transcription: '', realtime: '', voice: 'alloy',
  speed: '1', speechModel: 'tts-1', asrModel: 'whisper-1', realtimeModel: 'gpt-realtime', key: '', headers: ''};
const size = (bytes: number) => bytes ? (bytes / 1048576).toFixed(1) + ' MiB' : '0 B';

export function SpeechSettingsScreen({active}: {active: boolean}) {
  const {colors} = useTheme(); const dialog = useDialog();
  const [state, setState] = useState<Snapshot>(); const [status, setStatus] = useState('');
  const [form, setForm] = useState(defaults); const [mode, setMode] = useState('compatible');
  const [editing, setEditing] = useState(false); const [editId, setEditId] = useState<string>(); const [custom, setCustom] = useState(false); const [manifest, setManifest] = useState('');
  const [installing, setInstalling] = useState(false);
  async function refresh() { setState(JSON.parse(await api.snapshot()) as Snapshot); }
  const trackingInstall = installing || Boolean(state?.pack?.busy);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      clearTimeout(timer);
      if (!live || reading || AppState.currentState === 'background') return;
      reading = true;
      try {
        const next: Snapshot = JSON.parse(await api.snapshot());
        if (live) setState(next);
      } catch {
        if (live) setStatus('暂时无法读取语音设置');
      } finally {
        reading = false;
        if (live && trackingInstall && AppState.currentState === 'active') timer = setTimeout(read, 750);
      }
    };
    void read();
    const sub = AppState.addEventListener('change', next => { if (next === 'active') void read(); else clearTimeout(timer); });
    return () => { live = false; clearTimeout(timer); sub.remove(); };
  }, [active, trackingInstall]);
  useEffect(() => { if (active) return () => { api.endPreview(); }; }, [active]);
  async function perform(fn: () => Promise<unknown>, message = '') {
    try { const result = await fn(); setStatus(typeof result === 'string' ? result : message); await refresh(); }
    catch (e) { setStatus(e instanceof Error ? e.message : '操作未完成，请重试'); }
  }
  function choose(id: string, name: string) {
    if (id === 'system') { void perform(() => api.select(id, false), '已使用系统音色'); return; }
    dialog('语音数据说明', '使用「' + name + '」时，朗读的文字会发往你填写的语音端点。自动识别使用云端转写时，录音也会发往该端点。切回系统音色可停止此档案的外发。',
      [{text: '取消', style: 'cancel'}, {text: '同意并启用', onPress: () => { void perform(() => api.select(id, true), '已启用「' + name + '」'); }}]);
  }
  const button = (label: string, onPress: () => void, opts: {selected?: boolean; disabled?: boolean; tone?: 'primary' | 'secondary' | 'danger'} = {}) => {
    const {selected = false, disabled = false, tone = 'secondary'} = opts;
    const bg = tone === 'primary' ? colors.brand : tone === 'danger' ? colors.dangerWash : selected ? colors.brandWash : colors.fillControl;
    const border = selected ? colors.brand : tone === 'primary' ? colors.brand : 'transparent';
    const ink = disabled ? colors.textFaint : tone === 'primary' ? colors.onBrand : tone === 'danger' ? colors.danger : selected ? colors.brand : colors.text;
    return <MotionPressable key={label} accessibilityRole="button" accessibilityLabel={label} feedback="button"
      accessibilityState={{selected, disabled}} disabled={disabled} onPress={onPress}
      style={[s.button, {borderColor: border, backgroundColor: bg, opacity: disabled ? 0.48 : 1}]}>
      <Text style={[s.buttonText, {color: ink}]}>{selected ? '✓ ' : ''}{label}</Text>
    </MotionPressable>;
  };
  const field = (key: keyof typeof defaults, label: string, secret = false) => <View key={key} style={s.fieldWrap}>
    <Text style={[s.fieldLabel, {color: colors.textSecondary}]}>{label}</Text>
    <ThemedTextInput accessibilityLabel={label} autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" secureTextEntry={secret}
      value={form[key]} onChangeText={value => setForm(old => ({...old, [key]: value}))}
      style={[s.input, {color: colors.text, borderColor: colors.borderStrong, backgroundColor: colors.bg}]} />
  </View>;
  const title = (value: string) => <Text style={[s.title, {color: colors.text}]}>{value}</Text>;
  function edit(p: Profile) {
    setEditId(p.id); setMode(p.mode); setEditing(true);
    setForm({...defaults, name: p.name, base: p.speech.replace(/\/audio\/speech$/, ''), speech: p.speech, transcription: p.transcription, realtime: p.realtime,
      voice: p.voice, speed: String(p.speed), speechModel: p.speechModel, asrModel: p.asrModel, realtimeModel: p.realtimeModel});
  }
  function save() {
    const base = form.base.trim().replace(/\/+$/, ''); const id = editId ?? ('voice-' + Date.now().toString(36));
    const payload = {id, name: form.name, mode, voice: form.voice, speed: Number(form.speed), speechModel: form.speechModel,
      asrModel: form.asrModel, speech: mode === 'compatible' ? base + '/audio/speech' : form.speech,
      transcription: mode === 'compatible' ? base + '/audio/transcriptions' : form.transcription, realtime: form.realtime, realtimeModel: form.realtimeModel};
    void perform(async () => { await api.save(JSON.stringify(payload), form.key, form.headers); setForm(defaults); setEditing(false); setEditId(undefined); return '档案已保存，选择后可试听'; });
  }
  function install(local: boolean) {
    if (!state) return;
    setInstalling(true); setStatus(local ? '请选择与清单匹配的 ZIP 文件' : '正在安装语音包');
    void perform(async () => (await api.installPack(custom ? manifest : state.preset, local)) ? '离线语音包已安装' : '已取消导入').finally(() => setInstalling(false));
  }
  const pack = state?.pack;
  const packRatio = pack && pack.total > 0 ? Math.min(100, Math.max(4, Math.round(pack.progress * 100 / pack.total))) : 18;
  const section = [s.section, {backgroundColor: colors.surfaceElevated, borderColor: colors.border}];
  return <View style={{flex: 1, backgroundColor: colors.bg}}>
    <Header title="语音与通话" subtitle="实时语音 · 音色 · 离线识别" />
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
      {!!status && <View style={[s.statusBanner, {backgroundColor: colors.brandWash, borderColor: colors.accentDim}]}>
        <Text accessibilityLiveRegion="polite" style={[s.statusText, {color: colors.brand}]}>{status}</Text>
      </View>}
      <View style={section}>
        {title('音色档案')}
        {button('免费系统音色', () => choose('system', ''), {selected: state?.selected === 'system'})}
        {state?.profiles.map(p => <View key={p.id} style={[s.profileRow, {borderTopColor: colors.border}]}>
          <View style={s.row}>
            {button(p.name, () => choose(p.id, p.name), {selected: state.selected === p.id})}
            {button('编辑「' + p.name + '」', () => edit(p))}
            {button('删除「' + p.name + '」', () => dialog('删除音色档案？', p.name, [{text: '取消', style: 'cancel'}, {text: '删除', style: 'destructive', onPress: () => { void perform(() => api.remove(p.id)); }}]), {tone: 'danger'})}
          </View>
        </View>)}
        <View style={s.row}>
          {button('试听当前音色', () => { setStatus('正在试听…'); void perform(() => api.audition()); })}
          {button(editing ? '收起档案表单' : '新建音色档案', () => { setEditing(!editing); setEditId(undefined); setMode('compatible'); setForm(defaults); }, {tone: editing ? 'secondary' : 'primary'})}
        </View>
        {editing && <View style={[s.form, {borderTopColor: colors.border}]}>
          {field('name', '档案名称')}
          <SlideSegmented options={modeOptions} value={mode} onChange={setMode} compact accessibilityLabel="语音接口模式" />
          {mode === 'compatible' ? field('base', '服务地址（含 /v1）') : mode === 'realtime' ? field('realtime', '实时 WebSocket 端点') : <>{field('speech', '朗读端点')}{field('transcription', '转写端点（可选）')}</>}
          {mode === 'realtime' ? <>
            <Text style={[s.hint, {color: colors.textSecondary}]}>自动识别模式会在本次通话中连接该端点。缺少密钥或连接中断时，会切回本机识别与系统朗读。</Text>
            {field('realtimeModel', '实时模型')}{field('voice', '音色 ID')}
          </> : <>{field('voice', '音色 ID')}{field('speed', '语速（0.25–4）')}{field('speechModel', '朗读模型')}</>}
          {field('asrModel', '转写模型')}
          {editId && <Text style={[s.hint, {color: colors.textSecondary}]}>同一端点留空可保留凭据；更换端点时请重新输入。</Text>}
          {field('key', 'API Key', true)}{field('headers', '自定义请求头（JSON，可选）', true)}
          {button('保存音色档案', save, {tone: 'primary'})}
        </View>}
      </View>

      <View style={section}>
        {title('语音识别')}
        <SlideSegmented options={routeOptions} value={state?.policy ?? 'auto'} onChange={k => { void perform(() => api.policy(k)); }} accessibilityLabel="语音识别策略" />
        <Text style={[s.hint, {color: colors.textSecondary}]}>自动选择可使用已授权的云端转写。系统服务不可用时，优先使用已安装的离线包。</Text>
      </View>

      <View style={section}>
        <View style={s.packHeader}>
          {title('离线语音包')}
          <View style={[s.packBadge, {backgroundColor: pack?.installed ? colors.successWash : colors.fillControl}]}>
            <Text style={[s.packBadgeText, {color: pack?.installed ? colors.success : colors.textSecondary}]}>
              {pack?.installed || '尚未安装'} · {size(pack?.bytes || 0)}
            </Text>
          </View>
        </View>
        <Text style={[s.hint, {color: colors.textSecondary}]}>普通话模型约 42 MiB，解码组件按需安装。支持导入附带解码组件的本地完整包。</Text>
        {button(custom ? '使用预设清单' : '使用自定义清单', () => setCustom(!custom))}
        {custom && <ThemedTextInput accessibilityLabel="语音包清单" placeholder="清单网址或 JSON" placeholderTextColor={colors.textFaint} multiline autoCapitalize="none" autoCorrect={false} value={manifest} onChangeText={setManifest}
          style={[s.input, {color: colors.text, borderColor: colors.borderStrong, backgroundColor: colors.bg}]} />}
        {pack?.busy || installing ? <View style={s.progressWrap}>
          <Text style={[s.hint, {color: colors.text, fontVariant: ['tabular-nums']}]}>正在下载：{size(pack?.progress || 0)} / {size(pack?.total || 0)}</Text>
          <View style={[s.track, {backgroundColor: colors.fillControl}]}>
            <View style={[s.fill, {width: `${packRatio}%`, backgroundColor: colors.brand}]} />
          </View>
          {button('取消安装', () => api.cancelPack(), {tone: 'danger'})}
        </View> : <View style={s.row}>
          {button('下载并安装', () => install(false), {tone: 'primary'})}
          {button('从文件导入', () => install(true))}
        </View>}
        {!!pack?.installed && button('卸载语音包', () => dialog('卸载离线语音包？', '将释放 ' + size(pack.bytes) + ' 空间。',
          [{text: '保留', style: 'cancel'}, {text: '卸载', style: 'destructive', onPress: () => { void perform(() => api.uninstall(), '已卸载离线语音包'); }}]), {tone: 'danger'})}
      </View>
    </ScrollView>
  </View>;
}

const s = StyleSheet.create({
  content: {padding: 18, gap: 14, paddingBottom: 56},
  statusBanner: {paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth},
  statusText: {fontSize: 13.5, fontWeight: '600', lineHeight: 20},
  section: {borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, padding: 16, gap: 12},
  title: {fontSize: 16, fontWeight: '700'},
  hint: {fontSize: 13, lineHeight: 20},
  profileRow: {borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10},
  form: {gap: 12, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12},
  fieldWrap: {gap: 4},
  fieldLabel: {fontSize: 12, fontWeight: '600'},
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  button: {minHeight: 44, minWidth: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start'},
  buttonText: {fontSize: 13.5, fontWeight: '600'},
  input: {minHeight: 46, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14},
  packHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8},
  packBadge: {paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999},
  packBadgeText: {fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums']},
  progressWrap: {gap: 8},
  track: {height: 6, borderRadius: 3, overflow: 'hidden'},
  fill: {height: 6, borderRadius: 3},
});
