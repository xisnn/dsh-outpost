/**
 * Rurea 模型与设置中心：服务商预设、API Key（Android Keystore 加密）、
 * 实时连通测试、手机操控能力就绪清单与 CDS 外观切换。
 *
 * Key 只以 Android Keystore 加密后的形式落盘；保存后 bridge 绝不把原文返回给 JS。
 * 这里仅在用户主动点击「测试连接」时发起一次只读探测请求。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AppState,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { AgentRecoveryCard } from '../components/AgentRecoveryCard';
import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { SlideSegmented } from '../components/SlideSegmented';
import { SectionLabel } from '../components/ui';
import { useTheme } from '../design/theme';
import { type ThemeMode } from '../design/tokens';
import { useNav } from '../nav/NavHost';
import {
  agentClient,
  PROTOCOL_DEFAULT_BASE,
  PROTOCOL_LABELS,
  type AgentConnectionTestResult,
  type AgentModelSettings,
  type AgentProtocol,
  type PhoneCapabilities,
} from '../core/agent';
import { classifyAgentFailure } from '../core/agentRecovery';
import {
  detectProviderPreset,
  MODEL_PROVIDER_PRESETS,
  type ModelProviderPreset,
} from '../core/agentUi';

const PROTOCOLS: AgentProtocol[] = [
  'OPENAI_COMPAT',
  'OPENAI_RESPONSES',
  'ANTHROPIC',
  'GEMINI',
];

const SHORT_LABEL: Record<AgentProtocol, string> = {
  OPENAI_COMPAT: '兼容',
  OPENAI_RESPONSES: 'Responses',
  ANTHROPIC: 'Claude',
  GEMINI: 'Gemini',
};

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: 'warm', label: '暖白' },
  { value: 'light', label: '纯白' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
];

function cloudBaseUrlAllowed(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:') return true;
    return (
      parsed.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

export function AgentSettingsScreen({ showDshEntry = false }: { showDshEntry?: boolean }) {
  const tv = useTheme();
  const nav = useNav();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [protocol, setProtocol] = useState<AgentProtocol>('OPENAI_COMPAT');
  const [baseUrl, setBaseUrl] = useState(PROTOCOL_DEFAULT_BASE.OPENAI_COMPAT);
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showDraftKey, setShowDraftKey] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<AgentConnectionTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [phone, setPhone] = useState<PhoneCapabilities | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const settings = await agentClient.getModelSettings();
      setProtocol(settings.protocol);
      setBaseUrl(settings.baseUrl || PROTOCOL_DEFAULT_BASE[settings.protocol]);
      setModel(settings.model);
      setHasKey(settings.hasKey);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  const loadPhone = useCallback(async () => {
    try {
      setPhone(await agentClient.getPhoneCapabilities());
      setPhoneError(null);
    } catch (failure) {
      setPhoneError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  useEffect(() => {
    void load();
    void loadPhone();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void loadPhone();
    });
    return () => sub.remove();
  }, [load, loadPhone]);

  const activePresetId = useMemo(
    () => detectProviderPreset(protocol, baseUrl),
    [protocol, baseUrl],
  );
  const activePreset = useMemo(
    () =>
      MODEL_PROVIDER_PRESETS.find((item) => item.id === activePresetId) ??
      MODEL_PROVIDER_PRESETS[MODEL_PROVIDER_PRESETS.length - 1],
    [activePresetId],
  );

  const selectPreset = useCallback(
    (preset: ModelProviderPreset) => {
      setSaved(false);
      setProbeResult(null);
      setError(null);
      if (preset.id === 'custom') {
        return;
      }
      const oldPresetModelMatch = MODEL_PROVIDER_PRESETS.some(
        (item) => item.models.includes(model.trim()) || item.defaultModel === model.trim(),
      );
      setProtocol(preset.protocol);
      setBaseUrl(preset.baseUrl);
      if (!model.trim() || oldPresetModelMatch) {
        setModel(preset.defaultModel);
      }
    },
    [model],
  );

  const chooseProtocol = useCallback(
    (next: AgentProtocol) => {
      if (baseUrl.trim() === '' || baseUrl === PROTOCOL_DEFAULT_BASE[protocol]) {
        setBaseUrl(PROTOCOL_DEFAULT_BASE[next]);
      }
      setProtocol(next);
      setSaved(false);
      setProbeResult(null);
    },
    [baseUrl, protocol],
  );

  const openAccessibility = useCallback(() => {
    void agentClient.openAccessibilitySettings().catch((failure) => {
      setPhoneError(String((failure as Error)?.message ?? failure));
    });
  }, []);

  const openOverlay = useCallback(() => {
    void agentClient.openOverlaySettings().catch((failure) => {
      setPhoneError(String((failure as Error)?.message ?? failure));
    });
  }, []);

  const save = useCallback(async () => {
    const url = baseUrl.trim();
    const name = model.trim();
    if (!cloudBaseUrlAllowed(url)) {
      setError('Base URL 必须使用 HTTPS；只有 localhost / 127.0.0.1 可用 HTTP 做本地测试');
      return;
    }
    if (!name) {
      setError('请填写模型名');
      return;
    }
    if (!hasKey && !apiKey.trim()) {
      setError('请填写 API Key');
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const settings: AgentModelSettings = await agentClient.saveModelSettings(
        protocol,
        url,
        name,
        apiKey.trim() || null,
      );
      setHasKey(settings.hasKey);
      setApiKey('');
      setShowDraftKey(false);
      if (hasKey && !apiKey.trim() && !settings.hasKey) {
        setError('服务商地址已变更，原 API Key 已清除；请重新填写后再运行云端任务');
        setSaved(false);
      } else {
        setSaved(true);
      }
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, [apiKey, baseUrl, hasKey, model, protocol]);

  const testConnection = useCallback(async () => {
    const url = baseUrl.trim();
    const name = model.trim();
    if (!cloudBaseUrlAllowed(url)) {
      setError('Base URL 必须使用 HTTPS；只有 localhost / 127.0.0.1 可用 HTTP 做本地测试');
      return;
    }
    if (!name) {
      setError('请先填写模型名后再测试连接');
      return;
    }
    setProbing(true);
    setError(null);
    setProbeResult(null);
    try {
      const result = await agentClient.testModelConnection(
        protocol,
        url,
        name,
        apiKey.trim() || null,
      );
      setProbeResult(result);
    } catch (failure) {
      setProbeResult({
        ok: false,
        latencyMs: 0,
        errorCode: 'probe-error',
        message: String((failure as Error)?.message ?? failure),
      });
    } finally {
      setProbing(false);
    }
  }, [apiKey, baseUrl, model, protocol]);

  const probeFailurePlan = useMemo(() => {
    if (!probeResult || probeResult.ok) return null;
    return classifyAgentFailure({
      raw: probeResult.message ?? probeResult.errorCode ?? '连接测试失败',
      code: probeResult.errorCode ?? null,
      source: 'action',
      goal: null,
    });
  }, [probeResult]);

  const clear = useCallback(async () => {
    setBusy(true);
    setError(null);
    setProbeResult(null);
    try {
      await agentClient.clearModelSettings();
      setProtocol('OPENAI_COMPAT');
      setBaseUrl(PROTOCOL_DEFAULT_BASE.OPENAI_COMPAT);
      setModel('');
      setApiKey('');
      setShowDraftKey(false);
      setHasKey(false);
      setSaved(false);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const confirmClear = useCallback(() => {
    Alert.alert(
      '清除模型设置？',
      '本机 Keystore 中的 API Key 也会删除；下次运行云端任务前需要重新填写。',
      [
        { text: '取消', style: 'cancel' },
        { text: '清除', style: 'destructive', onPress: () => void clear() },
      ],
    );
  }, [clear]);

  const configured = hasKey && model.trim().length > 0;

  return (
    <View style={styles.root}>
      <Header title="模型与设置" subtitle="Rurea" />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.noticeBox}>
          <View style={styles.noticeDot} />
          <Text style={styles.notice}>
            API Key 仅加密保存在 Android Keystore，保存后永不回显到界面。仅在你发起对话或主动点击「测试连接」时才会请求模型服务商。
          </Text>
        </View>

        <SectionLabel text="快速选择服务商" />
        <View style={styles.card}>
          <View style={styles.presetGrid}>
            {MODEL_PROVIDER_PRESETS.map((preset) => {
              const selected = activePresetId === preset.id;
              return (
                <Pressable
                  key={preset.id}
                  onPress={() => selectPreset(preset)}
                  accessibilityRole="button"
                  accessibilityLabel={`选择服务商 ${preset.name}`}
                  accessibilityState={{ selected }}
                  style={[styles.presetChip, selected ? styles.presetChipActive : null]}
                >
                  <Text style={[styles.presetName, selected ? styles.presetNameActive : null]}>
                    {preset.name}
                  </Text>
                  <Text style={[styles.presetBadge, selected ? styles.presetBadgeActive : null]}>
                    {preset.badge}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.hint}>{activePreset.description}</Text>
        </View>

        <SectionLabel text="接口协议与模型" />
        <View style={styles.card}>
          <SlideSegmented<AgentProtocol>
            compact
            options={PROTOCOLS.map((value) => ({ value, label: SHORT_LABEL[value] }))}
            value={protocol}
            onChange={chooseProtocol}
            accessibilityLabel="云端模型接口协议"
          />
          <Text style={styles.hint}>{PROTOCOL_LABELS[protocol]}</Text>

          <Text style={styles.label}>Base URL</Text>
          <TextInput
            style={styles.input}
            value={baseUrl}
            onChangeText={(value) => {
              setBaseUrl(value);
              setSaved(false);
              setProbeResult(null);
            }}
            placeholder={PROTOCOL_DEFAULT_BASE[protocol]}
            placeholderTextColor={tv.colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            accessibilityLabel="模型服务地址"
          />

          <Text style={styles.label}>模型名</Text>
          <TextInput
            style={styles.input}
            value={model}
            onChangeText={(value) => {
              setModel(value);
              setSaved(false);
              setProbeResult(null);
            }}
            placeholder={activePreset.defaultModel || '例如 deepseek-chat'}
            placeholderTextColor={tv.colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="模型名"
          />

          {activePreset.models.length > 0 ? (
            <View style={styles.modelSuggestions}>
              {activePreset.models.map((candidate) => {
                const picked = model.trim() === candidate;
                return (
                  <Pressable
                    key={candidate}
                    onPress={() => {
                      setModel(candidate);
                      setSaved(false);
                      setProbeResult(null);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`使用推荐模型 ${candidate}`}
                    style={[styles.modelChip, picked ? styles.modelChipActive : null]}
                  >
                    <Text style={[styles.modelChipText, picked ? styles.modelChipTextActive : null]}>
                      {candidate}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>

        <SectionLabel text="API Key 凭据" />
        <View style={styles.card}>
          <View style={styles.keyRow}>
            <Text style={styles.label}>API Key</Text>
            <View style={styles.keyStatusWrap}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: hasKey ? tv.colors.success : tv.colors.textFaint },
                ]}
              />
              <Text style={[styles.keyState, hasKey ? styles.keySaved : null]}>
                {hasKey ? '已加密保存在本机 Keystore' : '未保存'}
              </Text>
            </View>
          </View>
          <View style={styles.keyInputWrap}>
            <TextInput
              style={styles.keyInput}
              value={apiKey}
              onChangeText={(value) => {
                setApiKey(value);
                setSaved(false);
                setProbeResult(null);
              }}
              placeholder={hasKey ? '留空沿用已保存 Key；输入新 Key 则覆盖' : activePreset.keyPlaceholder}
              placeholderTextColor={tv.colors.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry={!showDraftKey}
              accessibilityLabel="模型 API Key"
            />
            {apiKey.length > 0 ? (
              <Pressable
                onPress={() => setShowDraftKey((prev) => !prev)}
                accessibilityRole="button"
                accessibilityLabel={showDraftKey ? '隐藏输入中的 API Key' : '显示输入中的 API Key'}
                style={styles.eyeBtn}
              >
                <Text style={styles.eyeText}>{showDraftKey ? '隐藏' : '显示'}</Text>
              </Pressable>
            ) : null}
          </View>
          <Text style={styles.hint}>
            只用于向你指定的模型端点发起请求；不会写入运行日志、任务历史或备份文件。
          </Text>
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}
        {saved ? <Text style={styles.saved}>✓ 设置已保存，返回主页即可开始对话。</Text> : null}

        {probeResult?.ok ? (
          <View style={styles.probeOkCard}>
            <Text style={styles.probeOkTitle}>✓ 连接正常 · {probeResult.latencyMs} ms</Text>
            {probeResult.replyPreview ? (
              <Text style={styles.probeOkPreview} numberOfLines={2}>
                模型返回：{probeResult.replyPreview}
              </Text>
            ) : null}
          </View>
        ) : null}

        {probeFailurePlan ? (
          <View style={styles.probeFailWrap}>
            <AgentRecoveryCard
              plan={probeFailurePlan}
              compact
              onAction={(id) => {
                if (id === 'dismiss') setProbeResult(null);
                else if (id === 'retry_goal' || id === 'refresh_snapshot') void testConnection();
              }}
            />
          </View>
        ) : null}

        <View style={styles.actions}>
          <Pressable
            onPress={() => void save()}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="保存模型设置"
            accessibilityState={{ disabled: busy }}
            style={[styles.primaryBtn, busy ? styles.muted : null]}
          >
            <Text style={styles.primaryText}>{busy ? '保存中…' : '保存设置'}</Text>
          </Pressable>
          <Pressable
            onPress={() => void testConnection()}
            disabled={probing || busy}
            accessibilityRole="button"
            accessibilityLabel="测试模型连接"
            accessibilityState={{ disabled: probing || busy }}
            style={[styles.secondaryBtn, probing || busy ? styles.muted : null]}
          >
            <Text style={styles.secondaryText}>{probing ? '测试中…' : '测试连接'}</Text>
          </Pressable>
          <Pressable
            onPress={confirmClear}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="清除模型设置"
            style={[styles.dangerBtn, busy ? styles.muted : null]}
          >
            <Text style={styles.dangerText}>清除</Text>
          </Pressable>
        </View>

        <SectionLabel text="外观主题" />
        <View style={styles.card}>
          <SlideSegmented<ThemeMode>
            options={THEME_OPTIONS}
            value={tv.mode}
            onChange={(next) => tv.setMode(next)}
            accessibilityLabel="选择应用外观主题"
          />
          <Text style={styles.hint}>暖白采用 CDS 纸张底色，长时间查看执行过程更柔和。</Text>
        </View>

        <SectionLabel text="电脑协同（MCP 节点）" />
        <View style={styles.card}>
          <View style={styles.capRow}>
            <View style={styles.capMain}>
              <Text style={styles.capTitle}>远端电脑与标准 MCP 工具</Text>
              <Text style={styles.capSub}>
                按需挂载局域网、Tailscale 或 HTTPS 的电脑 MCP 节点；写操作仍逐次审批。
              </Text>
            </View>
            <Pressable
              onPress={() => nav.push('AgentNodes')}
              accessibilityRole="button"
              accessibilityLabel="打开电脑节点与 MCP 管理"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>管理节点</Text>
            </Pressable>
          </View>
        </View>

        <SectionLabel text="手机操控能力" />
        <View style={styles.card}>
          <View style={styles.capRow}>
            <View style={styles.capMain}>
              <View style={styles.keyStatusWrap}>
                <View
                  style={[
                    styles.statusDot,
                    {
                      backgroundColor: phone?.accessibilityConnected
                        ? tv.colors.success
                        : phone?.accessibilityEnabled
                          ? tv.colors.warning
                          : tv.colors.textFaint,
                    },
                  ]}
                />
                <Text style={styles.capTitle}>无障碍服务</Text>
              </View>
              <Text style={styles.capSub}>
                {phone
                  ? !phone.supported
                    ? '当前 Android 版本不支持'
                    : phone.accessibilityConnected
                      ? '已连接 · 可读取屏幕并在你确认后执行手势'
                      : phone.accessibilityEnabled
                        ? '已在系统设置开启，等待连接'
                        : '未开启 · 仅影响操作其他 App，纯对话可用'
                  : '检测中…'}
              </Text>
            </View>
            <Pressable
              onPress={openAccessibility}
              accessibilityRole="button"
              accessibilityLabel="打开无障碍设置"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>设置</Text>
            </Pressable>
          </View>

          <View style={[styles.capRow, styles.capRowSep]}>
            <View style={styles.capMain}>
              <View style={styles.keyStatusWrap}>
                <View
                  style={[
                    styles.statusDot,
                    {
                      backgroundColor: phone?.overlayAllowed
                        ? tv.colors.success
                        : tv.colors.textFaint,
                    },
                  ]}
                />
                <Text style={styles.capTitle}>悬浮控制条</Text>
              </View>
              <Text style={styles.capSub}>
                {phone?.overlayAllowed
                  ? '已授权 · 运行时可跨应用暂停、停止或审批'
                  : '未授权 · 仅在 Rurea 内审批操作'}
                {phone?.screenLocked ? ' · 当前已锁屏' : ''}
              </Text>
            </View>
            <Pressable
              onPress={openOverlay}
              accessibilityRole="button"
              accessibilityLabel="打开悬浮条设置"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>授权</Text>
            </Pressable>
          </View>

          <View style={[styles.capRow, styles.capRowSep]}>
            <View style={styles.capMain}>
              <Text style={styles.capTitle}>后台虚拟屏（Shizuku 实验）</Text>
              <Text style={styles.capSub}>
                让目标应用在独立副屏运行，不打断主屏操作
              </Text>
            </View>
            <Pressable
              onPress={() => nav.push('BackgroundDisplay')}
              accessibilityRole="button"
              accessibilityLabel="打开后台屏实验"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>查看</Text>
            </Pressable>
          </View>

          {phoneError ? <Text style={styles.inlineError}>{phoneError}</Text> : null}

          <View style={styles.refreshRow}>
            <Pressable
              onPress={() => void loadPhone()}
              accessibilityRole="button"
              accessibilityLabel="刷新手机能力"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>刷新能力状态</Text>
            </Pressable>
          </View>
        </View>

        {showDshEntry ? (
          <>
            <SectionLabel text="其它入口" />
            <View style={styles.card}>
              <Text style={styles.capTitle}>dsh 客户端（旧版）</Text>
              <Text style={styles.hint}>
                Rurea 以本机手机管家为主。需要连接旧版 dsh 电脑工作区时从这里进入。
              </Text>
              <View style={styles.refreshRow}>
                <Pressable
                  onPress={() => nav.push('DshClient')}
                  accessibilityRole="button"
                  accessibilityLabel="打开 dsh 客户端"
                  style={styles.softCardBtn}
                >
                  <Text style={styles.softCardBtnText}>打开 dsh 客户端</Text>
                </Pressable>
              </View>
            </View>
          </>
        ) : null}

        <Text style={styles.footnote}>
          当前状态：{configured ? `已配置（${model.trim()}），可运行云端任务` : '尚未完成模型与 Key 配置'}。
        </Text>
      </ScrollView>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    content: { paddingBottom: tv.space.xxxl },
    noticeBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.brandWash,
    },
    noticeDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: C.brand,
      marginTop: 6,
    },
    notice: {
      flex: 1,
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.55,
    },
    card: {
      marginHorizontal: tv.layout.screenPadding,
      padding: tv.space.md,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    presetGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    presetChip: {
      paddingHorizontal: 11,
      paddingVertical: 8,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      minWidth: '30%',
    },
    presetChipActive: {
      backgroundColor: C.brandWash,
    },
    presetName: {
      color: C.text,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
    },
    presetNameActive: {
      color: C.brand,
    },
    presetBadge: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      marginTop: 2,
    },
    presetBadgeActive: {
      color: C.brandHover,
    },
    label: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontWeight: '600',
      letterSpacing: 0.5,
      marginTop: tv.space.md,
      marginBottom: 6,
    },
    input: {
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.sm,
      color: C.text,
      fontSize: tv.type.sm,
      paddingHorizontal: tv.space.md,
      paddingVertical: Platform.OS === 'ios' ? 11 : 9,
    },
    modelSuggestions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: tv.space.sm + 2,
    },
    modelChip: {
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    modelChipActive: {
      backgroundColor: C.accentWash,
    },
    modelChipText: {
      color: C.textSecondary,
      fontSize: tv.type.micro + 0.5,
      fontFamily: 'monospace',
    },
    modelChipTextActive: {
      color: C.accentBright,
      fontWeight: '600',
    },
    keyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    keyStatusWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    statusDot: { width: 6, height: 6, borderRadius: 3 },
    keyState: { color: C.textTertiary, fontSize: tv.type.micro },
    keySaved: { color: C.success, fontWeight: '600' },
    keyInputWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.sm,
    },
    keyInput: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.sm,
      paddingHorizontal: tv.space.md,
      paddingVertical: Platform.OS === 'ios' ? 11 : 9,
    },
    eyeBtn: {
      paddingHorizontal: 12,
      minHeight: 40,
      justifyContent: 'center',
    },
    eyeText: { color: C.accentBright, fontSize: tv.type.xs, fontWeight: '600' },
    hint: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginTop: tv.space.sm,
    },
    error: {
      color: C.danger,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
    },
    inlineError: {
      color: C.danger,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginTop: tv.space.sm,
    },
    saved: {
      color: C.success,
      fontSize: tv.type.xs,
      fontWeight: '600',
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
    },
    probeOkCard: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.successWash,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.success,
    },
    probeOkTitle: {
      color: C.success,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    probeOkPreview: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      marginTop: 4,
    },
    probeFailWrap: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.sm,
    },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.lg,
    },
    primaryBtn: {
      minHeight: 44,
      paddingHorizontal: 18,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600' },
    secondaryBtn: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: { color: C.text, fontSize: tv.type.sm, fontWeight: '500' },
    dangerBtn: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.md,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dangerText: { color: C.danger, fontSize: tv.type.sm, fontWeight: '500' },
    capRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      paddingVertical: 4,
    },
    capRowSep: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      marginTop: tv.space.sm,
      paddingTop: tv.space.sm + 2,
    },
    capMain: { flex: 1 },
    capTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    capSub: { color: C.textTertiary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.45, marginTop: 3 },
    softCardBtn: {
      minHeight: 36,
      paddingHorizontal: 12,
      borderRadius: tv.radius.sm,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    softCardBtnText: { color: C.text, fontSize: tv.type.xs, fontWeight: '500' },
    refreshRow: { flexDirection: 'row', marginTop: tv.space.md },
    muted: { opacity: 0.55 },
    footnote: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.lg,
    },
  });
}
