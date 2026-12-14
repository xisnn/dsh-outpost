import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MODEL_CONNECTION_KEY, connectionRecordFor } from '../core/onboarding';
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
  Animated,
  AppState,
  BackHandler,
  NativeModules,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import { PhoneHealthChecklist } from '../components/PhoneHealthChecklist';
import { LocalConfigurationPanel } from '../components/LocalConfigurationPanel';
import { ToolPackPanel } from '../components/ToolPackPanel';
import { BrandSettingsPanel } from '../components/BrandSettingsPanel';
import { AgentScreenOffNotice } from '../components/AgentScreenOffNotice';
import { PhoneDataPermissions } from '../components/PhoneDataPermissions';
import { SoulPersonaEditor } from '../components/SoulPersonaEditor';
import { type SettingsPage } from '../core/settingsHealth';
import {
  HOME_ABOUT_ROW,
  HOME_GROUPS,
  HOME_MASTER_SWITCH,
  homeRowsOf,
  type HomeRowDef,
  type HomeRowState,
} from '../core/settingsHome';
import {
  availableSearchEntries,
  resolveSearchItems,
  searchSettings,
} from '../core/settingsSearch';
import {
  FOCUS_KEYS,
  FocusTargetHost,
  type FocusKey,
  type FocusTarget,
} from '../core/settingsFocus';
import {
  settingsDepth,
  settingsPageId,
  settingsPageTitle,
  settingsParent,
  settingsRequirementMet,
  settingsResolveVisiblePage,
  type SettingsPageId,
  type SettingsRequirement,
} from '../core/settingsPages';
import { settingsText } from '../core/settingsStrings';
import { APP_VERSION as APP_VERSION_FROM_CORE } from '../core/version';
import { buildPreconditions, statusCardProblem } from '../core/settingsPreflight';
import {
  DangerSwitchCard,
  SettingsCard,
  SettingsFocusContext,
  SettingsGroupTitle,
  SettingsRow,
  SettingsSearchField,
  SettingsSearchResultRow,
  SettingsStatusCard,
  useFocusHighlight,
} from '../components/SettingsRows';
import { DANGEROUS_SWITCHES, dangerSwitchNeedsConfirm } from '../core/settingsDanger';
import { localConfiguration } from '../core/localConfiguration';
import { sandboxClient } from '../core/sandbox';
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
import { OpticalCapsule } from '../components/OpticalCapsule';
import { SectionLabel } from '../components/ui';
import {
  HIG_ACTION_ROW,
  HIG_DOT_GAP,
  HIG_DOT_ROW_DIVIDER_INSET,
  HIG_DOT_SIZE,
  HIG_GROUP_RADIUS,
  HIG_ICON_GAP,
  HIG_ICON_ROW_DIVIDER_INSET,
  HIG_ICON_TILE_RADIUS,
  HIG_ICON_TILE_SIZE,
  HIG_INSET_MARGIN,
  HIG_ROW_MIN_HEIGHT,
  HIG_ROW_PADDING_H,
  HIG_ROW_TITLE_SIZE,
  HIG_ROW_VALUE_SIZE,
  higConcentricRadius,
} from '../design/higLayout';
import { useDisplayName } from '../core/useBrand';
import { useTheme } from '../design/theme';
import { useReduceMotion } from '../design/useReduceMotion';
import { capsuleContainerStyle, capsuleTextStyle } from '../rurea/capsuleOptics';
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
import { getModelThinkingSpec } from '../core/modelThinking';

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

/** 界面版本号：首页「关于」行尾和高级页脚注共用。 */
const APP_VERSION: string = APP_VERSION_FROM_CORE;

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

export function AgentSettingsScreen({ showDshEntry = false, page, active = true, onModelVerified }: { showDshEntry?: boolean; page?: SettingsPage; active?: boolean; onModelVerified?: () => void }) {
  const showDialog = useDialog();
  const tv = useTheme();
  const nav = useNav();
  // 设置内部的多层页面在这里走，不进导航栈：顶栏返回和系统返回键共用同一张 parent 表。
  const [currentPage, setCurrentPage] = useState<SettingsPageId>(settingsPageId(page) ?? 'home');
  const [searchQuery, setSearchQuery] = useState('');
  const focusHost = useRef(new FocusTargetHost()).current;
  const [focusRequest, setFocusRequest] = useState<FocusTarget | null>(null);
  const settingsScrollRef = useRef<ScrollView | null>(null);
  /** ScrollView 内容容器的宿主：页内定位按它量行的内容坐标（innerViewRef 的类型不带 null）。 */
  const settingsContentRef = useRef<View>(null) as React.RefObject<View>;
  const [paused, setPaused] = useState<boolean | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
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
  const [customHeaders, setCustomHeaders] = useState('');
  const [hasCustomHeaders, setHasCustomHeaders] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [enabledModels, setEnabledModels] = useState<string[]>([]);
  const [modelFilter, setModelFilter] = useState('');
  const [fetchingCatalog, setFetchingCatalog] = useState(false);
  const [catalogFallback, setCatalogFallback] = useState(false);
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<AgentConnectionTestResult | null>(null);
  const probeRevision = useRef(0);
  const invalidateProbe = useCallback(() => { probeRevision.current += 1; }, []);
  useEffect(() => {
    invalidateProbe();
    setProbeResult(null);
    setProbing(false);
    return () => { invalidateProbe(); };
  }, [protocol, baseUrl, model, apiKey, editingProfileId, invalidateProbe]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [phone, setPhone] = useState<PhoneCapabilities | null>(null);
  const [hapticsEnabled, setHapticsEnabled] = useState(true);
  const [hapticIntensity, setHapticIntensityState] = useState<HapticIntensity>('standard');
  const [maxSteps, setMaxSteps] = useState(80);
  const [stepDraft, setStepDraft] = useState('80');
  const [stepError, setStepError] = useState<string | null>(null);

  const [modelReady, setModelReady] = useState<boolean | null>(null);
  const [backgroundReady, setBackgroundReady] = useState<boolean | null>(null);
  const [defaultAssistant, setDefaultAssistant] = useState<boolean | null>(null);
  const [sandboxSummary, setSandboxSummary] = useState<string>('内置');
  useEffect(() => {
    if (!active || currentPage !== 'home') return;
    let live = true;
    const refresh = () => {
      void agentClient.backgroundStatus().then(status => { if (live) setBackgroundReady(status.connected || Boolean(status.builtinPaired && status.builtinAvailable)); }).catch(() => { if (live) setBackgroundReady(null); });
      void sandboxClient.status().then(status => {
        if (!live) return;
        setSandboxSummary(status.installed ? (status.executionAvailable === false ? '已停用' : '已就绪') : '未安装');
      }).catch(() => undefined);
      void localConfiguration.paused().then(value => { if (live) setPaused(value); }).catch(() => undefined);
      const assistant = NativeModules?.OutpostAgent as { isDefaultAssistant?: () => Promise<boolean> } | undefined;
      if (!assistant?.isDefaultAssistant) {
        setDefaultAssistant(null);
      } else {
        void assistant.isDefaultAssistant()
          .then(value => { if (live) setDefaultAssistant(value); })
          .catch(() => { if (live) setDefaultAssistant(null); });
      }
    };
    refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { live = false; sub.remove(); };
  }, [active, currentPage]);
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
    setHasCustomHeaders(Boolean(profile.hasCustomHeaders));
    setCustomHeaders('');
    const enabled = (profile.enabledModels ?? []).filter(Boolean);
    const available = (profile.availableModels ?? []).filter(Boolean);
    const nextEnabled = enabled.length > 0 ? enabled : (profile.model ? [profile.model] : []);
    const nextAvailable = available.length > 0 ? available : nextEnabled;
    setEnabledModels(nextEnabled);
    setAvailableModels(nextAvailable);
    setModelFilter('');
    setCatalogFallback(false);
    setCatalogNotice(null);
    setThinkingEffort(profile.thinkingEffort ?? 'auto');
    setApiKey('');
    setShowDraftKey(false);
    setProbeResult(null);
    setError(null);
  }, []);

  const load = useCallback(async () => {
    try {
      const [settings, profiles, searchCfg, stepCfg] = await Promise.all([
        agentClient.getModelSettings(),
        agentClient.listModelProfiles().catch(() => null),
        agentClient.getWebSearchSettings().catch(() => null),
        typeof agentClient.getAgentStepSettings === 'function' ? agentClient.getAgentStepSettings().catch(() => null) : Promise.resolve(null),
      ]);
      if (stepCfg) {
        const value = Math.max(10, Math.min(200, Number(stepCfg.maxSteps) || 80));
        setMaxSteps(value);
        setStepDraft(String(value));
      }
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

  const saveMaxSteps = useCallback(async (raw: number) => {
    const value = Math.trunc(raw);
    if (!Number.isFinite(value) || value < 10 || value > 200) {
      setStepError('步数范围为 10–200');
      return;
    }
    setStepError(null);
    try {
      const savedSteps = await agentClient.setAgentMaxSteps(value);
      const next = Math.max(10, Math.min(200, Number(savedSteps.maxSteps) || value));
      setMaxSteps(next);
      setStepDraft(String(next));
    } catch (failure) {
      setStepError(String((failure as Error)?.message ?? failure));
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
    setProfileName('新服务商');
    setProtocol('OPENAI_COMPAT');
    setBaseUrl(PROTOCOL_DEFAULT_BASE.OPENAI_COMPAT);
    setModel('');
    setApiKey('');
    setShowDraftKey(false);
    setHasKey(false);
    setCustomHeaders('');
    setHasCustomHeaders(false);
    setAvailableModels([]);
    setEnabledModels([]);
    setModelFilter('');
    setCatalogFallback(false);
    setCatalogNotice(null);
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
    const previousMode = approvalMode;
    setError(null);
    setApprovalMode(nextMode);
    try {
      const next = await agentClient.setApprovalMode(nextMode);
      setProfilesState(next);
      setApprovalMode(next.approvalMode);
    } catch (failure) {
      setApprovalMode(previousMode);
      setError(String((failure as Error)?.message ?? failure));
    }
  }, [approvalMode]);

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

  const probeAndRecord = useCallback(async (
    protocolArg: AgentProtocol,
    url: string,
    name: string,
    profileId: string | null,
    draftKey: string | null,
  ) => {
    const revision = ++probeRevision.current;
    setProbing(true);
    setError(null);
    setProbeResult(null);
    let result: AgentConnectionTestResult;
    try {
      result = await agentClient.testModelConnection(protocolArg, url, name, draftKey);
    } catch {
      result = { ok: false, latencyMs: 0, errorCode: 'probe-error', message: '模型连接暂时不可用' };
    }
    if (revision === probeRevision.current) {
      setProbeResult(result);
      setProbing(false);
    }
    const record = connectionRecordFor(result, { profileId, model: name, baseUrl: url }, Date.now());
    await AsyncStorage.setItem(MODEL_CONNECTION_KEY, JSON.stringify(record)).catch(() => undefined);
    return result;
  }, []);

  const save = useCallback(async () => {
    const url = baseUrl.trim();
    const name = model.trim() || enabledModels[0] || '';
    const displayLabel = profileName.trim() || (activePreset.id !== 'custom' ? activePreset.name : '') || name || '自定义服务商';
    if (!cloudBaseUrlAllowed(url)) {
      setError('服务地址必须使用 HTTPS；仅本地测试可用 localhost / 127.0.0.1');
      return;
    }
    if (!name) {
      setError('请先拉取可用模型或手动填写模型名');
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
      const finalEnabled = enabledModels.length > 0
        ? (enabledModels.includes(name) ? enabledModels : [name, ...enabledModels])
        : [name];
      const finalAvailable = availableModels.length > 0
        ? Array.from(new Set([...availableModels, ...finalEnabled]))
        : finalEnabled;
      const nextState = await agentClient.saveModelProfileV2({
        id: editingProfileId,
        name: displayLabel,
        protocol,
        baseUrl: url,
        model: name,
        apiKey: apiKey.trim() || null,
        customHeaders: customHeaders.trim() || null,
        thinkingEffort,
        activate: true,
        enabledModels: finalEnabled,
        availableModels: finalAvailable,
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
        setModel(active.model);
        setEnabledModels(active.enabledModels ?? finalEnabled);
        setAvailableModels(active.availableModels ?? finalAvailable);
        setHasCustomHeaders(Boolean(active.hasCustomHeaders));
      }
      setHasKey(savedHasKey);
      setApiKey('');
      setCustomHeaders('');
      setShowDraftKey(false);
      if (hasKey && !apiKey.trim() && !savedHasKey) {
        setError('服务商地址已变更，原 API Key 已清除；请重新填写后再运行云端任务');
        setSaved(false);
      } else {
        setSaved(true);
        if (savedHasKey && onModelVerified) {
          const probe = await probeAndRecord(protocol, url, name, active?.id ?? editingProfileId ?? null, null);
          if (probe.ok) onModelVerified();
          else setError('模型连接未通过，请检查密钥与模型权限后重试');
        }
      }
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, [activePreset.id, activePreset.name, apiKey, availableModels, baseUrl, customHeaders, editingProfileId, enabledModels, hasKey, model, profileName, protocol, thinkingEffort, onModelVerified, probeAndRecord]);

  const connectAndFetchModels = useCallback(async () => {
    const url = baseUrl.trim();
    if (!cloudBaseUrlAllowed(url)) {
      setError('服务地址必须使用 HTTPS；仅本地测试可用 localhost / 127.0.0.1');
      return;
    }
    if (!hasKey && !apiKey.trim()) {
      setError('请先填写 API Key');
      return;
    }
    setFetchingCatalog(true);
    setError(null);
    setSaved(false);
    setCatalogNotice(null);
    setCatalogFallback(false);
    try {
      const res = await agentClient.fetchModelCatalog({
        profileId: editingProfileId,
        protocol,
        baseUrl: url,
        apiKey: apiKey.trim() || null,
        customHeaders: customHeaders.trim() || null,
      });
      if (!res.ok || res.models.length === 0) {
        setCatalogFallback(true);
        setCatalogNotice(res.message || '该服务商未提供模型列表，请在下方手动填写模型名并保存');
        return;
      }
      const allIds = res.models.map((item) => item.id);
      // 默认全部勾选启用，用户只需取消勾选不需要的模型即可
      const preferred =
        (model.trim() && allIds.includes(model.trim()) ? model.trim() : null) ??
        (activePreset.defaultModel && allIds.includes(activePreset.defaultModel) ? activePreset.defaultModel : null) ??
        allIds[0];
      const displayLabel =
        profileName.trim() && profileName !== '默认方案' && profileName !== '新服务商'
          ? profileName.trim()
          : (activePreset.id !== 'custom' ? activePreset.name : '') || preferred;
      const nextState = await agentClient.saveModelProfileV2({
        id: editingProfileId,
        name: displayLabel,
        protocol,
        baseUrl: url,
        model: preferred,
        apiKey: apiKey.trim() || null,
        customHeaders: customHeaders.trim() || null,
        thinkingEffort,
        activate: true,
        enabledModels: allIds,
        availableModels: allIds,
      });
      setProfilesState(nextState);
      const savedProfile =
        nextState.profiles.find((item) => item.id === nextState.activeProfileId) ??
        nextState.profiles[0] ??
        null;
      if (savedProfile) {
        setEditingProfileId(savedProfile.id);
        setProfileName(savedProfile.name);
        setModel(savedProfile.model);
        setHasKey(savedProfile.hasKey);
        setHasCustomHeaders(Boolean(savedProfile.hasCustomHeaders));
        setEnabledModels(savedProfile.enabledModels ?? allIds);
        setAvailableModels(savedProfile.availableModels ?? allIds);
      } else {
        setModel(preferred);
        setEnabledModels(allIds);
        setAvailableModels(allIds);
      }
      setApiKey('');
      setCustomHeaders('');
      setShowDraftKey(false);
      setSaved(true);
      setCatalogNotice(`已自动拉取 ${allIds.length} 个模型并默认全部启用（${res.latencyMs} ms），取消勾选不需要的即可`);
      if (savedProfile?.hasKey) {
        if (onModelVerified) {
          const probe = await probeAndRecord(protocol, url, preferred, savedProfile.id, null);
          if (probe.ok) onModelVerified();
          else setCatalogNotice('模型列表已保存，但连接测试未通过，请检查密钥与模型权限后重试');
        } else {
          void probeAndRecord(protocol, url, preferred, savedProfile.id, null);
        }
      }
    } catch (failure) {
      setCatalogFallback(true);
      setCatalogNotice(String((failure as Error)?.message ?? failure) || '拉取模型列表失败，可手动填写模型名');
    } finally {
      setFetchingCatalog(false);
    }
  }, [activePreset.defaultModel, activePreset.id, activePreset.name, apiKey, baseUrl, customHeaders, editingProfileId, hasKey, model, onModelVerified, probeAndRecord, profileName, protocol, thinkingEffort]);

  const persistEnabledModels = useCallback(
    async (nextEnabled: string[], nextAvailable: string[]) => {
      if (nextEnabled.length === 0) {
        setError('至少保留 1 个已启用模型');
        return;
      }
      setError(null);
      setEnabledModels(nextEnabled);
      if (!nextEnabled.includes(model.trim())) {
        setModel(nextEnabled[0]);
      }
      if (editingProfileId && profilesState?.profiles.some((p) => p.id === editingProfileId)) {
        try {
          const updated = await agentClient.setProfileEnabledModels(
            editingProfileId,
            nextEnabled,
            nextAvailable,
          );
          setProfilesState(updated);
          const cur = updated.profiles.find((p) => p.id === editingProfileId);
          if (cur) setModel(cur.model);
        } catch (failure) {
          setError(String((failure as Error)?.message ?? failure));
        }
      }
    },
    [editingProfileId, model, profilesState?.profiles],
  );

  const toggleCatalogModel = useCallback(
    (modelId: string) => {
      haptic('tick');
      const exists = enabledModels.includes(modelId);
      const next = exists
        ? enabledModels.filter((item) => item !== modelId)
        : [...enabledModels, modelId];
      void persistEnabledModels(next, availableModels);
    },
    [availableModels, enabledModels, persistEnabledModels],
  );

  const selectAllCatalogModels = useCallback(() => {
    haptic('tick');
    void persistEnabledModels([...availableModels], availableModels);
  }, [availableModels, persistEnabledModels]);

  const invertCatalogModels = useCallback(() => {
    haptic('tick');
    const inverted = availableModels.filter((item) => !enabledModels.includes(item));
    if (inverted.length === 0) {
      setError('反选后为空，请至少保留 1 个模型');
      return;
    }
    void persistEnabledModels(inverted, availableModels);
  }, [availableModels, enabledModels, persistEnabledModels]);

  const filteredAvailableModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return availableModels;
    return availableModels.filter((id) => id.toLowerCase().includes(q));
  }, [availableModels, modelFilter]);

  const activeThinkingSpec = useMemo(
    () => getModelThinkingSpec(protocol, model),
    [protocol, model],
  );
  const visibleThinkingOptions = useMemo(
    () => THINKING_EFFORT_OPTIONS.filter((opt) => activeThinkingSpec.tiers.includes(opt.value)),
    [activeThinkingSpec.tiers],
  );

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
    await probeAndRecord(protocol, url, name, editingProfileId ?? null, apiKey.trim() || null);
  }, [apiKey, baseUrl, model, protocol, editingProfileId, probeAndRecord]);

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

  // ── 门控：UI 显示条件和搜索索引共用这一份能力集合 ──────────────
  const have = useMemo(() => {
    const set = new Set<SettingsRequirement>();
    if (showDshEntry) {
      set.add('speech');
      set.add('dshClient');
    }
    if (phone?.phoneData) set.add('phoneData');
    return set;
  }, [showDshEntry, phone?.phoneData]);

  // 能力消失时不允许停在隐藏页，直接降级到上一层。
  const visiblePage = settingsResolveVisiblePage(currentPage, have);
  useEffect(() => {
    if (visiblePage !== currentPage) setCurrentPage(visiblePage);
  }, [visiblePage, currentPage]);

  const goPage = useCallback(
    (target: SettingsPageId, focus?: FocusKey) => {
      // 跳转前先 clear 再 request：同一个条目连点两次也能再次触发。
      focusHost.clear();
      setFocusRequest(null);
      setCurrentPage(target);
      if (focus) {
        focusHost.request(focus);
        setFocusRequest(focusHost.current);
      }
    },
    [focusHost],
  );

  // 顶栏返回和系统返回键共用这一条；只有一张 parent 表。
  const back = useCallback(() => {
    if (searchQuery.length > 0) {
      // 搜索框非空时先清空搜索词，而不是退出页面。
      setSearchQuery('');
      return;
    }
    if (currentPage === 'home') {
      nav.pop();
      return;
    }
    focusHost.clear();
    setFocusRequest(null);
    setCurrentPage(settingsParent(currentPage));
  }, [currentPage, focusHost, nav, searchQuery]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (searchQuery.length > 0 || currentPage !== 'home') {
        back();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [back, currentPage, searchQuery]);

  const focusContext = useMemo(
    () => ({ host: focusHost, scrollRef: settingsScrollRef, contentRef: settingsContentRef, request: focusRequest }),
    [focusHost, focusRequest],
  );

  // 页内定位：每个条目一份高亮，挂在各自那一行上。
  const focusTheme = useFocusHighlight(FOCUS_KEYS.THEME);
  const focusHaptics = useFocusHighlight(FOCUS_KEYS.HAPTICS);
  const focusHapticIntensity = useFocusHighlight(FOCUS_KEYS.HAPTIC_INTENSITY);
  const focusApproval = useFocusHighlight(FOCUS_KEYS.APPROVAL_MODE);
  const focusLegacyClient = useFocusHighlight(FOCUS_KEYS.LEGACY_CLIENT);
  const focusDiagnostics = useFocusHighlight(FOCUS_KEYS.DIAGNOSTICS);
  const healthFocusKeys = useMemo(
    () => ({
      accessibility: FOCUS_KEYS.ACCESSIBILITY,
      battery: FOCUS_KEYS.BATTERY,
    }),
    [],
  );

  // 滑动方向由 depth() 决定：往更深走从右侧进来，返回从左侧进来。
  const reduceMotion = useReduceMotion();
  const depth = settingsDepth(currentPage);
  const previousDepth = useRef(depth);
  const slide = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const from = previousDepth.current;
    previousDepth.current = depth;
    if (from === depth) return;
    if (reduceMotion) {
      slide.setValue(0);
      return;
    }
    slide.setValue(depth > from ? 1 : -1);
    const animation = Animated.timing(slide, { toValue: 0, duration: 220, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [depth, reduceMotion, slide]);
  const slideStyle = useMemo(
    () => ({
      flex: 1,
      transform: [{ translateX: slide.interpolate({ inputRange: [-1, 1], outputRange: [-24, 24] }) }],
    }),
    [slide],
  );

  const openRow = useCallback(
    (row: HomeRowDef) => {
      if (row.target.kind === 'page') {
        goPage(row.target.page, row.target.focus);
        return;
      }
      nav.push(row.target.screen, row.target.params);
    },
    [goPage, nav],
  );

  const togglePaused = useCallback(
    async (value: boolean) => {
      setPauseBusy(true);
      try {
        setPaused(await localConfiguration.setPaused(value));
      } catch (failure) {
        showDialog('暂停设置', String((failure as Error)?.message ?? failure));
      } finally {
        setPauseBusy(false);
      }
    },
    [showDialog],
  );

  // 开启前要过确认弹窗的危险开关（Root 命令这一类）。
  const enableDanger = useCallback(
    (def: (typeof DANGEROUS_SWITCHES)[number] | undefined, next: boolean, apply: (value: boolean) => void) => {
      if (next && dangerSwitchNeedsConfirm(def)) {
        showDialog(settingsText('danger.confirm.title'), settingsText('danger.confirm.body'), [
          { text: settingsText('danger.confirm.cancel'), style: 'cancel' },
          { text: settingsText('danger.confirm.ok'), onPress: () => apply(true) },
        ]);
        return;
      }
      apply(next);
    },
    [showDialog],
  );

  const approvalOption = APPROVAL_MODE_OPTIONS.find((option) => option.value === approvalMode);
  const rowStates: Record<string, HomeRowState> = useMemo(
    () => ({
      model: {
        value: modelReady ? model : settingsText('value.unset'),
        tone: modelReady ? 'neutral' : 'warn',
      },
      phone: { attention: defaultAssistant === false },
      sandbox: {
        value: sandboxSummary,
        tone: sandboxSummary === '未安装' ? 'warn' : 'neutral',
      },
      haptics: { value: hapticsEnabled ? settingsText('value.on') : settingsText('value.off') },
      safety: {
        capsule: {
          label: approvalOption?.label ?? '',
          tone: approvalMode === 'full_access' ? 'warn' : 'neutral',
        },
      },
      about: { value: APP_VERSION },
    }),
    [approvalMode, approvalOption?.label, defaultAssistant, hapticsEnabled, model, modelReady, sandboxSummary],
  );

  const searchItems = useMemo(
    () => resolveSearchItems(availableSearchEntries(have), settingsText),
    [have],
  );
  const searchHits = useMemo(() => searchSettings(searchItems, searchQuery), [searchItems, searchQuery]);

  const preconditions = useMemo(
    () =>
      buildPreconditions({
        modelReady,
        sdkInt: typeof Platform.Version === 'number' ? Platform.Version : 0,
        assistantRunning: backgroundReady,
        accessibility:
          phone == null
            ? null
            : !phone.accessibilityEnabled
              ? 'off'
              : phone.accessibilityConnected
                ? 'on'
                : 'enabledNotRunning',
        notificationsEnabled: phone?.notificationsEnabled ?? null,
        notificationChannelMuted: null,
        focusMayLeak: phone?.accessibilityDiagnostic === 'ui_automation_conflict',
      }),
    [backgroundReady, modelReady, phone],
  );
  const problem = statusCardProblem(preconditions);

  const renderHomeRow = (row: HomeRowDef, first: boolean) => {
    const state = rowStates[row.key];
    const title = settingsText(row.titleKey);
    return (
      <SettingsRow
        key={row.key}
        first={first}
        icon={row.icon}
        title={title}
        trailing={row.trailing}
        value={state?.value}
        tone={state?.tone}
        capsule={state?.capsule}
        attention={state?.attention}
        accessibilityLabel={title}
        onPress={row.trailing === 'switch' ? undefined : () => openRow(row)}
      />
    );
  };

  const fixProblem = useCallback(() => {
    if (!problem) return;
    const fix = problem.fix;
    if (fix.kind === 'page') {
      goPage(fix.page, fix.focus as FocusKey | undefined);
    } else if (fix.kind === 'screen') {
      nav.push(fix.screen, fix.params);
    } else if (fix.kind === 'native') {
      if (fix.action === 'openAccessibility') openAccessibility();
      else if (fix.action === 'openBattery') void agentClient.openBatteryOptimizationSettings().catch(() => undefined);
      else void requestOrOpenNotificationPermission(Boolean(phone?.notificationsEnabled)).catch(() => undefined);
    }
  }, [goPage, nav, openAccessibility, phone?.notificationsEnabled, problem]);

  const renderInsetRow = (opts: {
    key: string;
    icon: string;
    title: string;
    value?: string;
    accessibilityLabel?: string;
    onPress: () => void;
    divider: boolean;
  }) => (
    <React.Fragment key={opts.key}>
      {opts.divider ? <View style={styles.insetIconDivider} /> : null}
      <Pressable
        onPress={opts.onPress}
        accessibilityRole="button"
        feedback="row"
        accessibilityLabel={opts.accessibilityLabel ?? opts.title}
        style={styles.groupRow}
      >
        <View style={styles.groupIconTile}>
          <Text style={styles.groupIcon}>{opts.icon}</Text>
        </View>
        <Text style={styles.groupTitle} numberOfLines={1}>{opts.title}</Text>
        {opts.value ? (
          <Text style={styles.groupValue} numberOfLines={1}>{opts.value}</Text>
        ) : null}
        <Text style={styles.groupChevron} accessible={false}>›</Text>
      </Pressable>
    </React.Fragment>
  );
  if (currentPage === 'home') {
    const searching = searchQuery.trim().length > 0;
    return (
      <SettingsFocusContext.Provider value={focusContext}>
        <View style={styles.root}>
          <Header title="设置" />
          <Animated.View style={slideStyle}>
          <ScrollView
            ref={settingsScrollRef}
            innerViewRef={settingsContentRef}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
          >
            <SettingsSearchField
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder={settingsText('search.placeholder')}
              accessibilityLabel={settingsText('search.placeholder')}
            />
            {searching ? (
              <SettingsCard>
                {searchHits.length === 0 ? (
                  <Text style={[styles.hint, { paddingHorizontal: 16, paddingVertical: 12 }]}>
                    {settingsText('search.empty')}
                  </Text>
                ) : (
                  searchHits.map(hit => (
                    <SettingsSearchResultRow
                      key={hit.item.entry.id}
                      title={hit.item.title}
                      path={hit.item.path}
                      titleRanges={hit.titleRanges}
                      pathRanges={hit.pathRanges}
                      onPress={() => {
                        const destination = hit.item.entry.destination;
                        if (destination.kind === 'page') goPage(destination.page, destination.focus);
                        else nav.push(destination.screen, destination.params);
                      }}
                    />
                  ))
                )}
              </SettingsCard>
            ) : (
              <>
                <SettingsStatusCard
                  ready={problem === null}
                  readyLabel={settingsText('status.ready')}
                  title={problem ? settingsText(problem.titleKey) : ''}
                  detail={problem ? settingsText(problem.detailKey) : ''}
                  fixLabel={settingsText('status.fix')}
                  onFix={fixProblem}
                />
                {HOME_GROUPS.map((group) => {
                  const rows = homeRowsOf(group.id).filter((row) => settingsRequirementMet(row.requires, have));
                  if (rows.length === 0) return null;
                  return (
                    <React.Fragment key={group.id}>
                      <SettingsGroupTitle text={settingsText(group.titleKey)} />
                      <SettingsCard>
                        {rows.map((row, index) => renderHomeRow(row, index === 0))}
                      </SettingsCard>
                    </React.Fragment>
                  );
                })}
                {/* 独立卡：少用的总闸 */}
                <SettingsCard>
                  <SettingsRow
                    first
                    icon={HOME_MASTER_SWITCH.icon}
                    title={settingsText(HOME_MASTER_SWITCH.titleKey)}
                    trailing="switch"
                    checked={paused === true}
                    busy={pauseBusy || paused === null}
                    onValueChange={(value) => void togglePaused(value)}
                    accessibilityLabel={settingsText(HOME_MASTER_SWITCH.titleKey)}
                  />
                </SettingsCard>
                {/* 独立卡：关于 */}
                <SettingsCard>
                  {renderHomeRow(HOME_ABOUT_ROW, true)}
                </SettingsCard>
              </>
            )}
          </ScrollView>
          </Animated.View>
        </View>
      </SettingsFocusContext.Provider>
    );
  }
  const guided = Boolean(onModelVerified);
  return (
    <SettingsFocusContext.Provider value={focusContext}>
    <View style={styles.root}>
    {!guided && <Header title={settingsPageTitle(currentPage)} onBack={back} />}
    <Animated.View style={slideStyle}>
    <ScrollView
      ref={settingsScrollRef}
      innerViewRef={settingsContentRef}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {currentPage === 'packs' && <ToolPackPanel />}
      {currentPage === 'persona' && <>
        <View style={[styles.groupedCard, { marginTop: tv.space.md }]}>
          {renderInsetRow({
            key: 'persona-memory',
            icon: '❖',
            title: '记忆',
            accessibilityLabel: `打开 ${displayName} 记忆`,
            onPress: () => nav.push('AgentMemory'),
            divider: false,
          })}
        </View>
        <SoulPersonaEditor />
      </>}
      {currentPage === 'model' && <>
      {!guided && <>
        <View style={styles.noticeBox}>
          <View style={styles.noticeDot} />
          <Text style={styles.notice}>
            密钥仅加密保存在本机，仅在对话或自检时请求服务商。
          </Text>
        </View>

        <SectionLabel text="多服务商 / 密钥池" />
        <View style={styles.card}>
          <View style={styles.profileRowHeader}>
            <Text style={styles.capTitle}>已配置密钥（{(profilesState?.profiles ?? []).length}）</Text>
            <Pressable
              onPress={startNewProfile}
              disabled={busy || fetchingCatalog}
              accessibilityRole="button"
              accessibilityLabel="新建模型方案"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>＋ 添加密钥</Text>
            </Pressable>
          </View>
          <View style={styles.profileChipWrap}>
            {(profilesState?.profiles ?? []).map((item) => {
              const isEditing = editingProfileId === item.id;
              const isActive = profilesState?.activeProfileId === item.id;
              const modelCount = (item.enabledModels?.length ?? 0) || (item.model ? 1 : 0);
              return (
                <View key={item.id} style={styles.profileChipRow}>
                  <Pressable
                    onPress={() => void switchProfile(item.id)}
                    disabled={busy || fetchingCatalog}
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
                      {modelCount > 1 ? ` · ${modelCount}模` : ''}
                      {isActive ? ' · 当前' : ''}
                    </Text>
                  </Pressable>
                  {(profilesState?.profiles.length ?? 0) > 1 ? (
                    <Pressable
                      onPress={() => confirmDeleteProfile(item)}
                      disabled={busy || fetchingCatalog}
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
            每个服务商与 API Key 独立加密保存；启用多个模型后，可在聊天输入框下方一键秒切。
          </Text>
        </View>
      </>}
        <SectionLabel text="选择服务商" />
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
          {guided ? <Pressable accessibilityRole="button" onPress={() => setShowProviders(value => !value)} style={{ marginTop: 10 }}><Text style={styles.softCardBtnText}>{showProviders ? '收起服务商列表' : '更多服务商'}</Text></Pressable> : <Text style={styles.hint}>{activePreset.description}</Text>}
        </View>

        <SectionLabel text="连接服务商" />
        <View style={styles.card}>
          {activePresetId === 'custom' ? (
            <>
              <Text style={[styles.label, { marginTop: 0 }]}>服务地址</Text>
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
            </>
          ) : null}

          <View style={[styles.keyRow, activePresetId !== 'custom' ? { marginTop: 0 } : null]}>
            <Text style={[styles.label, activePresetId !== 'custom' ? { marginTop: 0 } : null]}>API Key</Text>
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
              placeholder={hasKey ? '留空沿用已保存密钥；填入新密钥可替换' : activePreset.keyPlaceholder}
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

          <View style={styles.connectActionRow}>
            <Pressable
              onPress={() => void connectAndFetchModels()}
              disabled={fetchingCatalog || busy}
              accessibilityRole="button"
              accessibilityLabel="连接并自动拉取可用模型"
              accessibilityState={{ disabled: fetchingCatalog || busy }}
              style={[styles.primaryBtn, styles.primaryFullBtn, fetchingCatalog || busy ? styles.muted : null]}
            >
              <Text style={styles.primaryText}>
                {fetchingCatalog ? '正在连接并拉取模型…' : '一键连接并拉取模型'}
              </Text>
            </Pressable>
          </View>
          <Text style={styles.hint}>
            填入密钥后一键连接：自动拉取该服务商全部可用模型并默认全部启用，同时在后台完成看图与工具能力自检。
          </Text>

          {!guided ? (
            <>
              <Pressable
                onPress={() => setAdvancedOpen((prev) => !prev)}
                accessibilityRole="button"
                accessibilityLabel={advancedOpen ? '收起高级设置（高级 ▾）' : '展开高级设置（高级 ▸）'}
                accessibilityState={{ expanded: advancedOpen }}
                style={styles.advancedToggle}
              >
                <OpticalCapsule
                  height={32}
                  kind="trailing-icon"
                  trailingGlyph={advancedOpen ? '▾' : '▸'}
                  label="高级"
                  fontSize={tv.type.xs + 0.5}
                  style={{ backgroundColor: tv.colors.fillControl }}
                  textStyle={styles.advancedToggleText}
                  glyphStyle={styles.advancedToggleText}
                />
                <Text style={styles.advancedSummary} numberOfLines={1}>
                  协议 · 地址 · 名称{hasCustomHeaders ? ' · 已设请求头' : ''}
                </Text>
              </Pressable>
              {advancedOpen ? (
                <View style={styles.advancedBox}>
                  <Text style={[styles.label, { marginTop: 0 }]}>备注名称</Text>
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

                  {activePresetId !== 'custom' ? (
                    <>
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
                    </>
                  ) : null}

                  <Text style={styles.label}>自定义请求头（选填）</Text>
                  <TextInput
                    style={styles.input}
                    value={customHeaders}
                    onChangeText={(value) => {
                      setCustomHeaders(value);
                      setSaved(false);
                    }}
                    placeholder={hasCustomHeaders ? '留空沿用已保存请求头；输入新 JSON 覆盖' : '{"X-Custom-Header":"value"}'}
                    placeholderTextColor={tv.colors.textFaint}
                    autoCapitalize="none"
                    autoCorrect={false}
                    secureTextEntry
                    accessibilityLabel="自定义请求头 JSON"
                  />
                </View>
              ) : null}
            </>
          ) : null}
        </View>

        {catalogNotice ? (
          <View style={styles.noticeBox}>
            <View style={styles.noticeDot} />
            <Text style={styles.notice}>{catalogNotice}</Text>
          </View>
        ) : null}

        {availableModels.length > 0 ? (
          <>
            <SectionLabel text={`可用模型（已启用 ${enabledModels.length} / ${availableModels.length}）`} />
            <View style={styles.card}>
              <View style={styles.catalogToolbar}>
                <TextInput
                  style={[styles.input, styles.catalogSearchInput]}
                  value={modelFilter}
                  onChangeText={setModelFilter}
                  placeholder="筛选模型名称…"
                  placeholderTextColor={tv.colors.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel="筛选已拉取的模型"
                />
                <Pressable
                  onPress={selectAllCatalogModels}
                  accessibilityRole="button"
                  accessibilityLabel="全选模型"
                  style={styles.softCardBtn}
                >
                  <Text style={styles.softCardBtnText}>全选</Text>
                </Pressable>
                <Pressable
                  onPress={invertCatalogModels}
                  accessibilityRole="button"
                  accessibilityLabel="反选模型"
                  style={styles.softCardBtn}
                >
                  <Text style={styles.softCardBtnText}>反选</Text>
                </Pressable>
              </View>
              <Text style={styles.hint}>
                已默认全勾，轻点取消不需要的模型即可；勾选中的模型会出现在聊天快捷切换池。
              </Text>
              <View style={styles.catalogList}>
                {filteredAvailableModels.slice(0, 60).map((item) => {
                  const checked = enabledModels.includes(item);
                  const isCurrent = model.trim() === item;
                  const spec = getModelThinkingSpec(protocol, item);
                  return (
                    <Pressable
                      key={item}
                      onPress={() => toggleCatalogModel(item)}
                      accessibilityRole="checkbox"
                      accessibilityLabel={`启用模型 ${item}`}
                      accessibilityState={{ checked }}
                      style={[styles.catalogRow, checked ? styles.catalogRowChecked : null]}
                    >
                      <View style={[styles.checkboxBox, checked ? styles.checkboxBoxChecked : null]}>
                        {checked ? <Text style={styles.checkboxMark}>✓</Text> : null}
                      </View>
                      <View style={styles.catalogRowMain}>
                        <Text style={styles.catalogModelId} numberOfLines={1}>
                          {item}
                        </Text>
                        <View style={styles.catalogBadges}>
                          {isCurrent ? (
                            <View style={styles.catalogActivePill}>
                              <Text style={styles.catalogActivePillText}>当前</Text>
                            </View>
                          ) : null}
                          {spec.mode !== 'none' ? (
                            <View style={styles.catalogThinkPill}>
                              <Text style={styles.catalogThinkPillText}>
                                {spec.mode === 'fixed_on' ? '内置思考' : '支持思考'}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </View>
                    </Pressable>
                  );
                })}
                {filteredAvailableModels.length > 60 ? (
                  <Text style={styles.hint}>
                    还有 {filteredAvailableModels.length - 60} 个模型，请输入关键词缩小筛选范围。
                  </Text>
                ) : null}
              </View>
            </View>
          </>
        ) : null}

        {(catalogFallback || availableModels.length === 0 || advancedOpen) ? (
          <>
            <SectionLabel text="默认模型" />
            <View style={styles.card}>
              <Text style={[styles.label, { marginTop: 0 }]}>模型名</Text>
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
          </>
        ) : null}

        {!guided && activeThinkingSpec.mode === 'fixed_on' ? (
          <>
            <SectionLabel text="思考强度" />
            <View style={styles.card}>
              <Text style={styles.capTitle}>{activeThinkingSpec.label}</Text>
              <Text style={styles.hint}>{activeThinkingSpec.hint}</Text>
            </View>
          </>
        ) : !guided && visibleThinkingOptions.length > 0 ? (
          <>
            <SectionLabel text={activeThinkingSpec.label || '思考强度'} />
            <View style={styles.card}>
              <View style={styles.effortRow}>
                {visibleThinkingOptions.map((opt) => {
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
                {(visibleThinkingOptions.find((item) => item.value === thinkingEffort) ?? visibleThinkingOptions[0]).hint}
              </Text>
            </View>
          </>
        ) : null}

        {!guided ? (
          <>
            <SectionLabel text="任务执行步数" />
            <View style={styles.card}>
              <Text style={styles.capTitle}>单次任务最大步数</Text>
              <Text style={styles.hint}>复杂搜集任务可使用更长预算。当前上限 {maxSteps} 步，支持 10–200 步。</Text>
              <View style={styles.presetGrid}>
                {([['标准', 48], ['长任务', 80], ['深度', 120]] as const).map(([label, value]) => (
                  <Pressable
                    key={value}
                    onPress={() => void saveMaxSteps(value)}
                    accessibilityRole="button"
                    accessibilityLabel={label + ' ' + value + ' 步'}
                    style={[styles.presetChip, maxSteps === value ? styles.presetChipActive : null]}
                  >
                    <Text style={[styles.presetName, maxSteps === value ? styles.presetNameActive : null]}>{label}</Text>
                    <Text style={[styles.presetBadge, maxSteps === value ? styles.presetBadgeActive : null]}>{value} 步</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.label}>自定义步数</Text>
              <TextInput
                value={stepDraft}
                onChangeText={value => { setStepDraft(value.replace(/[^0-9]/g, '').slice(0, 3)); setStepError(null); }}
                onSubmitEditing={() => void saveMaxSteps(Number(stepDraft))}
                onBlur={() => void saveMaxSteps(Number(stepDraft))}
                keyboardType="number-pad"
                returnKeyType="done"
                accessibilityLabel="自定义最大执行步数"
                style={styles.input}
              />
              {stepError ? <Text style={styles.inlineError}>{stepError}</Text> : null}
            </View>
          </>
        ) : null}

        {error ? <Text style={styles.error}>{error}</Text> : null}
        {saved ? <Text style={styles.saved}>✓ 设置已保存，返回主页即可开始对话。</Text> : null}

        {probeResult ? (
          <View
            style={[
              styles.probeOkCard,
              !probeResult.ok ? styles.probeErrCard : null,
            ]}
            accessibilityLiveRegion="polite"
          >
            <View style={styles.probeHeaderRow}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: probeResult.ok ? tv.colors.success : tv.colors.danger },
                ]}
              />
              <Text style={[styles.probeOkTitle, !probeResult.ok ? { color: tv.colors.danger } : null]}>
                {probeResult.ok ? '连接正常 · ' + probeResult.latencyMs + ' ms' : probeResult.errorCode === 'timeout' ? '连接超时' : '连接失败'}
              </Text>
            </View>
            <View style={styles.probeBadgeRow}>
              <View
                style={[
                  styles.probeCapBadge,
                  {
                    backgroundColor:
                      probeResult.vision === 'supported'
                        ? tv.colors.successWash
                        : probeResult.vision === 'unsupported'
                          ? tv.colors.warningWash
                          : tv.colors.fillControl,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.probeCapText,
                    {
                      color:
                        probeResult.vision === 'supported'
                          ? tv.colors.success
                          : probeResult.vision === 'unsupported'
                            ? tv.colors.warning
                            : tv.colors.textSecondary,
                    },
                  ]}
                >
                  {probeResult.vision === 'supported' ? '✓ 支持看图' : probeResult.vision === 'unsupported' ? '不支持看图' : '看图能力待确认'}
                </Text>
              </View>
              <View
                style={[
                  styles.probeCapBadge,
                  {
                    backgroundColor:
                      probeResult.tools === 'supported'
                        ? tv.colors.successWash
                        : probeResult.tools === 'unsupported'
                          ? tv.colors.warningWash
                          : tv.colors.fillControl,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.probeCapText,
                    {
                      color:
                        probeResult.tools === 'supported'
                          ? tv.colors.success
                          : probeResult.tools === 'unsupported'
                            ? tv.colors.warning
                            : tv.colors.textSecondary,
                    },
                  ]}
                >
                  {probeResult.tools === 'supported' ? '✓ 支持工具调用' : probeResult.tools === 'unsupported' ? '不支持工具调用' : '工具调用能力待确认'}
                </Text>
              </View>
            </View>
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
          {!guided && (
            <Pressable
              onPress={confirmClear}
              disabled={busy || fetchingCatalog}
              accessibilityRole="button"
              accessibilityLabel="清除模型设置"
              style={[styles.dangerBtn, busy || fetchingCatalog ? styles.muted : null]}
            >
              <Text style={styles.dangerText}>清除</Text>
            </Pressable>
          )}
          <Pressable
            onPress={() => void testConnection()}
            disabled={probing || busy || fetchingCatalog}
            accessibilityRole="button"
            accessibilityLabel="测试模型连接"
            accessibilityState={{ disabled: probing || busy || fetchingCatalog }}
            style={[styles.secondaryBtn, probing || busy || fetchingCatalog ? styles.muted : null]}
          >
            <Text style={styles.secondaryText}>{probing ? '自检中…' : '能力自检'}</Text>
          </Pressable>
          <Pressable
            onPress={() => void save()}
            disabled={busy || fetchingCatalog}
            accessibilityRole="button"
            accessibilityLabel="保存模型设置"
            accessibilityState={{ disabled: busy || fetchingCatalog }}
            style={[styles.primaryBtn, busy || fetchingCatalog ? styles.muted : null]}
          >
            <Text style={styles.primaryText}>{busy ? '保存中…' : guided ? '保存并继续' : '保存设置'}</Text>
          </Pressable>
        </View>
      {!guided && <>
        <SectionLabel text="联网搜索" />
        <View style={styles.card}>
          <Text style={[styles.label, { marginTop: 0 }]}>触发模式</Text>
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
            <Pressable
              onPress={() => void probeWebSearch()}
              disabled={webProbing || webBusy}
              accessibilityRole="button"
              accessibilityLabel="测试联网搜索"
              style={[styles.secondaryBtn, webProbing || webBusy ? styles.muted : null]}
            >
              <Text style={styles.secondaryText}>{webProbing ? '测试中…' : '测试搜索'}</Text>
            </Pressable>
            <Pressable
              onPress={() => void saveWebSearch(false)}
              disabled={webBusy}
              accessibilityRole="button"
              accessibilityLabel="保存联网设置"
              style={[styles.primaryBtn, webBusy ? styles.muted : null]}
            >
              <Text style={styles.primaryText}>{webBusy ? '保存中…' : '保存联网设置'}</Text>
            </Pressable>
          </View>
        </View>
      </>}
      </>}
      {currentPage === 'appearance' && <>
        <BrandSettingsPanel focusKey={FOCUS_KEYS.BRAND} />

        <SectionLabel text="外观主题" />
        <View style={styles.card}>
          {focusTheme.overlay}
          <SlideSegmented<ThemeMode>
            options={THEME_OPTIONS}
            value={tv.mode}
            onChange={(next) => tv.setMode(next)}
            accessibilityLabel="选择应用外观主题"
          />
          <Text style={styles.hint}>暖白柔和护眼，深色适配暗夜阅读。</Text>
        </View>

        <SectionLabel text="交互手感" />
        <View style={styles.card}>
          <View style={styles.approvalHead}>
            {focusHaptics.overlay}
            <Text style={[styles.capTitle, { flex: 1 }]}>交互触感反馈</Text>
            <Switch value={hapticsEnabled} {...switchColors(tv.colors, hapticsEnabled)} accessibilityLabel="交互触感反馈" testID="agent-haptics-enabled"
              onValueChange={next => { setHapticsEnabled(next); void setHapticEnabled(next).then(() => { if (next) haptic('tick'); }); }} />
          </View>
          {hapticsEnabled ? (
            <View style={{ marginTop: tv.space.md, gap: tv.space.sm }}>
              {focusHapticIntensity.overlay}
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
          <Text style={styles.hint}>按机型马达手感调节震动强度。</Text>
        </View>
      </>}
      {currentPage === 'safety' && <>
        <View style={[styles.groupedCard, { marginTop: tv.space.md }]}>
          {renderInsetRow({
            key: 'safety-history',
            icon: '◴',
            title: '任务历史',
            accessibilityLabel: '打开任务历史',
            onPress: () => nav.push('AgentHistory'),
            divider: false,
          })}
        </View>
        <SectionLabel text="审批策略" />
        <View style={styles.card}>
          <View style={styles.approvalList}>
            {focusApproval.overlay}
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
        </View>
        {/* 危险开关：各自独立成卡 + 一条脚注 */}
        <DangerSwitchCard
          title={settingsText('danger.wechat.title')}
          footnote={settingsText('danger.wechat.footnote')}
          checked={allowWeChatFileTransfer}
          busy={savingWeChatPermission}
          focusKey={FOCUS_KEYS.WECHAT_TRANSFER}
          accessibilityLabel={settingsText('danger.wechat.title')}
          accessibilityHint={settingsText('danger.wechat.hint')}
          testID="agent-allow-wechat-file-transfer"
          onValueChange={(allowed) =>
            enableDanger(
              DANGEROUS_SWITCHES.find((item) => item.id === 'wechatFileTransfer'),
              allowed,
              (value) => void toggleWeChatFileTransfer(value),
            )
          }
        />
      </>}
      {currentPage === 'access' && <>
        <View style={[styles.groupedCard, { marginTop: tv.space.md }]}>
          {renderInsetRow({
            key: 'access-quickpass',
            icon: '✓',
            title: '快捷通过',
            accessibilityLabel: '管理快捷通过',
            onPress: () => nav.push('QuickPass'),
            divider: false,
          })}
          {renderInsetRow({
            key: 'access-playbooks',
            icon: '▤',
            title: '应用手册',
            accessibilityLabel: '打开应用手册',
            onPress: () => nav.push('AgentPlaybooks'),
            divider: true,
          })}
        </View>
        <AppAccessPanel />
      </>}
      {currentPage === 'phone' && <>
        <SettingsGroupTitle text={settingsText('group.phoneCommon')} />
        <SettingsCard style={{ marginTop: tv.space.md }}>
          <SettingsRow
            first
            icon="☷"
            title={settingsText('item.accessibility')}
            trailing="arrow"
            focusKey={FOCUS_KEYS.ACCESSIBILITY}
            onPress={openAccessibility}
          />
          <SettingsRow
            icon="▣"
            title={settingsText('item.background')}
            trailing="arrow"
            onPress={() => nav.push('BackgroundDisplay')}
          />
          <AssistantSettings
            active={active}
            focusKey={FOCUS_KEYS.ASSISTANT}
            first={false}
            onStatusChange={setDefaultAssistant}
          />
        </SettingsCard>

        <SettingsGroupTitle text={settingsText('group.phonePreferences')} />
        <AppAccessPanel section="phone" />
        <AgentScreenOffNotice />
        {phoneError && <Text style={styles.inlineError}>{phoneError}</Text>}

        <SettingsGroupTitle text={settingsText('group.phoneDiagnostics')} />
        <PhoneHealthChecklist
          modelConfigured={configured}
          modelSummary={
            configured ? `${profileName || model.trim()} · ${PROTOCOL_LABELS[protocol]}` : null
          }
          phone={phone}
          onAction={handleHealthAction}
          onRefresh={() => void loadPhone()}
          focusKeys={healthFocusKeys}
        />
      </>}
      {currentPage === 'advanced' && <>
        <SectionLabel text="电脑协同" />
        <View style={styles.card}>
          <View style={styles.capRow}>
            <View style={styles.capMain}>
              <Text style={styles.capTitle}>远程 MCP 服务</Text>
              <Text style={styles.capSub}>
                挂载电脑 MCP 节点，写操作仍逐次审批。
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
                离线验证读写审批闭环与悬浮胶囊。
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
              <Text style={styles.capTitle}>Linux 沙箱</Text>
              <Text style={styles.capSub}>
                内置离线 Alpine + Python 3 沙箱，开箱即用。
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
            <Text style={styles.hint}>受控浏览网页，支持登录接管与工作区联动。</Text>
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
              {focusLegacyClient.overlay}
              <Text style={styles.capTitle}>旧版 dsh 客户端</Text>
              <Text style={styles.hint}>
                需要连接旧版电脑工作区时从这里进入。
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
          当前状态：{configured ? `已配置（${model.trim()}）` : '尚未完成模型与 Key 配置'}。
        </Text>
        <View style={[styles.groupedCard, { marginTop: tv.space.md }]}>
          {focusDiagnostics.overlay}
          {renderInsetRow({
            key: 'advanced-diag',
            icon: '▣',
            title: '副屏连接参数与诊断',
            accessibilityLabel: '查看副屏连接参数与诊断',
            onPress: () => nav.push('BackgroundDisplay', { diagnostics: true }),
            divider: false,
          })}
        </View>
        <Text style={styles.footnote}>界面版本 {APP_VERSION}</Text>
      </>}
      {currentPage === 'data' && <>
        <LocalConfigurationPanel showPause={false} focusKeys={{ files: FOCUS_KEYS.OUTPUTS, backup: FOCUS_KEYS.BACKUP }} />
      </>}
      {currentPage === 'phoneData' && <>
        <PhoneDataPermissions status={phone?.phoneData} refresh={loadPhone} />
        {phoneError && <Text style={styles.inlineError}>{phoneError}</Text>}
      </>}
      {currentPage === 'about' && <>
        <SettingsCard style={{ marginTop: tv.space.md }}>
          <SettingsRow
            first
            icon="ⓘ"
            title={settingsText('about.version')}
            trailing="value"
            value={APP_VERSION}
            focusKey={FOCUS_KEYS.VERSION}
            onPress={() => goPage('advanced')}
          />
          <SettingsRow
            icon="⚙"
            title={settingsText('row.advanced')}
            trailing="arrow"
            onPress={() => goPage('advanced')}
          />
        </SettingsCard>
        <Text style={styles.footnote}>界面版本 {APP_VERSION}</Text>
      </>}
      </ScrollView>
    </Animated.View>
    </View>
    </SettingsFocusContext.Provider>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    groupedCard: {
      marginHorizontal: HIG_INSET_MARGIN,
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
    },
    groupRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: HIG_ROW_MIN_HEIGHT,
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 10,
      gap: HIG_ICON_GAP,
    },
    groupIconTile: {
      width: HIG_ICON_TILE_SIZE,
      height: HIG_ICON_TILE_SIZE,
      borderRadius: HIG_ICON_TILE_RADIUS,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    groupIcon: {
      color: C.brand,
      fontSize: 15,
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    groupTitle: {
      flex: 1,
      minWidth: 0,
      color: C.text,
      fontSize: HIG_ROW_TITLE_SIZE,
      fontWeight: '500',
    },
    groupValue: {
      color: C.textTertiary,
      fontSize: HIG_ROW_VALUE_SIZE,
      maxWidth: '38%',
      textAlign: 'right',
    },
    groupChevron: {
      color: C.textFaint,
      fontSize: 18,
      fontWeight: '400',
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    insetIconDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: C.border,
      marginLeft: HIG_ICON_ROW_DIVIDER_INSET,
    },
    insetDotDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: C.border,
      marginLeft: HIG_DOT_ROW_DIVIDER_INSET,
    },
    healthRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: HIG_ROW_MIN_HEIGHT,
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 10,
      gap: HIG_DOT_GAP,
    },
    healthDot: {
      width: HIG_DOT_SIZE,
      height: HIG_DOT_SIZE,
      borderRadius: HIG_DOT_SIZE / 2,
    },
    healthStatusText: {
      color: C.textTertiary,
      fontSize: HIG_ROW_VALUE_SIZE,
      fontWeight: '500',
    },
    healthStatusReady: {
      color: C.success,
    },
    healthStatusAction: {
      color: C.brand,
    },
    root: { flex: 1, backgroundColor: C.bg },
    content: { paddingBottom: tv.space.xxxl },
    noticeBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      marginHorizontal: HIG_INSET_MARGIN,
      marginTop: tv.space.md,
      padding: tv.space.md,
      borderRadius: higConcentricRadius(HIG_GROUP_RADIUS, 4),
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
      marginHorizontal: HIG_INSET_MARGIN,
      padding: HIG_ROW_PADDING_H,
      borderRadius: HIG_GROUP_RADIUS,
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
      ...capsuleContainerStyle({ height: 28, kind: 'text-only', fontSize: tv.type.micro + 0.5 }),
      backgroundColor: C.fillControl,
    },
    modelChipActive: {
      backgroundColor: C.accentWash,
    },
    modelChipText: {
      ...capsuleTextStyle(tv.type.micro + 0.5),
      color: C.textSecondary,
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
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.success,
      gap: 8,
    },
    probeErrCard: {
      borderColor: C.danger,
    },
    probeHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    probeBadgeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    probeCapBadge: {
      ...capsuleContainerStyle({ height: 28, kind: 'text-only', fontSize: tv.type.xs }),
    },
    probeCapText: {
      ...capsuleTextStyle(tv.type.xs),
      fontWeight: '600',
    },
    probeOkTitle: {
      color: C.success,
      fontSize: tv.type.sm,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    probeOkPreview: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: 18,
    },
    connectActionRow: {
      marginTop: tv.space.md,
    },
    primaryFullBtn: {
      width: '100%',
      minHeight: 46,
    },
    advancedToggle: {
      marginTop: tv.space.md,
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: tv.space.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      gap: 8,
    },
    advancedToggleText: {
      color: C.brand,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
    },
    advancedSummary: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      flexShrink: 1,
    },
    advancedBox: {
      marginTop: tv.space.sm,
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    catalogToolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    catalogSearchInput: {
      flex: 1,
      minHeight: 42,
    },
    catalogList: {
      marginTop: tv.space.sm,
      gap: 6,
    },
    catalogRow: {
      minHeight: 46,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    catalogRowChecked: {
      backgroundColor: C.brandWash,
      borderColor: C.accentDim,
    },
    checkboxBox: {
      width: 22,
      height: 22,
      borderRadius: 6,
      borderWidth: 1.5,
      borderColor: C.borderStrong,
      backgroundColor: C.surfaceElevated,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkboxBoxChecked: {
      borderColor: C.brand,
      backgroundColor: C.brand,
    },
    checkboxMark: {
      color: C.onBrand,
      fontSize: 13,
      fontWeight: '700',
    },
    catalogRowMain: {
      flex: 1,
      minWidth: 0,
      gap: 3,
    },
    catalogModelId: {
      color: C.text,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
      fontFamily: 'monospace',
    },
    catalogBadges: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    catalogActivePill: {
      ...capsuleContainerStyle({ height: 20, kind: 'text-only', fontSize: tv.type.micro }),
      backgroundColor: C.brand,
    },
    catalogActivePillText: {
      ...capsuleTextStyle(tv.type.micro),
      color: C.onBrand,
      fontWeight: '700',
    },
    catalogThinkPill: {
      ...capsuleContainerStyle({ height: 20, kind: 'text-only', fontSize: tv.type.micro }),
      backgroundColor: C.fillControl,
    },
    catalogThinkPillText: {
      ...capsuleTextStyle(tv.type.micro),
      color: C.textSecondary,
      fontWeight: '600',
    },
    probeFailWrap: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.sm,
    },
    actions: {
      ...HIG_ACTION_ROW,
      marginHorizontal: HIG_INSET_MARGIN,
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
    refreshRow: { ...HIG_ACTION_ROW, marginTop: tv.space.md },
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
      ...capsuleContainerStyle({ height: 34, kind: 'leading-icon', leadingSlot: 'dot', leadingSize: 6, fontSize: tv.type.xs }),
      maxWidth: 220,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    profileChipEditing: {
      borderColor: C.accent,
    },
    profileChipText: {
      ...capsuleTextStyle(tv.type.xs),
      color: C.text,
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
      ...capsuleTextStyle(14),
      color: C.danger,
      fontWeight: '700',
      transform: [{ translateY: -0.5 }],
    },
    effortRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    effortChip: {
      ...capsuleContainerStyle({ height: 34, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.fillControl,
    },
    effortChipText: {
      ...capsuleTextStyle(tv.type.xs),
      color: C.textSecondary,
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
    muted: { opacity: 0.55 },
    footnote: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.lg,
    },
  });
}
