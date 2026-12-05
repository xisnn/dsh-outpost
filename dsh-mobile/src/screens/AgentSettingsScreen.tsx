import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import { switchColors } from '../design/switchColors';
/**
 * Rurea 模型与设置中心：服务商预设、API Key（Android Keystore 加密）、
 * 实时连通测试、手机操控能力就绪清单与 CDS 外观切换。
 *
 * Key 只以 Android Keystore 加密后的形式落盘；保存后 bridge 绝不把原文返回给 JS。
 * 这里仅在用户主动点击「测试连接」时发起一次只读探测请求。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import { AgentHealthChecklistCard } from '../components/AgentHealthChecklistCard';
import { LocalConfigurationPanel } from '../components/LocalConfigurationPanel';
import { ToolPackPanel } from '../components/ToolPackPanel';
import { BrandSettingsPanel } from '../components/BrandSettingsPanel';
import { AgentScreenOffNotice } from '../components/AgentScreenOffNotice';
import { PhoneDataPermissions } from '../components/PhoneDataPermissions';
import { SoulPersonaEditor } from '../components/SoulPersonaEditor';
import { BackgroundDisplayScreen } from './BackgroundDisplayScreen';
import { settingsGroups, settingsHealth, type SettingsPage } from '../core/settingsHealth';
import { AssistantSettings } from '../components/AssistantSettings';
import { AppAccessPanel } from '../components/AppAccessPanel';
import { AgentRecoveryCard } from '../components/AgentRecoveryCard';
import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import {
  haptic,
  loadHapticIntensity,
  loadHapticPreference,
  setHapticEnabled,
  setHapticIntensity,
  type HapticIntensity,
} from '../design/haptics';
import { SlideSegmented } from '../components/SlideSegmented';
import { SectionLabel } from '../components/ui';
import { useDisplayName } from '../core/useBrand';
import { useTheme } from '../design/theme';
import { type ThemeMode } from '../design/tokens';
import { useNav } from '../nav/NavHost';
import {
  agentClient,
  PROTOCOL_DEFAULT_BASE,
  PROTOCOL_LABELS,
  type AgentApprovalMode,
  type AgentConnectionTestResult,
  type AgentModelProfile,
  type AgentModelProfilesState,
  type AgentModelSettings,
  type AgentProtocol,
  type AgentThinkingEffort,
  type AgentWebSearchMode,
  type AgentWebSearchProvider,
  type AgentWebSearchTestResult,
  type PhoneCapabilities,
} from '../core/agent';
import {
  requestOrOpenNotificationPermission,
  subscribeLivePhoneCapabilities,
} from '../core/agentCapabilities';
import {
  APPROVAL_MODE_OPTIONS,
  THINKING_EFFORT_OPTIONS,
  type HealthItemAction,
} from '../core/agentR4';
import { classifyAgentFailure } from '../core/agentRecovery';
import {
  detectProviderPreset,
  MODEL_PROVIDER_PRESETS,
  WEB_SEARCH_MODE_OPTIONS,
  WEB_SEARCH_PROVIDER_PRESETS,
  type ModelProviderPreset,
  type WebSearchProviderPreset,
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

const HAPTIC_INTENSITY_OPTIONS: Array<{ value: HapticIntensity; label: string }> = [
  { value: 'gentle', label: '轻柔' },
  { value: 'standard', label: '标准' },
  { value: 'crisp', label: '清晰' },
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

export function AgentSettingsScreen({ showDshEntry = false, page, active = true, onModelSaved }: { showDshEntry?: boolean; page?: SettingsPage; active?: boolean; onModelSaved?: () => void }) {
  const showDialog = useDialog();
  const tv = useTheme();
  const nav = useNav();
  const displayName = useDisplayName();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [profilesState, setProfilesState] = useState<AgentModelProfilesState | null>(null);
  const [editingProfileId, setEditingProfileId] = useState<string | null>('default');
  const [profileName, setProfileName] = useState('默认方案');
  const [thinkingEffort, setThinkingEffort] = useState<AgentThinkingEffort>('auto');
  const [approvalMode, setApprovalMode] = useState<AgentApprovalMode>('balanced');
  const [allowWeChatFileTransfer, setAllowWeChatFileTransfer] = useState(false);
  const [savingWeChatPermission, setSavingWeChatPermission] = useState(false);
  const [customSelected, setCustomSelected] = useState(false);
  const [showProviders, setShowProviders] = useState(false);
  const [protocol, setProtocol] = useState<AgentProtocol>('OPENAI_COMPAT');
  const [baseUrl, setBaseUrl] = useState(PROTOCOL_DEFAULT_BASE.OPENAI_COMPAT);
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showDraftKey, setShowDraftKey] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<AgentConnectionTestResult | null>(null);
  const probeRevision = useRef(0);
  useEffect(() => {
    probeRevision.current++;
    setProbeResult(null);
    setProbing(false);
    return () => { probeRevision.current++; };
  }, [protocol, baseUrl, model, apiKey, editingProfileId]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [phone, setPhone] = useState<PhoneCapabilities | null>(null);
  const [hapticsEnabled, setHapticsEnabled] = useState(true);
  const [hapticIntensity, setHapticIntensityState] = useState<HapticIntensity>('standard');

  const [modelReady, setModelReady] = useState<boolean | null>(null);
  const [backgroundReady, setBackgroundReady] = useState<boolean | null>(null);
  useEffect(() => {
    if (!active || page) return;
    let live = true;
    const refresh = () => {
      void agentClient.backgroundStatus().then(status => { if (live) setBackgroundReady(status.connected || Boolean(status.builtinPaired && status.builtinAvailable)); }).catch(() => { if (live) setBackgroundReady(null); });
    };
    refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { live = false; sub.remove(); };
  }, [active, page]);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  // 联网搜索设置（独立 Keystore 凭据）
  const [webMode, setWebMode] = useState<AgentWebSearchMode>('auto');
  const [webProvider, setWebProvider] = useState<AgentWebSearchProvider>('free_auto');
  const [webCustomUrl, setWebCustomUrl] = useState('');
  const [webApiKey, setWebApiKey] = useState('');
  const [webShowKey, setWebShowKey] = useState(false);
  const [webHasKey, setWebHasKey] = useState(false);
  const [webAllowLanHttp, setWebAllowLanHttp] = useState(false);
  const [webBusy, setWebBusy] = useState(false);
  const [webProbing, setWebProbing] = useState(false);
  const [webSaved, setWebSaved] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);
  const [webProbeResult, setWebProbeResult] = useState<AgentWebSearchTestResult | null>(null);

  const applyProfileToForm = useCallback((profile: AgentModelProfile) => {
    setCustomSelected(false);
    setEditingProfileId(profile.id);
    setProfileName(profile.name);
    setProtocol(profile.protocol);
    setBaseUrl(profile.baseUrl || PROTOCOL_DEFAULT_BASE[profile.protocol]);
    setModel(profile.model);
    setHasKey(profile.hasKey);
    setThinkingEffort(profile.thinkingEffort ?? 'auto');
    setApiKey('');
    setShowDraftKey(false);
    setProbeResult(null);
    setError(null);
  }, []);

  const load = useCallback(async () => {
    try {
      const [settings, profiles, searchCfg] = await Promise.all([
        agentClient.getModelSettings(),
        agentClient.listModelProfiles().catch(() => null),
        agentClient.getWebSearchSettings().catch(() => null),
      ]);
      setModelReady(settings.hasKey && Boolean(settings.model.trim()));
      loadHapticPreference()
        .then(async (on) => {
          setHapticsEnabled(on);
          setHapticIntensityState(await loadHapticIntensity());
        })
        .catch(() => undefined);
      setAllowWeChatFileTransfer(settings.allowWeChatFileTransfer === true);
      if (searchCfg) {
        setWebMode(searchCfg.mode);
        setWebProvider(searchCfg.provider);
        setWebCustomUrl(searchCfg.customBaseUrl ?? '');
        setWebAllowLanHttp(Boolean(searchCfg.allowPrivateSearxngHttp));
        setWebHasKey(Boolean(searchCfg.hasKey));
        setWebApiKey('');
        setWebShowKey(false);
        setWebSaved(false);
        setWebError(null);
        setWebProbeResult(null);
      }
      if (profiles) {
        setProfilesState(profiles);
        setApprovalMode(profiles.approvalMode);
        const active =
          profiles.profiles.find((item) => item.id === profiles.activeProfileId) ??
          profiles.profiles[0] ??
          null;
        if (active) {
          applyProfileToForm(active);
          setThinkingEffort(profiles.thinkingEffort ?? active.thinkingEffort ?? 'auto');
          return;
        }
      }
      setProtocol(settings.protocol);
      setBaseUrl(settings.baseUrl || PROTOCOL_DEFAULT_BASE[settings.protocol]);
      setModel(settings.model);
      setHasKey(settings.hasKey);
      if (settings.thinkingEffort) setThinkingEffort(settings.thinkingEffort);
      if (settings.approvalMode) setApprovalMode(settings.approvalMode);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, [applyProfileToForm]);

  const loadPhone = useCallback(async () => {
    try {
      setPhone(await agentClient.getPhoneCapabilities());
      setPhoneError(null);
    } catch (failure) {
      setPhoneError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load();
    return subscribeLivePhoneCapabilities({
      onUpdate: (cap) => {
        setPhone(cap);
        setPhoneError(null);
      },
      onError: (failure) => setPhoneError(String((failure as Error)?.message ?? failure)),
    });
  }, [load, active]);

  const activePresetId = useMemo(
    () => customSelected ? 'custom' : detectProviderPreset(protocol, baseUrl),
    [protocol, baseUrl, customSelected],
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
      setCustomSelected(preset.id === 'custom');
      if (preset.id === 'custom') return;
      const oldPresetModelMatch = MODEL_PROVIDER_PRESETS.some(
        (item) => item.models.includes(model.trim()) || item.defaultModel === model.trim(),
      );
      setProtocol(preset.protocol);
      setBaseUrl(preset.baseUrl);
      if (!model.trim() || oldPresetModelMatch) {
        setModel(preset.defaultModel);
      }
      if (!profileName.trim() || profileName === '默认方案' || profileName === '新建方案') {
        setProfileName(preset.name);
      }
    },
    [model, profileName],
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

  const startNewProfile = useCallback(() => {
    setEditingProfileId(null);
    setProfileName('新建方案');
    setProtocol('OPENAI_COMPAT');
    setBaseUrl(PROTOCOL_DEFAULT_BASE.OPENAI_COMPAT);
    setModel('');
    setApiKey('');
    setShowDraftKey(false);
    setHasKey(false);
    setThinkingEffort('auto');
    setSaved(false);
    setProbeResult(null);
    setError(null);
  }, []);

  const switchProfile = useCallback(
    async (profileId: string) => {
      setBusy(true);
      setError(null);
      try {
        const next = await agentClient.selectModelProfile(profileId);
        setProfilesState(next);
        setApprovalMode(next.approvalMode);
        const active =
          next.profiles.find((item) => item.id === next.activeProfileId) ??
          next.profiles.find((item) => item.id === profileId);
        if (active) {
          applyProfileToForm(active);
          setThinkingEffort(next.thinkingEffort ?? active.thinkingEffort ?? 'auto');
        }
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setBusy(false);
      }
    },
    [applyProfileToForm],
  );

  const confirmDeleteProfile = useCallback(
    (profile: AgentModelProfile) => {
      showDialog(
        '删除模型方案',
        `确定删除「${profile.name}」并清除其加密凭据？`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
              void (async () => {
                setBusy(true);
                try {
                  const next = await agentClient.deleteModelProfile(profile.id);
                  setProfilesState(next);
                  const active =
                    next.profiles.find((item) => item.id === next.activeProfileId) ??
                    next.profiles[0];
                  if (active) {
                    applyProfileToForm(active);
                  } else {
                    startNewProfile();
                  }
                } catch (failure) {
                  setError(String((failure as Error)?.message ?? failure));
                } finally {
                  setBusy(false);
                }
              })();
            },
          },
        ],
      );
    },
    [showDialog, applyProfileToForm, startNewProfile],
  );

  const chooseThinkingEffort = useCallback(
    async (nextEffort: AgentThinkingEffort) => {
      setThinkingEffort(nextEffort);
      setSaved(false);
      if (editingProfileId && editingProfileId === profilesState?.activeProfileId) {
        try {
          const next = await agentClient.setThinkingEffort(nextEffort);
          setProfilesState(next);
        } catch {
          // Will also persist on explicit save.
        }
      }
    },
    [editingProfileId, profilesState?.activeProfileId],
  );

  const chooseApprovalMode = useCallback(async (nextMode: AgentApprovalMode) => {
    setError(null);
    try {
      const next = await agentClient.setApprovalMode(nextMode);
      setProfilesState(next);
      setApprovalMode(next.approvalMode);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  const toggleWeChatFileTransfer = useCallback(async (allowed: boolean) => {
    setSavingWeChatPermission(true);
    setError(null);
    try {
      setAllowWeChatFileTransfer(await agentClient.setWeChatFileTransferAllowed(allowed));
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setSavingWeChatPermission(false);
    }
  }, []);

  const activeWebPreset = useMemo(
    () =>
      WEB_SEARCH_PROVIDER_PRESETS.find((item) => item.id === webProvider) ??
      WEB_SEARCH_PROVIDER_PRESETS[0],
    [webProvider],
  );

  const selectWebProvider = useCallback((preset: WebSearchProviderPreset) => {
    setWebProvider(preset.id);
    setWebSaved(false);
    setWebError(null);
    setWebProbeResult(null);
    if (preset.id === 'free_auto') {
      setWebCustomUrl('');
      setWebAllowLanHttp(false);
    } else if (preset.id !== 'searxng') {
      setWebAllowLanHttp(false);
      setWebCustomUrl((curr) => {
        const clean = curr.trim();
        const isKnownDefault = WEB_SEARCH_PROVIDER_PRESETS.some(
          (item) => item.defaultBaseUrl && item.defaultBaseUrl === clean,
        );
        return !clean || isKnownDefault ? preset.defaultBaseUrl : curr;
      });
    }
  }, []);

  const chooseWebSearchMode = useCallback(async (nextMode: AgentWebSearchMode) => {
    setWebMode(nextMode);
    setWebSaved(false);
    setWebError(null);
    try {
      const next = await agentClient.setWebSearchMode(nextMode);
      setProfilesState(next);
    } catch (failure) {
      setWebError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  const saveWebSearch = useCallback(
    async (clearKey = false) => {
      const trimmedUrl = webCustomUrl.trim();
      if (webProvider === 'searxng' && !trimmedUrl) {
        setWebError('请填写 SearXNG 实例地址');
        return;
      }
      if (!clearKey && activeWebPreset.requiresKey && !webHasKey && !webApiKey.trim()) {
        setWebError(`请填写 ${activeWebPreset.name} API Key`);
        return;
      }
      setWebBusy(true);
      setWebError(null);
      setWebSaved(false);
      try {
        const res = await agentClient.saveWebSearchSettings({
          mode: webMode,
          provider: webProvider,
          customBaseUrl: trimmedUrl || null,
          apiKey: clearKey ? null : webApiKey.trim() || null,
          clearKey,
          allowPrivateSearxngHttp: webAllowLanHttp,
        });
        setWebMode(res.mode);
        setWebProvider(res.provider);
        setWebCustomUrl(res.customBaseUrl ?? '');
        setWebAllowLanHttp(Boolean(res.allowPrivateSearxngHttp));
        setWebHasKey(Boolean(res.hasKey));
        setWebApiKey('');
        setWebShowKey(false);
        setWebSaved(!clearKey);
        const prof = await agentClient.listModelProfiles().catch(() => null);
        if (prof) setProfilesState(prof);
      } catch (failure) {
        setWebError(String((failure as Error)?.message ?? failure));
      } finally {
        setWebBusy(false);
      }
    },
    [activeWebPreset.name, activeWebPreset.requiresKey, webAllowLanHttp, webApiKey, webCustomUrl, webHasKey, webMode, webProvider],
  );

  const probeWebSearch = useCallback(async () => {
    setWebProbing(true);
    setWebError(null);
    setWebProbeResult(null);
    try {
      const res = await agentClient.testWebSearch({
        provider: webProvider,
        customBaseUrl: webCustomUrl.trim() || null,
        apiKey: webApiKey.trim() || null,
        allowPrivateSearxngHttp: webAllowLanHttp,
        query: 'Kotlin Android release',
      });
      setWebProbeResult(res);
    } catch (failure) {
      setWebProbeResult({
        ok: false,
        latencyMs: 0,
        errorCode: 'probe-error',
        message: String((failure as Error)?.message ?? failure),
      });
    } finally {
      setWebProbing(false);
    }
  }, [webAllowLanHttp, webApiKey, webCustomUrl, webProvider]);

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

  const handleHealthAction = useCallback(
    (action: HealthItemAction) => {
      switch (action) {
        case 'openAccessibility':
          openAccessibility();
          break;
        case 'openOverlay':
          openOverlay();
          break;
        case 'openNotifications':
          void requestOrOpenNotificationPermission(Boolean(phone?.notificationsEnabled))
            .then(() => loadPhone())
            .catch((failure) => {
              setPhoneError(String((failure as Error)?.message ?? failure));
            });
          break;
        case 'openBattery':
          void agentClient.openBatteryOptimizationSettings().catch((failure) => {
            setPhoneError(String((failure as Error)?.message ?? failure));
          });
          break;
        default:
          break;
      }
    },
    [loadPhone, openAccessibility, openOverlay, phone?.notificationsEnabled],
  );

  const save = useCallback(async () => {
    const url = baseUrl.trim();
    const name = model.trim();
    const displayName = profileName.trim() || name || '自定义方案';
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
      const nextState = await agentClient.saveModelProfile({
        id: editingProfileId,
        name: displayName,
        protocol,
        baseUrl: url,
        model: name,
        apiKey: apiKey.trim() || null,
        thinkingEffort,
        activate: true,
      });
      setProfilesState(nextState);
      const active =
        nextState.profiles.find((item) => item.id === nextState.activeProfileId) ??
        nextState.profiles[0] ??
        null;
      const savedHasKey = active?.hasKey ?? false;
      if (active) {
        setEditingProfileId(active.id);
        setProfileName(active.name);
      }
      setHasKey(savedHasKey);
      setApiKey('');
      setShowDraftKey(false);
      if (hasKey && !apiKey.trim() && !savedHasKey) {
        setError('服务商地址已变更，原 API Key 已清除；请重新填写后再运行云端任务');
        setSaved(false);
      } else {
        setSaved(true);
        if (savedHasKey) onModelSaved?.();
      }
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, [apiKey, baseUrl, editingProfileId, hasKey, model, profileName, protocol, thinkingEffort, onModelSaved]);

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
    const revision = ++probeRevision.current;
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
      if (revision === probeRevision.current) setProbeResult(result);
    } catch {
      if (revision !== probeRevision.current) return;
      setProbeResult({
        ok: false,
        latencyMs: 0,
        errorCode: 'probe-error',
        message: '模型连接暂时不可用',
      });
    } finally {
      if (revision === probeRevision.current) setProbing(false);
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
      const next = await agentClient.listModelProfiles().catch(() => null);
      setProfilesState(next);
      setEditingProfileId(next?.activeProfileId ?? 'default');
      setProfileName('默认方案');
      setProtocol('OPENAI_COMPAT');
      setBaseUrl(PROTOCOL_DEFAULT_BASE.OPENAI_COMPAT);
      setModel('');
      setApiKey('');
      setShowDraftKey(false);
      setHasKey(false);
      setThinkingEffort('auto');
      setSaved(false);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const confirmClear = useCallback(() => {
    showDialog(
      '清除模型设置？',
      '本机 Keystore 中的 API Key 也会删除；下次运行云端任务前需要重新填写。',
      [
        { text: '取消', style: 'cancel' },
        { text: '清除', style: 'destructive', onPress: () => void clear() },
      ],
    );
  }, [showDialog, clear]);

  const configured = hasKey && model.trim().length > 0;

  const health = settingsHealth(modelReady, phone?.accessibilityConnected ?? null, backgroundReady, phone?.ignoringBatteryOptimizations ?? null);
  const summaries: Record<SettingsPage, string> = {
    model: modelReady ? model : '待配置', phone: phone?.accessibilityConnected ? '已开启' : '待设置',
    packs: '按需加载', persona: '称呼与口吻',
    safety: APPROVAL_MODE_OPTIONS.find(option => option.value === approvalMode)?.label ?? '', access: '管理名单',
    appearance: THEME_OPTIONS.find(option => option.value === tv.mode)?.label ?? '', advanced: '版本与自检',
  };
  const groupLink = (key: SettingsPage, idx: number) => (
    <Pressable key={key} onPress={() => nav.push('AgentSettings', { page: key })} accessibilityRole="button"
      feedback="row" accessibilityLabel={settingsGroups[key][1]} style={[styles.groupRow, (idx > 0 || showDshEntry) && styles.groupRowSep]}>
      <Text style={styles.groupIcon}>{settingsGroups[key][0]}</Text>
      <Text style={[styles.capTitle, { flex: 1 }]}>{settingsGroups[key][1]}</Text>
      <Text style={[styles.hint, { maxWidth: '38%', marginTop: 0 }]} numberOfLines={1}>{summaries[key]}  ›</Text>
    </Pressable>
  );
  if (!page) return <View style={styles.root}>
    <Header title="设置" subtitle={displayName} />
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <LocalConfigurationPanel />
      <View style={[styles.card, { marginTop: tv.space.md }]}>
        <View style={styles.healthCardHead}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.label, { marginTop: 0, marginBottom: 0 }]}>系统健康</Text>
            <Text style={[styles.capTitle, { color: health.ready ? tv.colors.success : tv.colors.text }]}>
              {health.ready ? '一切就绪' : '查看手机准备情况'}
            </Text>
          </View>
          <View style={[styles.healthSummaryPill, { backgroundColor: health.ready ? tv.colors.successWash : tv.colors.warningWash }]}>
            <Text style={[styles.healthSummaryText, { color: health.ready ? tv.colors.success : tv.colors.warning }]}>
              {health.items.filter(i => i.ready).length} / {health.items.length}
            </Text>
          </View>
        </View>
        {health.items.map((item, idx) => (
          <Pressable key={item.label} accessibilityRole="button" feedback="row"
            onPress={() => item.label === '后台保活（电池无限制）' && !item.ready ? void agentClient.openBatteryOptimizationSettings().catch(e => showDialog('电池设置', String(e))) : item.label === '无障碍开关' && !item.ready ? openAccessibility() : nav.push('AgentSettings', { page: item.page })}
            style={[styles.healthRow, idx > 0 && styles.groupRowSep]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              <View style={[styles.statusDot, { backgroundColor: item.ready ? tv.colors.success : tv.colors.warning }]} />
              <Text style={styles.capTitle}>{item.label}</Text>
            </View>
            <View style={[styles.healthTag, { backgroundColor: item.ready ? tv.colors.successWash : tv.colors.warningWash }]}>
              <Text style={{ color: item.ready ? tv.colors.success : tv.colors.warning, fontSize: 12, fontWeight: '600' }}>
                {item.ready === null ? '检查中' : item.ready ? '✓ 就绪' : '去设置 ›'}
              </Text>
            </View>
          </Pressable>
        ))}
      </View>
      <View style={[styles.card, { marginTop: tv.space.md, paddingVertical: 4 }]}>
        {showDshEntry && <Pressable onPress={() => nav.push('SpeechSettings')} accessibilityRole="button" feedback="row" accessibilityLabel="语音与通话" style={styles.groupRow}>
          <Text style={styles.groupIcon}>♪</Text>
          <Text style={[styles.capTitle, {flex: 1}]}>语音与通话</Text>
          <Text style={[styles.hint, { marginTop: 0 }]}>通话与离线包  ›</Text>
        </Pressable>}
        {(Object.keys(settingsGroups) as SettingsPage[]).map((key, idx) => groupLink(key, idx))}
        <Pressable onPress={() => nav.push('AgentWorkspace', { initialTab: 'reminders' })}
          accessibilityRole="button" feedback="row" accessibilityLabel="定时任务" style={[styles.groupRow, styles.groupRowSep]}>
          <Text style={styles.groupIcon}>◷</Text>
          <Text style={[styles.capTitle, { flex: 1 }]}>定时任务</Text>
          <Text style={[styles.hint, { marginTop: 0 }]}>提醒与计划  ›</Text>
        </Pressable>
      </View>
      <View style={[styles.card, { marginTop: tv.space.md, paddingVertical: 4 }]}>
        <Pressable onPress={() => nav.push('AgentMemory')} accessibilityRole="button" feedback="row"
          accessibilityLabel={`打开 ${displayName} 记忆`} style={styles.groupRow}>
          <Text style={styles.groupIcon}>❖</Text>
          <Text style={[styles.capTitle, { flex: 1 }]}>{displayName} 记忆</Text>
          <Text style={[styles.hint, { marginTop: 0 }]}>偏好与事实  ›</Text>
        </Pressable>
        <Pressable onPress={() => nav.push('AgentPlaybooks')} accessibilityRole="button" feedback="row"
          accessibilityLabel="打开应用手册" style={[styles.groupRow, styles.groupRowSep]}>
          <Text style={styles.groupIcon}>▤</Text>
          <Text style={[styles.capTitle, { flex: 1 }]}>应用手册</Text>
          <Text style={[styles.hint, { marginTop: 0 }]}>已学能力  ›</Text>
        </Pressable>
        <Pressable onPress={() => nav.push('AgentHistory')} accessibilityRole="button" feedback="row"
          accessibilityLabel="打开任务历史" style={[styles.groupRow, styles.groupRowSep]}>
          <Text style={styles.groupIcon}>◴</Text>
          <Text style={[styles.capTitle, { flex: 1 }]}>任务历史与核对</Text>
          <Text style={[styles.hint, { marginTop: 0 }]}>时间线与恢复  ›</Text>
        </Pressable>
        <Pressable onPress={() => nav.push('AgentNodes')} accessibilityRole="button" feedback="row"
          accessibilityLabel="打开电脑节点与 MCP 管理" style={[styles.groupRow, styles.groupRowSep]}>
          <Text style={styles.groupIcon}>⌘</Text>
          <Text style={[styles.capTitle, { flex: 1 }]}>连接电脑（远程 MCP）</Text>
          <Text style={[styles.hint, { marginTop: 0 }]}>节点与工具  ›</Text>
        </Pressable>
        <Pressable onPress={() => nav.push('AgentSandbox')} accessibilityRole="button" feedback="row"
          accessibilityLabel="打开本地 Linux 沙箱" style={[styles.groupRow, styles.groupRowSep]}>
          <Text style={styles.groupIcon}>▢</Text>
          <Text style={[styles.capTitle, { flex: 1 }]}>本地 Linux 沙箱</Text>
          <Text style={[styles.hint, { marginTop: 0 }]}>脚本与隔离  ›</Text>
        </Pressable>
        <Pressable onPress={() => nav.push('AgentWorkspace')} accessibilityRole="button" feedback="row"
          accessibilityLabel="打开手机工作台" style={[styles.groupRow, styles.groupRowSep]}>
          <Text style={styles.groupIcon}>▦</Text>
          <Text style={[styles.capTitle, { flex: 1 }]}>手机工作台</Text>
          <Text style={[styles.hint, { marginTop: 0 }]}>文件 · 技能 · 自测  ›</Text>
        </Pressable>
      </View>
    </ScrollView>
  </View>;
  const guided = Boolean(onModelSaved);
  return <View style={styles.root}>
    {!guided && <Header title={settingsGroups[page][1]} />}
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {page === 'packs' && <ToolPackPanel />}
      {page === 'persona' && <>
        <View style={[styles.card, { marginTop: tv.space.md, paddingVertical: 4 }]}>
          <Pressable accessibilityRole="button" feedback="row" accessibilityLabel={`打开 ${displayName} 记忆`}
            onPress={() => nav.push('AgentMemory')} style={styles.groupRow}>
            <Text style={styles.groupIcon}>❖</Text>
            <Text style={[styles.capTitle, { flex: 1 }]}>{displayName} 记忆</Text>
            <Text style={[styles.hint, { marginTop: 0 }]}>偏好与事实  ›</Text>
          </Pressable>
        </View>
        <SoulPersonaEditor />
      </>}
      {page === 'model' && <>
      {!guided && <>
        <View style={styles.noticeBox}>
          <View style={styles.noticeDot} />
          <Text style={styles.notice}>
            密钥加密保存在这台手机上，保存后无法在设置中查看原文。仅在你发起对话或主动点击「测试连接」时才会请求模型服务商。
          </Text>
        </View>

        <SectionLabel text="模型方案" />
        <View style={styles.card}>
          <View style={styles.profileRowHeader}>
            <Text style={styles.capTitle}>已保存方案（{(profilesState?.profiles ?? []).length}）</Text>
            <Pressable
              onPress={startNewProfile}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="新建模型方案"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>＋ 新建方案</Text>
            </Pressable>
          </View>
          <View style={styles.profileChipWrap}>
            {(profilesState?.profiles ?? []).map((item) => {
              const isEditing = editingProfileId === item.id;
              const isActive = profilesState?.activeProfileId === item.id;
              return (
                <View key={item.id} style={styles.profileChipRow}>
                  <Pressable
                    onPress={() => void switchProfile(item.id)}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel={`切换并使用模型方案 ${item.name}`}
                    style={[
                      styles.profileChip,
                      isActive ? styles.presetChipActive : null,
                      isEditing && !isActive ? styles.profileChipEditing : null,
                    ]}
                  >
                    <View
                      style={[
                        styles.statusDot,
                        { backgroundColor: item.hasKey ? tv.colors.success : tv.colors.textFaint },
                      ]}
                    />
                    <Text
                      style={[styles.profileChipText, isActive ? styles.presetNameActive : null]}
                      numberOfLines={1}
                    >
                      {item.name}
                      {isActive ? ' · 当前' : ''}
                    </Text>
                  </Pressable>
                  {(profilesState?.profiles.length ?? 0) > 1 ? (
                    <Pressable
                      onPress={() => confirmDeleteProfile(item)}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={`删除方案 ${item.name}`}
                      style={styles.profileDeleteBtn}
                    >
                      <Text style={styles.profileDeleteText}>×</Text>
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </View>
          <Text style={styles.hint}>
            每个方案独立保管自己的协议、模型、推理强度与加密 API Key，聊天底部可一键秒切。
          </Text>
        </View>
      </>}
        <SectionLabel text="快速选择服务商" />
        <View style={styles.card}>
          <View style={styles.presetGrid}>
            {MODEL_PROVIDER_PRESETS.filter((preset, i) => !guided || showProviders || i < 2 || preset.id === activePresetId || preset.id === 'custom').map((preset) => {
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
                  {!guided && <Text style={[styles.presetBadge, selected ? styles.presetBadgeActive : null]}>{preset.badge}</Text>}
                </Pressable>
              );
            })}
          </View>
          {guided ? <Pressable accessibilityRole="button" onPress={() => setShowProviders(value => !value)}><Text style={styles.softCardBtnText}>{showProviders ? '收起服务商列表' : '更多服务商'}</Text></Pressable> : <Text style={styles.hint}>{activePreset.description}</Text>}
        </View>

        <SectionLabel text="模型" />
        <View style={styles.card}>
      {(!guided || activePresetId === 'custom') && <>
          <Text style={styles.label}>方案名称（便于快速识别）</Text>
          <TextInput
            style={styles.input}
            value={profileName}
            onChangeText={(value) => {
              setProfileName(value);
              setSaved(false);
            }}
            placeholder="例如：DeepSeek 日常 / Claude 深度"
            placeholderTextColor={tv.colors.textFaint}
            accessibilityLabel="模型方案名称"
          />

          <Text style={styles.label}>接口协议</Text>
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

      </>}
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
      {!guided && <>

          <Text style={styles.label}>推理深度</Text>
          <View style={styles.effortRow}>
            {THINKING_EFFORT_OPTIONS.map((opt) => {
              const selected = thinkingEffort === opt.value;
              return (
                <Pressable
                  key={opt.value}
                  onPress={() => void chooseThinkingEffort(opt.value)}
                  accessibilityRole="button"
                  accessibilityLabel={`选择推理深度 ${opt.label}`}
                  style={[styles.effortChip, selected ? styles.presetChipActive : null]}
                >
                  <Text style={[styles.effortChipText, selected ? styles.presetNameActive : null]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.hint}>
            {(THINKING_EFFORT_OPTIONS.find((item) => item.value === thinkingEffort) ?? THINKING_EFFORT_OPTIONS[0]).hint}
          </Text>
      </>}
        </View>

        <SectionLabel text="服务商密钥" />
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
                {hasKey ? '已加密保存在本机' : '未保存'}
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

        {probeResult ? (
          <View style={styles.probeOkCard} accessibilityLiveRegion="polite">
            <Text style={styles.probeOkTitle}>{probeResult.ok ? '连接正常 · ' + probeResult.latencyMs + ' ms' : probeResult.errorCode === 'timeout' ? '连接超时' : '连接失败'}</Text>
            <Text style={styles.probeOkPreview}>{probeResult.vision === 'supported' ? '支持看图' : probeResult.vision === 'unsupported' ? '不支持看图' : '看图能力待确认'}</Text>
            <Text style={styles.probeOkPreview}>{probeResult.tools === 'supported' ? '支持工具调用' : probeResult.tools === 'unsupported' ? '不支持工具调用' : '工具调用能力待确认'}</Text>
            <Text style={styles.probeOkPreview}>{!probeResult.ok || probeResult.vision === 'unknown' || probeResult.tools === 'unknown' ? '请检查连接后重新测试。' : probeResult.tools === 'supported'
              ? probeResult.vision === 'supported' ? '可用模式 · 图文与工具任务' : '可用模式 · 文字与结构化工具任务'
              : probeResult.vision === 'supported' ? '可用模式 · 图片问答与文字对话' : '可用模式 · 文字对话'}</Text>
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
            <Text style={styles.primaryText}>{busy ? '保存中…' : guided ? '保存并继续' : '保存设置'}</Text>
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
      {!guided && <>
          <Pressable
            onPress={confirmClear}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="清除模型设置"
            style={[styles.dangerBtn, busy ? styles.muted : null]}
          >
            <Text style={styles.dangerText}>清除</Text>
          </Pressable>
      </>}
        </View>
      {!guided && <>
        <SectionLabel text="联网搜索与网页精读（Web Search）" />
        <View style={styles.card}>
          <Text style={[styles.label, { marginTop: 0 }]}>触发模式（也可在聊天点模型胶囊快速切换）</Text>
          <View style={styles.effortRow}>
            {WEB_SEARCH_MODE_OPTIONS.map((opt) => {
              const selected = webMode === opt.value;
              return (
                <Pressable
                  key={opt.value}
                  onPress={() => void chooseWebSearchMode(opt.value)}
                  accessibilityRole="button"
                  accessibilityLabel={`设置页切换联网搜索为 ${opt.label}`}
                  style={[styles.effortChip, selected ? styles.presetChipActive : null]}
                >
                  <Text style={[styles.effortChipText, selected ? styles.presetNameActive : null]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.hint}>
            {(WEB_SEARCH_MODE_OPTIONS.find((item) => item.value === webMode) ?? WEB_SEARCH_MODE_OPTIONS[0]).hint}
          </Text>

          <Text style={styles.label}>搜索引擎</Text>
          <View style={styles.presetGrid}>
            {WEB_SEARCH_PROVIDER_PRESETS.map((preset) => {
              const selected = webProvider === preset.id;
              return (
                <Pressable
                  key={preset.id}
                  onPress={() => selectWebProvider(preset)}
                  accessibilityRole="button"
                  accessibilityLabel={`选择搜索引擎 ${preset.name}`}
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
          <Text style={styles.hint}>{activeWebPreset.description}</Text>

          {webProvider !== 'free_auto' ? (
            <>
              <Text style={styles.label}>
                {webProvider === 'searxng' ? 'SearXNG 实例地址' : '自定义请求端点（可选）'}
              </Text>
              <TextInput
                style={styles.input}
                value={webCustomUrl}
                onChangeText={(value) => {
                  setWebCustomUrl(value);
                  setWebSaved(false);
                  setWebProbeResult(null);
                }}
                placeholder={activeWebPreset.defaultBaseUrl || 'https://search.example.com'}
                placeholderTextColor={tv.colors.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel="搜索引擎地址"
              />
              {webProvider === 'searxng' ? (
                <Pressable
                  onPress={() => {
                    setWebAllowLanHttp((prev) => !prev);
                    setWebSaved(false);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="切换 SearXNG 允许局域网 HTTP"
                  style={styles.capRow}
                >
                  <View style={styles.capMain}>
                    <Text style={styles.capTitle}>允许局域网 / Tailscale HTTP</Text>
                    <Text style={styles.capSub}>
                      默认强制 HTTPS；仅内网或 Tailscale 自建实例开启
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.softCardBtn,
                      webAllowLanHttp ? styles.presetChipActive : null,
                    ]}
                  >
                    <Text
                      style={[
                        styles.softCardBtnText,
                        webAllowLanHttp ? styles.presetNameActive : null,
                      ]}
                    >
                      {webAllowLanHttp ? '已允许' : '未开启'}
                    </Text>
                  </View>
                </Pressable>
              ) : null}

              <View style={styles.keyRow}>
                <Text style={styles.label}>搜索 API Key</Text>
                <View style={styles.keyStatusWrap}>
                  <View
                    style={[
                      styles.statusDot,
                      { backgroundColor: webHasKey ? tv.colors.success : tv.colors.textFaint },
                    ]}
                  />
                  <Text style={[styles.keyState, webHasKey ? styles.keySaved : null]}>
                    {webHasKey ? '已加密保存在本机 Keystore' : activeWebPreset.requiresKey ? '需填写' : '可选'}
                  </Text>
                </View>
              </View>
              <View style={styles.keyInputWrap}>
                <TextInput
                  style={styles.keyInput}
                  value={webApiKey}
                  onChangeText={(value) => {
                    setWebApiKey(value);
                    setWebSaved(false);
                    setWebProbeResult(null);
                  }}
                  placeholder={webHasKey ? '留空沿用已保存 Key；输入新 Key 则覆盖' : activeWebPreset.keyPlaceholder}
                  placeholderTextColor={tv.colors.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry={!webShowKey}
                  accessibilityLabel="搜索引擎 API Key"
                />
                {webApiKey.length > 0 ? (
                  <Pressable
                    onPress={() => setWebShowKey((prev) => !prev)}
                    accessibilityRole="button"
                    accessibilityLabel={webShowKey ? '隐藏输入中的搜索 Key' : '显示输入中的搜索 Key'}
                    style={styles.eyeBtn}
                  >
                    <Text style={styles.eyeText}>{webShowKey ? '隐藏' : '显示'}</Text>
                  </Pressable>
                ) : null}
              </View>
            </>
          ) : null}

          {webError ? <Text style={styles.inlineError}>{webError}</Text> : null}
          {webSaved ? <Text style={[styles.saved, { marginHorizontal: 0 }]}>✓ 联网设置已保存</Text> : null}
          {webProbeResult ? (
            webProbeResult.ok ? (
              <View style={[styles.probeOkCard, { marginHorizontal: 0 }]}>
                <Text style={styles.probeOkTitle}>
                  ✓ 搜索可用（{webProbeResult.providerUsed ?? webProvider}）· {webProbeResult.resultCount ?? 0} 条 · {webProbeResult.latencyMs} ms
                </Text>
                {webProbeResult.preview ? (
                  <Text style={styles.probeOkPreview} numberOfLines={2}>
                    {webProbeResult.preview}
                  </Text>
                ) : null}
              </View>
            ) : (
              <Text style={styles.inlineError}>
                {webProbeResult.errorCode ? `${webProbeResult.errorCode}: ` : ''}
                {webProbeResult.message ?? '联网搜索测试失败'}
              </Text>
            )
          ) : null}

          <View style={[styles.actions, { marginHorizontal: 0, marginTop: tv.space.md }]}>
            <Pressable
              onPress={() => void saveWebSearch(false)}
              disabled={webBusy}
              accessibilityRole="button"
              accessibilityLabel="保存联网设置"
              style={[styles.primaryBtn, webBusy ? styles.muted : null]}
            >
              <Text style={styles.primaryText}>{webBusy ? '保存中…' : '保存联网设置'}</Text>
            </Pressable>
            <Pressable
              onPress={() => void probeWebSearch()}
              disabled={webProbing || webBusy}
              accessibilityRole="button"
              accessibilityLabel="测试联网搜索"
              style={[styles.secondaryBtn, webProbing || webBusy ? styles.muted : null]}
            >
              <Text style={styles.secondaryText}>{webProbing ? '测试中…' : '测试搜索'}</Text>
            </Pressable>
            {webHasKey ? (
              <Pressable
                onPress={() => void saveWebSearch(true)}
                disabled={webBusy}
                accessibilityRole="button"
                accessibilityLabel="清除搜索 Key"
                style={[styles.dangerBtn, webBusy ? styles.muted : null]}
              >
                <Text style={styles.dangerText}>清 Key</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </>}
      </>}
      {page === 'appearance' && <>
        <BrandSettingsPanel />

        <SectionLabel text="外观主题" />
        <View style={styles.card}>
          <SlideSegmented<ThemeMode>
            options={THEME_OPTIONS}
            value={tv.mode}
            onChange={(next) => tv.setMode(next)}
            accessibilityLabel="选择应用外观主题"
          />
          <Text style={styles.hint}>暖白采用宣纸微粉底色与紫藤墨调，与 Rurea 开屏视觉同源，长时间阅读更柔和；切换到 Hotaru 后，暖白与纯白共用浅樱宣纸，深色为樱夜深紫。</Text>
        </View>

        <SectionLabel text="交互手感" />
        <View style={styles.card}>
          <View style={styles.approvalHead}>
            <Text style={[styles.capTitle, { flex: 1 }]}>交互触感反馈</Text>
            <Switch value={hapticsEnabled} {...switchColors(tv.colors, hapticsEnabled)} accessibilityLabel="交互触感反馈" testID="agent-haptics-enabled"
              onValueChange={next => { setHapticsEnabled(next); void setHapticEnabled(next).then(() => { if (next) haptic('tick'); }); }} />
          </View>
          {hapticsEnabled ? (
            <View style={{ marginTop: tv.space.md, gap: tv.space.sm }}>
              <View style={styles.approvalHead}>
                <Text style={[styles.capSub, { flex: 1 }]}>震感档位</Text>
                <Pressable
                  onPress={() => haptic('confirm')}
                  accessibilityRole="button"
                  accessibilityLabel="试震当前触感强度"
                  style={[styles.effortChip, { minHeight: 44, justifyContent: 'center' }]}
                >
                  <Text style={styles.effortChipText}>试一下</Text>
                </Pressable>
              </View>
              <SlideSegmented<HapticIntensity>
                options={HAPTIC_INTENSITY_OPTIONS}
                value={hapticIntensity}
                onChange={(next) => {
                  setHapticIntensityState(next);
                  void setHapticIntensity(next).then(() => haptic('confirm'));
                }}
                accessibilityLabel="选择触感反馈强度"
              />
            </View>
          ) : null}
          <Text style={styles.hint}>开关、按钮、审批与副屏拖动采用分级触感；可按机型马达手感选轻柔、标准或清晰，关闭后不影响视觉反馈。</Text>
        </View>
      </>}
      {page === 'safety' && <>
        <View style={[styles.card, { marginTop: tv.space.md, paddingVertical: 4 }]}>
          <Pressable accessibilityRole="button" feedback="row" accessibilityLabel="打开任务历史"
            onPress={() => nav.push('AgentHistory')} style={styles.groupRow}>
            <Text style={styles.groupIcon}>◴</Text>
            <Text style={[styles.capTitle, { flex: 1 }]}>任务历史与核对</Text>
            <Text style={[styles.hint, { marginTop: 0 }]}>运行记录  ›</Text>
          </Pressable>
        </View>
        <SectionLabel text="自主决策与审批策略" />
        <View style={styles.card}>
          <View style={styles.approvalList}>
            {APPROVAL_MODE_OPTIONS.map((option) => {
              const selected = approvalMode === option.value;
              return (
                <Pressable
                  key={option.value}
                  onPress={() => void chooseApprovalMode(option.value)}
                  accessibilityRole="button"
                  accessibilityLabel={`切换审批策略为 ${option.label}`}
                  accessibilityState={{ selected }}
                  style={[styles.approvalCard, selected ? styles.presetChipActive : null]}
                >
                  <View style={styles.approvalHead}>
                    <View
                      style={[
                        styles.statusDot,
                        { backgroundColor: selected ? tv.colors.brand : tv.colors.textFaint },
                      ]}
                    />
                    <Text style={[styles.capTitle, selected ? styles.presetNameActive : null]}>
                      {option.label}
                    </Text>
                  </View>
                  <Text style={styles.capSub}>{option.summary}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.hint}>
            三档模式都永不执行真实付钱：支付/银行 App 与付款动作双层硬禁止，密码框永远禁填与脱敏，且绝不改写 Rurea 自身界面。检测到真敏感页面时，读取与页面内操作会被拒绝，可按返回键或打开其他安全应用离开。
          </Text>
          {approvalMode === 'full_access' ? (
            <Text style={[styles.hint, { color: tv.colors.danger }]}>
              完全访问已开启：外发、分享、删除等动作将不再逐次询问，请确认当前任务可信。如需收回，随时切回均衡或严格。
            </Text>
          ) : null}
          <View style={styles.approvalHead}>
            <Text style={[styles.capTitle, { flex: 1 }]}>允许自动发送到微信文件传输助手</Text>
            <Switch
              value={allowWeChatFileTransfer} {...switchColors(tv.colors, allowWeChatFileTransfer)}
              disabled={savingWeChatPermission}
              onValueChange={(allowed) => void toggleWeChatFileTransfer(allowed)}
              accessibilityLabel="允许自动发送到微信文件传输助手"
              accessibilityHint="均衡模式下，仅在核实唯一收件人为文件传输助手时自动发送文档"
              testID="agent-allow-wechat-file-transfer"
            />
          </View>
          <Text style={styles.hint}>
            均衡模式下核实唯一收件人为文件传输助手时自动发送文档；严格模式逐次确认；完全访问模式按完全访问策略自主执行。
          </Text>
        </View>
      </>}
      {page === 'access' && <>
        <View style={[styles.card, { marginTop: tv.space.md, paddingVertical: 4 }]}>
          <Pressable accessibilityRole="button" feedback="row" onPress={() => nav.push('QuickPass')} style={styles.groupRow}>
            <Text style={styles.groupIcon}>✓</Text>
            <Text style={[styles.capTitle, { flex: 1 }]}>管理快捷通过</Text>
            <Text style={[styles.hint, { marginTop: 0 }]}>›</Text>
          </Pressable>
          <Pressable accessibilityRole="button" feedback="row" accessibilityLabel="打开应用手册"
            onPress={() => nav.push('AgentPlaybooks')} style={[styles.groupRow, styles.groupRowSep]}>
            <Text style={styles.groupIcon}>▤</Text>
            <Text style={[styles.capTitle, { flex: 1 }]}>应用手册</Text>
            <Text style={[styles.hint, { marginTop: 0 }]}>已学能力  ›</Text>
          </Pressable>
        </View>
        <AppAccessPanel />
      </>}
      {page === 'phone' && <>
        <AssistantSettings active={active} />
        <PhoneDataPermissions status={phone?.phoneData} refresh={loadPhone} />
        <BackgroundDisplayScreen embedded phoneReady={Boolean(phone?.accessibilityConnected)} />
        {/* 息屏语义说明：R26.3 起从聊天底栏移到这里，不再霸占主聊天页底部。 */}
        <AgentScreenOffNotice />
        <AppAccessPanel section="phone" />
        {phoneError && <Text style={styles.inlineError}>{phoneError}</Text>}
        <View style={styles.checklistWrap}>
          <AgentHealthChecklistCard
            modelConfigured={configured}
            modelSummary={
              configured ? `${profileName || model.trim()} · ${PROTOCOL_LABELS[protocol]}` : null
            }
            phone={phone}
            onAction={handleHealthAction}
            onRefresh={() => void loadPhone()}
          />
        </View>
      </>}
      {page === 'advanced' && <>
        <SectionLabel text="电脑协同（MCP 节点）" />
        <View style={styles.card}>
          <View style={styles.capRow}>
            <View style={styles.capMain}>
              <Text style={styles.capTitle}>远程 MCP 服务</Text>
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
              <Text style={styles.softCardBtnText}>服务目录</Text>
            </Pressable>
          </View>
        </View>
        <View style={[styles.card, { marginTop: tv.space.sm }]}>
          <View style={styles.capRow}>
            <View style={styles.capMain}>
              <Text style={styles.capTitle}>内核闭环与灵动岛自检</Text>
              <Text style={styles.capSub}>
                无需配置云端 Key，离线验证读写审批闭环与顶部悬浮灵动岛状态胶囊
              </Text>
            </View>
            <Pressable
              onPress={() => nav.push('AgentDemo')}
              accessibilityRole="button"
              accessibilityLabel="打开 Agent 内核自检"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>自检</Text>
            </Pressable>
          </View>
        </View>
        <View style={[styles.card, { marginTop: tv.space.sm }]}>
          <View style={styles.capRow}>
            <View style={styles.capMain}>
              <Text style={styles.capTitle}>本地 Linux 沙箱</Text>
              <Text style={styles.capSub}>
                按需下载或导入隔离扩展包，在受控的 /workspace 中执行脚本并登记产出文件。
              </Text>
            </View>
            <Pressable
              onPress={() => nav.push('AgentSandbox')}
              accessibilityRole="button"
              accessibilityLabel="打开本地 Linux 沙箱"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>打开管理页</Text>
            </Pressable>
          </View>
        </View>

        <>
          <SectionLabel text="浏览器工具" />
          <View style={styles.card}>
            <Text style={styles.capTitle}>内置后台浏览器</Text>
            <Text style={styles.hint}>在受控标签页中浏览网页，支持安全的登录接管与工作区文件联动。</Text>
            <View style={styles.refreshRow}>
              <Pressable
                onPress={() => nav.push('Browser')}
                accessibilityRole="button"
                accessibilityLabel="打开内置后台浏览器"
                style={styles.softCardBtn}
              >
                <Text style={styles.softCardBtnText}>打开浏览器</Text>
              </Pressable>
            </View>
          </View>
        </>

        {showDshEntry ? (
          <>
            <SectionLabel text="其它入口" />
            <View style={styles.card}>
              <Text style={styles.capTitle}>dsh 客户端（旧版）</Text>
              <Text style={styles.hint}>
                Rurea 默认直接在手机本地运行。需要连接旧版 dsh 电脑工作区时从这里进入。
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
        <View style={[styles.card, { marginTop: tv.space.md, paddingVertical: 4 }]}>
          <Pressable accessibilityRole="button" feedback="row" onPress={() => nav.push('BackgroundDisplay', { diagnostics: true })} style={styles.groupRow}>
            <Text style={styles.groupIcon}>▣</Text>
            <Text style={[styles.capTitle, { flex: 1 }]}>查看副屏连接参数与诊断</Text>
            <Text style={[styles.hint, { marginTop: 0 }]}>›</Text>
          </Pressable>
        </View>
        <Text style={styles.footnote}>界面版本 {require('../../package.json').version}</Text>
      </>}
      </ScrollView>
    </View>;
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    groupRow: { flexDirection: 'row', alignItems: 'center', minHeight: 52, gap: 12, paddingVertical: 6 },
    groupRowSep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border },
    groupIcon: { color: C.brand, backgroundColor: C.brandWash, width: 32, height: 32, lineHeight: 32, textAlign: 'center', borderRadius: 10, fontSize: 16, overflow: 'hidden' },
    healthCardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border },
    healthSummaryPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: tv.radius.pill },
    healthSummaryText: { fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
    healthTag: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: tv.radius.pill },
    healthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 46, gap: 8 },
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
    profileRowHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: tv.space.sm,
    },
    profileChipWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    profileChipRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    profileChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 34,
      maxWidth: 220,
      paddingHorizontal: 11,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    profileChipEditing: {
      borderColor: C.accent,
    },
    profileChipText: {
      color: C.text,
      fontSize: tv.type.xs,
      fontWeight: '600',
      flexShrink: 1,
    },
    profileDeleteBtn: {
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    profileDeleteText: {
      color: C.danger,
      fontSize: 14,
      fontWeight: '700',
      lineHeight: 16,
    },
    effortRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    effortChip: {
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    effortChipText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    approvalList: {
      gap: 8,
    },
    approvalCard: {
      padding: tv.space.sm + 2,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 4,
    },
    approvalHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    checklistWrap: {
      marginHorizontal: tv.layout.screenPadding,
    },
    muted: { opacity: 0.55 },
    footnote: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.lg,
    },
  });
}
