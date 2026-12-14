import React, {useEffect, useMemo, useState} from 'react';
import {AppState, NativeModules, ScrollView, StyleSheet, Text, View} from 'react-native';
import {Header} from '../components/Header';
import {MotionPressable} from '../components/MotionPressable';
import {OpticalCapsule} from '../components/OpticalCapsule';
import {useDialog} from '../components/RureaDialog';
import {SlideSegmented} from '../components/SlideSegmented';
import {ThemedTextInput} from '../components/ThemedTextInput';
import {useTheme} from '../design/theme';
import {typography} from '../design/typography';
import {HIG_ACTION_ROW, HIG_GROUP_RADIUS, HIG_INSET_MARGIN} from '../design/higLayout';
import {capsuleContainerStyle, capsuleTextStyle} from './capsuleOptics';

type Profile = {
  id: string; name: string; mode: string; voice: string; speed: number; hasKey: boolean;
  speech: string; transcription: string; realtime: string; realtimeModel: string; speechModel: string; asrModel: string;
};
type ReusableModel = {id: string; name: string; protocol: string; baseUrl: string};
type Snapshot = {
  selected: string; policy: string; profiles: Profile[]; preset: string;
  systemAsrAvailable?: boolean;
  reusableModels?: ReusableModel[];
  pack: {busy: boolean; installed: string; bytes: number; progress: number; total: number};
};

const api = NativeModules.RureaSpeechSettings as {
  snapshot(): Promise<string>;
  save(json: string, key: string, headers: string): Promise<boolean>;
  saveAndSelect(json: string, key: string, headers: string, reuseProfileId: string | null, confirmed: boolean): Promise<boolean>;
  select(id: string, confirmed: boolean): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  policy(value: string): Promise<boolean>;
  audition(): Promise<string>;
  endPreview(): void;
  installPack(manifest: string, local: boolean): Promise<boolean>;
  cancelPack(): void;
  uninstall(): Promise<boolean>;
};

const VOICE_PILLS = [
  {id: 'nova', label: '清澈女声'},
  {id: 'shimmer', label: '温柔知性'},
  {id: 'onyx', label: '沉稳男声'},
  {id: 'alloy', label: '自然中性'},
  {id: 'echo', label: '温暖叙事'},
  {id: 'fable', label: '柔和轻快'},
] as const;

const ROUTE_OPTIONS = [
  {value: 'auto', label: '自动'},
  {value: 'system', label: '本机优先'},
  {value: 'offline_pack', label: '仅离线包'},
];

const NATURAL_ID = 'rurea-natural-voice';
const REALTIME_ID = 'rurea-realtime-voice';
const DEFAULT_BASE = 'https://api.openai.com/v1';
const DEFAULT_REALTIME_URL = 'wss://api.openai.com/v1/realtime';

const defaults = {
  base: DEFAULT_BASE,
  realtime: DEFAULT_REALTIME_URL,
  voice: 'nova',
  speed: '1',
  speechModel: 'tts-1',
  asrModel: 'whisper-1',
  realtimeModel: 'gpt-realtime',
  key: '',
  headers: '',
};

const size = (bytes: number) => (bytes ? (bytes / 1048576).toFixed(1) + ' MiB' : '0 B');

function inferSpeechBase(model?: ReusableModel): string {
  const raw = model?.baseUrl?.trim().replace(/\/+$/, '') ?? '';
  if (!raw || raw.includes('anthropic.com') || raw.includes('googleapis.com')) return DEFAULT_BASE;
  return raw;
}

function inferRealtimeEndpoint(model?: ReusableModel): string {
  const raw = model?.baseUrl?.trim().replace(/\/+$/, '') ?? '';
  if (!raw || raw.includes('anthropic.com') || raw.includes('googleapis.com') || raw.includes('deepseek.com')) {
    return DEFAULT_REALTIME_URL;
  }
  if (raw.startsWith('https://')) return raw.replace(/^https:\/\//, 'wss://') + '/realtime';
  if (raw.startsWith('http://')) return raw.replace(/^http:\/\//, 'ws://') + '/realtime';
  return DEFAULT_REALTIME_URL;
}

export function SpeechSettingsScreen({active}: {active: boolean}) {
  const {colors} = useTheme();
  const dialog = useDialog();
  const [state, setState] = useState<Snapshot>();
  const [status, setStatus] = useState('');
  const [activeCard, setActiveCard] = useState<'free' | 'natural' | 'realtime'>('free');
  const [natural, setNatural] = useState(defaults);
  const [realtime, setRealtime] = useState(defaults);
  const [reuseNaturalId, setReuseNaturalId] = useState<string | null>(null);
  const [reuseRealtimeId, setReuseRealtimeId] = useState<string | null>(null);
  const [naturalAdvanced, setNaturalAdvanced] = useState(false);
  const [realtimeAdvanced, setRealtimeAdvanced] = useState(false);
  const [offlineExpanded, setOfflineExpanded] = useState(false);
  const [customManifestOpen, setCustomManifestOpen] = useState(false);
  const [manifest, setManifest] = useState('');
  const [installing, setInstalling] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  async function refresh() {
    const next = JSON.parse(await api.snapshot()) as Snapshot;
    setState(next);
    return next;
  }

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
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') void read();
      else clearTimeout(timer);
    });
    return () => {
      live = false;
      clearTimeout(timer);
      sub.remove();
    };
  }, [active, trackingInstall]);

  useEffect(() => {
    if (!state || hydrated) return;
    setHydrated(true);
    const selectedProfile = state.profiles.find(p => p.id === state.selected);
    const naturalProfile = state.profiles.find(p => p.id === NATURAL_ID || (p.mode !== 'realtime' && p.id === state.selected));
    const realtimeProfile = state.profiles.find(p => p.id === REALTIME_ID || p.mode === 'realtime');
    const firstModel = state.reusableModels?.[0] ?? null;
    if (selectedProfile?.mode === 'realtime') setActiveCard('realtime');
    else if (selectedProfile) setActiveCard('natural');
    else setActiveCard('free');

    if (firstModel) {
      setReuseNaturalId(firstModel.id);
      setReuseRealtimeId(firstModel.id);
    }
    setNatural(old => ({
      ...old,
      voice: naturalProfile?.voice || old.voice,
      speed: String(naturalProfile?.speed ?? 1),
      base: naturalProfile?.speech ? naturalProfile.speech.replace(/\/audio\/speech$/, '') : inferSpeechBase(firstModel ?? undefined),
      speechModel: naturalProfile?.speechModel || old.speechModel,
      asrModel: naturalProfile?.asrModel || old.asrModel,
    }));
    setRealtime(old => ({
      ...old,
      voice: realtimeProfile?.voice || old.voice,
      realtime: realtimeProfile?.realtime || inferRealtimeEndpoint(firstModel ?? undefined),
      realtimeModel: realtimeProfile?.realtimeModel || old.realtimeModel,
    }));
  }, [state, hydrated]);

  useEffect(() => {
    if (active) return () => { api.endPreview(); };
  }, [active]);

  const reusableModels = useMemo(() => state?.reusableModels ?? [], [state?.reusableModels]);
  const selectedProfile = useMemo(
    () => state?.profiles.find(p => p.id === state.selected) ?? null,
    [state?.profiles, state?.selected],
  );
  const isFreeActive = !selectedProfile || state?.selected === 'system';
  const isNaturalActive = Boolean(selectedProfile && selectedProfile.mode !== 'realtime');
  const isRealtimeActive = Boolean(selectedProfile && selectedProfile.mode === 'realtime');

  async function perform(fn: () => Promise<unknown>, message = '') {
    try {
      const result = await fn();
      setStatus(typeof result === 'string' ? result : message);
      await refresh();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '操作未完成，请重试');
    }
  }

  function choose(id: string, name: string) {
    if (id === 'system') {
      void perform(() => api.select(id, false), '已切换为免费随开随打');
      return;
    }
    dialog('语音数据说明', '使用「' + name + '」时，朗读的文字会发往你选择的服务商。开启自动识别时，语音也会发往该服务商转写。随时可切回免费随开随打。', [
      {text: '取消', style: 'cancel'},
      {text: '同意并启用', onPress: () => { void perform(() => api.select(id, true), '已启用「' + name + '」'); }},
    ]);
  }

  function applyNaturalVoice() {
    const form = natural;
    const chosenModel = reusableModels.find(m => m.id === reuseNaturalId);
    const existing = state?.profiles.find(p => p.id === NATURAL_ID);
    const hasReusableOrSavedKey = Boolean(form.key.trim() || chosenModel || existing?.hasKey);
    if (!hasReusableOrSavedKey) {
      setNaturalAdvanced(true);
      setStatus('尚未检测到可复用的大模型密钥，请先配置模型或在「高级」中填写 API Key');
      return;
    }
    const base = (naturalAdvanced && form.base.trim() ? form.base.trim() : inferSpeechBase(chosenModel)).replace(/\/+$/, '');
    const payload = {
      id: NATURAL_ID,
      name: '拟人好听音色',
      mode: 'compatible',
      voice: form.voice || 'nova',
      speed: Number(form.speed) || 1,
      speechModel: form.speechModel.trim() || 'tts-1',
      asrModel: form.asrModel.trim() || 'whisper-1',
      speech: base + '/audio/speech',
      transcription: base + '/audio/transcriptions',
      realtime: '',
      realtimeModel: '',
    };
    dialog(
      '语音数据说明',
      '启用「拟人好听音色」后，朗读文本将发往你选择的服务商合成语音。随时可一键切回免费随开随打。',
      [
        {text: '取消', style: 'cancel'},
        {
          text: '同意并启用',
          onPress: () => {
            void perform(async () => {
              await api.saveAndSelect(
                JSON.stringify(payload),
                form.key.trim(),
                form.headers.trim(),
                form.key.trim() ? null : reuseNaturalId,
                true,
              );
              setNatural(old => old === form ? {...old, key: '', headers: ''} : old);
              return '已启用拟人好听音色，可立即轻点试听';
            });
          },
        },
      ],
    );
  }

  function applyRealtimeCall() {
    const form = realtime;
    const chosenModel = reusableModels.find(m => m.id === reuseRealtimeId);
    const existing = state?.profiles.find(p => p.id === REALTIME_ID);
    const hasReusableOrSavedKey = Boolean(form.key.trim() || chosenModel || existing?.hasKey);
    if (!hasReusableOrSavedKey) {
      setRealtimeAdvanced(true);
      setStatus('尚未检测到可复用的大模型密钥，请先配置模型或在「高级」中填写 API Key');
      return;
    }
    const realtimeUrl = (realtimeAdvanced && form.realtime.trim() ? form.realtime.trim() : inferRealtimeEndpoint(chosenModel)).trim();
    const payload = {
      id: REALTIME_ID,
      name: '低延迟实时通话',
      mode: 'realtime',
      voice: form.voice || 'nova',
      speed: 1,
      speechModel: 'tts-1',
      asrModel: 'whisper-1',
      speech: '',
      transcription: '',
      realtime: realtimeUrl,
      realtimeModel: form.realtimeModel.trim() || 'gpt-realtime',
    };
    dialog(
      '语音数据说明',
      '启用「低延迟实时通话」后，语音通话期间音频流将发往实时语音服务商。网络中断时会自动平滑降级回本机免费语音。',
      [
        {text: '取消', style: 'cancel'},
        {
          text: '同意并启用',
          onPress: () => {
            void perform(async () => {
              await api.saveAndSelect(
                JSON.stringify(payload),
                form.key.trim(),
                form.headers.trim(),
                form.key.trim() ? null : reuseRealtimeId,
                true,
              );
              setRealtime(old => old === form ? {...old, key: '', headers: ''} : old);
              return '已启用低延迟实时通话';
            });
          },
        },
      ],
    );
  }

  function install(local: boolean) {
    if (!state) return;
    setInstalling(true);
    setStatus(local ? '请选择本地离线中文语音包文件' : '正在下载离线中文语音包…');
    void perform(async () =>
      (await api.installPack(customManifestOpen ? manifest : state.preset, local))
        ? '离线中文语音包已安装'
        : '已取消安装',
    ).finally(() => setInstalling(false));
  }

  const button = (
    label: string,
    onPress: () => void,
    opts: {selected?: boolean; disabled?: boolean; tone?: 'primary' | 'secondary' | 'danger'; full?: boolean} = {},
  ) => {
    const {selected = false, disabled = false, tone = 'secondary', full = false} = opts;
    const bg =
      tone === 'primary'
        ? colors.brand
        : tone === 'danger'
          ? colors.dangerWash
          : selected
            ? colors.brandWash
            : colors.fillControl;
    const border = selected ? colors.brand : tone === 'primary' ? colors.brand : 'transparent';
    const ink = disabled
      ? colors.textFaint
      : tone === 'primary'
        ? colors.onBrand
        : tone === 'danger'
          ? colors.danger
          : selected
            ? colors.brand
            : colors.text;
    return (
      <OpticalCapsule
        key={label}
        height={40}
        kind={selected ? 'leading-icon' : 'text-only'}
        leadingGlyph={selected ? '✓' : undefined}
        label={label}
        fontSize={13.5}
        accessibilityRole="button"
        accessibilityLabel={label}
        feedback="button"
        accessibilityState={{selected, disabled}}
        disabled={disabled}
        onPress={onPress}
        style={[
          s.button,
          full ? s.buttonFull : null,
          {borderColor: border, backgroundColor: bg, opacity: disabled ? 0.48 : 1},
        ]}
        textStyle={[s.buttonText, {color: ink}]}
        glyphStyle={{color: ink, fontSize: 13.5}}
      />
    );
  };

  type UpdateForm = typeof setNatural;
  const field = (form: typeof defaults, setForm: UpdateForm, key: keyof typeof defaults, label: string, secret = false) => (
    <View key={key} style={s.fieldWrap}>
      <Text style={[s.fieldLabel, {color: colors.textSecondary}]}>{label}</Text>
      <ThemedTextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        secureTextEntry={secret}
        value={form[key]}
        onChangeText={value => setForm(old => ({...old, [key]: value}))}
        style={[s.input, {color: colors.text, borderColor: colors.borderStrong, backgroundColor: colors.bg}]}
      />
    </View>
  );

  const pack = state?.pack;
  const packRatio =
    pack && pack.total > 0 ? Math.min(100, Math.max(4, Math.round((pack.progress * 100) / pack.total))) : 18;
  const needOfflinePack = state ? !state.systemAsrAvailable || Boolean(pack?.installed) || Boolean(pack?.busy) : false;
  const showOfflineArea = needOfflinePack || offlineExpanded;

  const voicePillsView = (form: typeof defaults, setForm: UpdateForm) => (
    <View style={s.pillGroup}>
      <Text style={[s.subLabel, {color: colors.textSecondary}]}>选择喜欢的说话声</Text>
      <View style={s.row}>
        {VOICE_PILLS.map(item =>
          button(item.label, () => setForm(old => ({...old, voice: item.id})), {
            selected: form.voice === item.id,
          }),
        )}
      </View>
    </View>
  );

  const keyReusePicker = (form: typeof defaults, currentId: string | null, onPick: (id: string | null) => void) => (
    <View style={s.pillGroup}>
      <Text style={[s.subLabel, {color: colors.textSecondary}]}>
        {reusableModels.length > 0 ? '一键复用已配置的大模型密钥' : '密钥来源'}
      </Text>
      {reusableModels.length > 0 ? (
        <View style={s.row}>
          {reusableModels.map(m =>
            button(
              '复用「' + m.name + '」',
              () => onPick(m.id),
              {selected: currentId === m.id && !form.key.trim()},
            ),
          )}
        </View>
      ) : (
        <Text style={[s.hint, {color: colors.textTertiary}]}>
          还没有已保存的大模型密钥，可在模型设置先填好密钥，或在下方「高级」中单独填写。
        </Text>
      )}
    </View>
  );

  const cardStyle = (highlighted: boolean) => [
    s.card,
    {
      backgroundColor: colors.surfaceElevated,
      borderColor: highlighted ? colors.brand : colors.border,
      borderWidth: highlighted ? 1.5 : StyleSheet.hairlineWidth,
    },
  ];

  return (
    <View style={{flex: 1, backgroundColor: colors.bg}}>
      <Header title="语音与通话" />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
        {!!status && (
          <View style={[s.statusBanner, {backgroundColor: colors.brandWash, borderColor: colors.accentDim}]}>
            <Text accessibilityLiveRegion="polite" style={[s.statusText, {color: colors.brand}]}>
              {status}
            </Text>
          </View>
        )}

        {/* 卡 1：免费随开随打 */}
        <View style={cardStyle(isFreeActive)}>
          <MotionPressable
            accessibilityRole="button"
            accessibilityLabel="选择免费随开随打"
            accessibilityState={{selected: isFreeActive}}
            onPress={() => {
              setActiveCard('free');
              choose('system', '');
            }}
            style={s.cardHead}
          >
            <View style={[s.cardIcon, {backgroundColor: isFreeActive ? colors.brandWash : colors.fillControl}]}>
              <Text style={[s.cardIconText, {color: isFreeActive ? colors.brand : colors.textSecondary}]}>♪</Text>
            </View>
            <View style={s.cardHeadMain}>
              <View style={s.cardTitleRow}>
                <Text style={[s.title, {color: colors.text}]}>免费随开随打</Text>
                <View style={[s.badge, {backgroundColor: isFreeActive ? colors.brand : colors.fillControl}]}>
                  <Text style={[s.badgeText, {color: isFreeActive ? colors.onBrand : colors.textSecondary}]}>
                    {isFreeActive ? '使用中' : '默认免配'}
                  </Text>
                </View>
              </View>
              <Text style={[s.hint, {color: colors.textSecondary}]}>
                零配置开箱即用，直接用手机自带语音听写与播报，无需额外费用。
              </Text>
            </View>
          </MotionPressable>

          <View style={s.actionRow}>
            {!needOfflinePack &&
              button(offlineExpanded ? '收起离线语音包' : '离线中文语音包', () =>
                setOfflineExpanded(v => !v),
              )}
            {button('轻点试听', () => {
              setStatus('正在试听…');
              void perform(() => api.audition());
            })}
            {!isFreeActive && button('切换到免费模式', () => choose('system', ''), {tone: 'primary'})}
          </View>

          {showOfflineArea && (
            <View style={[s.subPanel, {backgroundColor: colors.bgRaised, borderColor: colors.border}]}>
              <View style={s.packHeader}>
                <Text style={[s.subTitle, {color: colors.text}]}>
                  {state?.systemAsrAvailable ? '离线中文语音包' : '检测到手机缺少系统语音识别'}
                </Text>
                <View style={[s.badge, {backgroundColor: pack?.installed ? colors.successWash : colors.fillControl}]}>
                  <Text style={[s.badgeText, {color: pack?.installed ? colors.success : colors.textSecondary}]}>
                    {pack?.installed ? '已安装 · ' + size(pack.bytes) : '未安装'}
                  </Text>
                </View>
              </View>
              <Text style={[s.hint, {color: colors.textSecondary}]}>
                下载约 42 MiB 离线中文语音包，无网也能顺畅语音输入与通话。
              </Text>
              {pack?.busy || installing ? (
                <View style={s.progressWrap}>
                  <Text style={[s.hint, {color: colors.text, fontVariant: ['tabular-nums']}]}>
                    正在下载：{size(pack?.progress || 0)} / {size(pack?.total || 0)}
                  </Text>
                  <View style={[s.track, {backgroundColor: colors.fillControl}]}>
                    <View style={[s.fill, {width: `${packRatio}%`, backgroundColor: colors.brand}]} />
                  </View>
                  {button('取消下载', () => api.cancelPack(), {tone: 'danger'})}
                </View>
              ) : (
                <View style={s.actionRow}>
                  {!!pack?.installed &&
                    button(
                      '卸载',
                      () =>
                        dialog('卸载离线中文语音包？', '将释放 ' + size(pack.bytes) + ' 空间。', [
                          {text: '保留', style: 'cancel'},
                          {
                            text: '卸载',
                            style: 'destructive',
                            onPress: () => {
                              void perform(() => api.uninstall(), '已卸载离线中文语音包');
                            },
                          },
                        ]),
                      {tone: 'danger'},
                    )}
                  {button('本地导入', () => install(true))}
                  {button('下载离线中文语音包', () => install(false), {tone: 'primary'})}
                </View>
              )}
              <SlideSegmented
                compact
                options={ROUTE_OPTIONS}
                value={state?.policy ?? 'auto'}
                onChange={k => {
                  void perform(() => api.policy(k));
                }}
                accessibilityLabel="语音识别策略"
              />
              <MotionPressable
                accessibilityRole="button"
                accessibilityLabel={customManifestOpen ? '收起离线包高级选项' : '展开离线包高级选项'}
                onPress={() => setCustomManifestOpen(v => !v)}
                style={s.advToggle}
              >
                <OpticalCapsule
                  height={32}
                  kind="trailing-icon"
                  trailingGlyph={customManifestOpen ? '▾' : '▸'}
                  label="高级"
                  fontSize={12.5}
                  style={{backgroundColor: colors.fillControl}}
                  textStyle={{color: colors.brand, fontWeight: '600'}}
                  glyphStyle={{color: colors.brand}}
                />
              </MotionPressable>
              {customManifestOpen && (
                <ThemedTextInput
                  accessibilityLabel="语音包清单"
                  placeholder="自定义离线包清单地址"
                  placeholderTextColor={colors.textFaint}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={manifest}
                  onChangeText={setManifest}
                  style={[s.input, {color: colors.text, borderColor: colors.borderStrong, backgroundColor: colors.bg}]}
                />
              )}
            </View>
          )}
        </View>

        {/* 卡 2：拟人好听音色 */}
        <View style={cardStyle(isNaturalActive)}>
          <MotionPressable
            accessibilityRole="button"
            accessibilityLabel="展开拟人好听音色设置"
            accessibilityState={{expanded: activeCard === 'natural' || isNaturalActive}}
            onPress={() => setActiveCard('natural')}
            style={s.cardHead}
          >
            <View style={[s.cardIcon, {backgroundColor: isNaturalActive ? colors.brandWash : colors.fillControl}]}>
              <Text style={[s.cardIconText, {color: isNaturalActive ? colors.brand : colors.textSecondary}]}>✦</Text>
            </View>
            <View style={s.cardHeadMain}>
              <View style={s.cardTitleRow}>
                <Text style={[s.title, {color: colors.text}]}>拟人好听音色</Text>
                <View style={[s.badge, {backgroundColor: isNaturalActive ? colors.brand : colors.fillControl}]}>
                  <Text style={[s.badgeText, {color: isNaturalActive ? colors.onBrand : colors.textSecondary}]}>
                    {isNaturalActive ? '使用中' : '自然人声'}
                  </Text>
                </View>
              </View>
              <Text style={[s.hint, {color: colors.textSecondary}]}>
                更自然温暖的拟人说话声，一键复用已配好的大模型密钥即可启用。
              </Text>
            </View>
          </MotionPressable>

          {(activeCard === 'natural' || isNaturalActive) && (
            <View style={[s.cardBody, {borderTopColor: colors.border}]}>
              {keyReusePicker(natural, reuseNaturalId, setReuseNaturalId)}
              {voicePillsView(natural, setNatural)}
              <View style={s.actionRow}>
                {isNaturalActive &&
                  button('试听当前音色', () => {
                    setStatus('正在试听…');
                    void perform(() => api.audition());
                  })}
                {button(isNaturalActive ? '保存并应用音色' : '启用拟人音色', applyNaturalVoice, {
                  tone: 'primary',
                })}
              </View>
              <MotionPressable
                accessibilityRole="button"
                accessibilityLabel={naturalAdvanced ? '收起拟人音色高级参数' : '展开拟人音色高级参数'}
                accessibilityState={{expanded: naturalAdvanced}}
                onPress={() => setNaturalAdvanced(v => !v)}
                style={s.advToggle}
              >
                <OpticalCapsule
                  height={32}
                  kind="trailing-icon"
                  trailingGlyph={naturalAdvanced ? '▾' : '▸'}
                  label="高级"
                  fontSize={12.5}
                  style={{backgroundColor: colors.fillControl}}
                  textStyle={{color: colors.brand, fontWeight: '600'}}
                  glyphStyle={{color: colors.brand}}
                />
                <Text style={[s.advHint, {color: colors.textTertiary}]}>自定义中转地址 · 单独密钥 · 语速</Text>
              </MotionPressable>
              {naturalAdvanced && (
                <View style={[s.subPanel, {backgroundColor: colors.bgRaised, borderColor: colors.border}]}>
                  {field(natural, setNatural, 'base', '服务地址（选填）')}
                  {field(natural, setNatural, 'speed', '语速（0.25–4）')}
                  {field(natural, setNatural, 'speechModel', '朗读模型')}
                  {field(natural, setNatural, 'asrModel', '转写模型')}
                  {field(natural, setNatural, 'key', 'API Key', true)}
                  {field(natural, setNatural, 'headers', '自定义请求头（可选）', true)}
                </View>
              )}
            </View>
          )}
        </View>

        {/* 卡 3：低延迟实时通话 */}
        <View style={cardStyle(isRealtimeActive)}>
          <MotionPressable
            accessibilityRole="button"
            accessibilityLabel="展开低延迟实时通话设置"
            accessibilityState={{expanded: activeCard === 'realtime' || isRealtimeActive}}
            onPress={() => setActiveCard('realtime')}
            style={s.cardHead}
          >
            <View style={[s.cardIcon, {backgroundColor: isRealtimeActive ? colors.brandWash : colors.fillControl}]}>
              <Text style={[s.cardIconText, {color: isRealtimeActive ? colors.brand : colors.textSecondary}]}>◉</Text>
            </View>
            <View style={s.cardHeadMain}>
              <View style={s.cardTitleRow}>
                <Text style={[s.title, {color: colors.text}]}>低延迟实时通话</Text>
                <View style={[s.badge, {backgroundColor: isRealtimeActive ? colors.brand : colors.fillControl}]}>
                  <Text style={[s.badgeText, {color: isRealtimeActive ? colors.onBrand : colors.textSecondary}]}>
                    {isRealtimeActive ? '使用中' : '随时打断'}
                  </Text>
                </View>
              </View>
              <Text style={[s.hint, {color: colors.textSecondary}]}>
                全双工语音直连，像打电话一样低延迟对讲、开口即可随时打断。
              </Text>
            </View>
          </MotionPressable>

          {(activeCard === 'realtime' || isRealtimeActive) && (
            <View style={[s.cardBody, {borderTopColor: colors.border}]}>
              {keyReusePicker(realtime, reuseRealtimeId, setReuseRealtimeId)}
              {voicePillsView(realtime, setRealtime)}
              <View style={s.actionRow}>
                {button(isRealtimeActive ? '更新实时通话配置' : '启用低延迟实时通话', applyRealtimeCall, {
                  tone: 'primary',
                })}
              </View>
              <MotionPressable
                accessibilityRole="button"
                accessibilityLabel={realtimeAdvanced ? '收起实时通话高级参数' : '展开实时通话高级参数'}
                accessibilityState={{expanded: realtimeAdvanced}}
                onPress={() => setRealtimeAdvanced(v => !v)}
                style={s.advToggle}
              >
                <OpticalCapsule
                  height={32}
                  kind="trailing-icon"
                  trailingGlyph={realtimeAdvanced ? '▾' : '▸'}
                  label="高级"
                  fontSize={12.5}
                  style={{backgroundColor: colors.fillControl}}
                  textStyle={{color: colors.brand, fontWeight: '600'}}
                  glyphStyle={{color: colors.brand}}
                />
                <Text style={[s.advHint, {color: colors.textTertiary}]}>自定义中转站参数与请求头</Text>
              </MotionPressable>
              {realtimeAdvanced && (
                <View style={[s.subPanel, {backgroundColor: colors.bgRaised, borderColor: colors.border}]}>
                  {field(realtime, setRealtime, 'realtime', '实时连接地址')}
                  {field(realtime, setRealtime, 'realtimeModel', '实时语音模型')}
                  {field(realtime, setRealtime, 'key', '独立 API Key（留空则复用已选密钥）', true)}
                  {field(realtime, setRealtime, 'headers', '自定义请求头（可选）', true)}
                </View>
              )}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  content: {padding: HIG_INSET_MARGIN, gap: 14, paddingBottom: 56},
  statusBanner: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  statusText: {fontSize: 13.5, fontWeight: '600', lineHeight: 20},
  card: {
    borderRadius: HIG_GROUP_RADIUS,
    padding: 16,
    gap: 12,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  cardIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  cardIconText: {fontSize: 18, fontWeight: '700'},
  cardHeadMain: {flex: 1, gap: 4},
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: typography.heading,
  subTitle: {fontSize: 14, fontWeight: '700'},
  subLabel: {fontSize: 12.5, fontWeight: '600'},
  hint: {fontSize: 13, lineHeight: 19},
  badge: {
    ...capsuleContainerStyle({height: 24, kind: 'text-only', fontSize: 11.5}),
  },
  badgeText: {
    ...capsuleTextStyle(11.5),
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  cardBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    gap: 12,
  },
  pillGroup: {gap: 8},
  subPanel: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 10,
  },
  fieldWrap: {gap: 4},
  fieldLabel: {fontSize: 12, fontWeight: '600'},
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  actionRow: {...HIG_ACTION_ROW},
  button: {
    minHeight: 44,
    minWidth: 44,
    borderWidth: StyleSheet.hairlineWidth,
    alignSelf: 'flex-start',
  },
  buttonFull: {width: '100%', alignSelf: 'stretch'},
  buttonText: {...capsuleTextStyle(13.5), fontWeight: '600'},
  advToggle: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  advText: {fontSize: 13, fontWeight: '600'},
  advHint: {fontSize: 12, flexShrink: 1},
  input: {
    minHeight: 46,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
  },
  packHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  progressWrap: {gap: 8},
  track: {height: 6, borderRadius: 3, overflow: 'hidden'},
  fill: {height: 6, borderRadius: 3},
});
