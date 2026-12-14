import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import { AgentRecoveryCard } from '../components/AgentRecoveryCard';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { OpticalCapsule } from '../components/OpticalCapsule';
import { SlideSegmented } from '../components/SlideSegmented';
import { SectionLabel } from '../components/ui';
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
  type AgentStepSettings,
  type AgentThinkingEffort,
  type AgentWebSearchMode,
  type AgentWebSearchProvider,
  type AgentWebSearchSettings,
  type AgentWebSearchTestResult,
} from '../core/agent';
import { THINKING_EFFORT_OPTIONS } from '../core/agentR4';
import { classifyAgentFailure } from '../core/agentRecovery';
import {
  setModelConnectionRecord,
  setModelProfilesLocal,
  setModelSettingsLocal,
} from '../core/agentStore';
import {
  detectProviderPreset,
  MODEL_PROVIDER_PRESETS,
  WEB_SEARCH_MODE_OPTIONS,
  WEB_SEARCH_PROVIDER_PRESETS,
  type ModelProviderPreset,
  type WebSearchProviderPreset,
} from '../core/agentUi';
import { getModelThinkingSpec } from '../core/modelThinking';
import { connectionRecordFor } from '../core/onboarding';
import { haptic } from '../design/haptics';
import { useTheme } from '../design/theme';
import type { SettingsStyles } from './AgentSettingsStyles';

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

export interface SettingsInitialModelBundle {
  revision: number;
  settings: AgentModelSettings | null;
  profiles: AgentModelProfilesState | null;
  searchCfg: AgentWebSearchSettings | null;
  stepCfg: AgentStepSettings | null;
}

export interface SettingsModelSummary {
  ready: boolean;
  model: string;
  profileName: string;
  protocol: AgentProtocol;
  approvalMode?: AgentApprovalMode;
}

export function AgentSettingsModelPage({
  guided,
  styles,
  initialBundle,
  onModelVerified,
  onSummaryChange,
}: {
  guided: boolean;
  styles: SettingsStyles;
  initialBundle: SettingsInitialModelBundle | null;
  onModelVerified?: () => void;
  onSummaryChange: (summary: SettingsModelSummary) => void;
}) {
  const showDialog = useDialog();
  const tv = useTheme();

  const [profilesState, setProfilesState] = useState<AgentModelProfilesState | null>(null);
  const [editingProfileId, setEditingProfileId] = useState<string | null>('default');
  const [profileName, setProfileName] = useState('默认方案');
  const [thinkingEffort, setThinkingEffort] = useState<AgentThinkingEffort>('auto');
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
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [maxSteps, setMaxSteps] = useState(80);
  const [stepDraft, setStepDraft] = useState('80');
  const [stepError, setStepError] = useState<string | null>(null);

  // 联网搜索设置（独立 Keystore 凭据；SearXNG / 自定义端点折叠进单层「高级」）
  const [webMode, setWebMode] = useState<AgentWebSearchMode>('auto');
  const [webProvider, setWebProvider] = useState<AgentWebSearchProvider>('free_auto');
  const [webCustomUrl, setWebCustomUrl] = useState('');
  const [webApiKey, setWebApiKey] = useState('');
  const [webShowKey, setWebShowKey] = useState(false);
  const [webHasKey, setWebHasKey] = useState(false);
  const [webAllowLanHttp, setWebAllowLanHttp] = useState(false);
  const [webAdvancedOpen, setWebAdvancedOpen] = useState(false);
  const [webBusy, setWebBusy] = useState(false);
  const [webProbing, setWebProbing] = useState(false);
  const [webSaved, setWebSaved] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);
  const [webProbeResult, setWebProbeResult] = useState<AgentWebSearchTestResult | null>(null);

  const probeRevision = useRef(0);
  const syncedBundleRevision = useRef(-1);
  const invalidateProbe = useCallback(() => {
    probeRevision.current += 1;
  }, []);

  useEffect(() => {
    invalidateProbe();
    setProbeResult(null);
    setProbing(false);
    return () => {
      invalidateProbe();
    };
  }, [protocol, baseUrl, model, apiKey, editingProfileId, invalidateProbe]);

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
    const nextEnabled = enabled.length > 0 ? enabled : profile.model ? [profile.model] : [];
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

  // Synchronously hydrate form state when a newly loaded bundle arrives so both
  // real mounts and synchronous componentHarness tests see populated values immediately.
  if (initialBundle && syncedBundleRevision.current !== initialBundle.revision) {
    syncedBundleRevision.current = initialBundle.revision;
    const { settings, profiles, searchCfg, stepCfg } = initialBundle;
    if (stepCfg) {
      const value = Math.max(10, Math.min(200, Number(stepCfg.maxSteps) || 80));
      setMaxSteps(value);
      setStepDraft(String(value));
    }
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
      const active =
        profiles.profiles.find((item) => item.id === profiles.activeProfileId) ??
        profiles.profiles[0] ??
        null;
      if (active) {
        applyProfileToForm(active);
        setThinkingEffort(profiles.thinkingEffort ?? active.thinkingEffort ?? 'auto');
      }
    } else if (settings) {
      setProtocol(settings.protocol);
      setBaseUrl(settings.baseUrl || PROTOCOL_DEFAULT_BASE[settings.protocol]);
      setModel(settings.model);
      setHasKey(settings.hasKey);
      if (settings.thinkingEffort) setThinkingEffort(settings.thinkingEffort);
    }
  }

  const effectiveProfile =
    initialBundle?.profiles?.profiles.find((p) => p.id === initialBundle.profiles?.activeProfileId) ??
    initialBundle?.profiles?.profiles[0] ??
    null;
  const effectiveBaseUrl =
    baseUrl === PROTOCOL_DEFAULT_BASE.OPENAI_COMPAT && !model && effectiveProfile?.baseUrl
      ? effectiveProfile.baseUrl
      : baseUrl;
  const effectiveProtocol = !model && effectiveProfile?.protocol ? effectiveProfile.protocol : protocol;
  const effectiveModel = model || effectiveProfile?.model || '';
  const effectiveHasKey = hasKey || Boolean(effectiveProfile?.hasKey);

  const activePresetId = useMemo(
    () => (customSelected ? 'custom' : detectProviderPreset(effectiveProtocol, effectiveBaseUrl)),
    [effectiveProtocol, effectiveBaseUrl, customSelected],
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

  const syncStoreSettings = useCallback(
    (nextProfiles: AgentModelProfilesState | null, activeProfile: AgentModelProfile | null) => {
      setModelProfilesLocal(nextProfiles);
      if (activeProfile) {
        setModelSettingsLocal({
          supported: true,
          protocol: activeProfile.protocol,
          baseUrl: activeProfile.baseUrl,
          model: activeProfile.model,
          hasKey: activeProfile.hasKey,
          activeProfileId: activeProfile.id,
          thinkingEffort: nextProfiles?.thinkingEffort ?? activeProfile.thinkingEffort,
          approvalMode: nextProfiles?.approvalMode,
        });
        onSummaryChange({
          ready: activeProfile.hasKey && Boolean(activeProfile.model.trim()),
          model: activeProfile.model,
          profileName: activeProfile.name,
          protocol: activeProfile.protocol,
          approvalMode: nextProfiles?.approvalMode,
        });
      }
    },
    [onSummaryChange],
  );

  const probeAndRecord = useCallback(
    async (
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
      await setModelConnectionRecord(record);
      return result;
    },
    [],
  );

  const switchProfile = useCallback(
    async (profileId: string) => {
      setBusy(true);
      setError(null);
      try {
        const next = await agentClient.selectModelProfile(profileId);
        setProfilesState(next);
        const active =
          next.profiles.find((item) => item.id === next.activeProfileId) ??
          next.profiles.find((item) => item.id === profileId) ??
          null;
        if (active) {
          applyProfileToForm(active);
          setThinkingEffort(next.thinkingEffort ?? active.thinkingEffort ?? 'auto');
          syncStoreSettings(next, active);
          if (active.hasKey) {
            void probeAndRecord(active.protocol, active.baseUrl, active.model, active.id, null);
          } else {
            await setModelConnectionRecord(null);
          }
        }
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setBusy(false);
      }
    },
    [applyProfileToForm, probeAndRecord, syncStoreSettings],
  );

  const confirmDeleteProfile = useCallback(
    (profile: AgentModelProfile) => {
      showDialog('删除模型方案', `确定删除「${profile.name}」并清除其加密凭据？`, [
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
                  next.profiles.find((item) => item.id === next.activeProfileId) ?? next.profiles[0] ?? null;
                if (active) {
                  applyProfileToForm(active);
                  syncStoreSettings(next, active);
                } else {
                  startNewProfile();
                  setModelProfilesLocal(next);
                  await setModelConnectionRecord(null);
                }
              } catch (failure) {
                setError(String((failure as Error)?.message ?? failure));
              } finally {
                setBusy(false);
              }
            })();
          },
        },
      ]);
    },
    [applyProfileToForm, showDialog, startNewProfile, syncStoreSettings],
  );

  const chooseThinkingEffort = useCallback(
    async (nextEffort: AgentThinkingEffort) => {
      setThinkingEffort(nextEffort);
      setSaved(false);
      if (editingProfileId && editingProfileId === profilesState?.activeProfileId) {
        try {
          const next = await agentClient.setThinkingEffort(nextEffort);
          setProfilesState(next);
          setModelProfilesLocal(next);
        } catch {
          // Will also persist on explicit save.
        }
      }
    },
    [editingProfileId, profilesState?.activeProfileId],
  );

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
      setWebAdvancedOpen(false);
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
      setModelProfilesLocal(next);
    } catch (failure) {
      setWebError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  const saveWebSearch = useCallback(
    async (clearKey = false) => {
      const trimmedUrl = webCustomUrl.trim();
      if (webProvider === 'searxng' && !trimmedUrl) {
        setWebAdvancedOpen(true);
        setWebError('请展开「高级」填写 SearXNG 实例地址');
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
        if (prof) {
          setProfilesState(prof);
          setModelProfilesLocal(prof);
        }
      } catch (failure) {
        setWebError(String((failure as Error)?.message ?? failure));
      } finally {
        setWebBusy(false);
      }
    },
    [
      activeWebPreset.name,
      activeWebPreset.requiresKey,
      webAllowLanHttp,
      webApiKey,
      webCustomUrl,
      webHasKey,
      webMode,
      webProvider,
    ],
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

  const save = useCallback(async () => {
    const url = effectiveBaseUrl.trim();
    const name = effectiveModel.trim() || enabledModels[0] || '';
    const displayLabel =
      profileName.trim() ||
      (activePreset.id !== 'custom' ? activePreset.name : '') ||
      name ||
      '自定义服务商';
    if (!cloudBaseUrlAllowed(url)) {
      setError('服务地址必须使用 HTTPS；仅本地测试可用 localhost / 127.0.0.1');
      return;
    }
    if (!name) {
      setError('请先拉取可用模型或手动填写模型名');
      return;
    }
    if (!effectiveHasKey && !apiKey.trim()) {
      setError('请填写 API Key');
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const finalEnabled =
        enabledModels.length > 0
          ? enabledModels.includes(name)
            ? enabledModels
            : [name, ...enabledModels]
          : [name];
      const finalAvailable =
        availableModels.length > 0
          ? Array.from(new Set([...availableModels, ...finalEnabled]))
          : finalEnabled;
      const nextState = await agentClient.saveModelProfileV2({
        id: editingProfileId,
        name: displayLabel,
        protocol: effectiveProtocol,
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
        syncStoreSettings(nextState, active);
      }
      setHasKey(savedHasKey);
      setApiKey('');
      setCustomHeaders('');
      setShowDraftKey(false);
      if (effectiveHasKey && !apiKey.trim() && !savedHasKey) {
        setError('服务商地址已变更，原 API Key 已清除；请重新填写后再运行云端任务');
        setSaved(false);
      } else {
        setSaved(true);
        if (savedHasKey && onModelVerified) {
          const probe = await probeAndRecord(effectiveProtocol, url, name, active?.id ?? editingProfileId ?? null, null);
          if (probe.ok) onModelVerified();
          else setError('模型连接未通过，请检查密钥与模型权限后重试');
        }
      }
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, [
    activePreset.id,
    activePreset.name,
    apiKey,
    availableModels,
    customHeaders,
    editingProfileId,
    effectiveBaseUrl,
    effectiveHasKey,
    effectiveModel,
    effectiveProtocol,
    enabledModels,
    onModelVerified,
    probeAndRecord,
    profileName,
    syncStoreSettings,
    thinkingEffort,
  ]);

  const connectAndFetchModels = useCallback(async () => {
    const url = effectiveBaseUrl.trim();
    if (!cloudBaseUrlAllowed(url)) {
      setError('服务地址必须使用 HTTPS；仅本地测试可用 localhost / 127.0.0.1');
      return;
    }
    if (!effectiveHasKey && !apiKey.trim()) {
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
        protocol: effectiveProtocol,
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
      const preferred =
        (effectiveModel.trim() && allIds.includes(effectiveModel.trim()) ? effectiveModel.trim() : null) ??
        (activePreset.defaultModel && allIds.includes(activePreset.defaultModel) ? activePreset.defaultModel : null) ??
        allIds[0];
      const displayLabel =
        profileName.trim() && profileName !== '默认方案' && profileName !== '新服务商'
          ? profileName.trim()
          : (activePreset.id !== 'custom' ? activePreset.name : '') || preferred;
      const nextState = await agentClient.saveModelProfileV2({
        id: editingProfileId,
        name: displayLabel,
        protocol: effectiveProtocol,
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
        syncStoreSettings(nextState, savedProfile);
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
          const probe = await probeAndRecord(effectiveProtocol, url, preferred, savedProfile.id, null);
          if (probe.ok) onModelVerified();
          else setCatalogNotice('模型列表已保存，但连接测试未通过，请检查密钥与模型权限后重试');
        } else {
          void probeAndRecord(effectiveProtocol, url, preferred, savedProfile.id, null);
        }
      }
    } catch (failure) {
      setCatalogFallback(true);
      setCatalogNotice(String((failure as Error)?.message ?? failure) || '拉取模型列表失败，可手动填写模型名');
    } finally {
      setFetchingCatalog(false);
    }
  }, [
    activePreset.defaultModel,
    activePreset.id,
    activePreset.name,
    apiKey,
    customHeaders,
    editingProfileId,
    effectiveBaseUrl,
    effectiveHasKey,
    effectiveModel,
    effectiveProtocol,
    onModelVerified,
    probeAndRecord,
    profileName,
    syncStoreSettings,
    thinkingEffort,
  ]);

  const persistEnabledModels = useCallback(
    async (nextEnabled: string[], nextAvailable: string[]) => {
      if (nextEnabled.length === 0) {
        setError('至少保留 1 个已启用模型');
        return;
      }
      setError(null);
      setEnabledModels(nextEnabled);
      if (!nextEnabled.includes(effectiveModel.trim())) {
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
          const cur = updated.profiles.find((p) => p.id === editingProfileId) ?? null;
          if (cur) {
            setModel(cur.model);
            syncStoreSettings(updated, cur);
          }
        } catch (failure) {
          setError(String((failure as Error)?.message ?? failure));
        }
      }
    },
    [editingProfileId, effectiveModel, profilesState?.profiles, syncStoreSettings],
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
    () => getModelThinkingSpec(effectiveProtocol, effectiveModel),
    [effectiveProtocol, effectiveModel],
  );
  const visibleThinkingOptions = useMemo(
    () => THINKING_EFFORT_OPTIONS.filter((opt) => activeThinkingSpec.tiers.includes(opt.value)),
    [activeThinkingSpec.tiers],
  );

  const testConnection = useCallback(async () => {
    const url = effectiveBaseUrl.trim();
    const name = effectiveModel.trim();
    if (!cloudBaseUrlAllowed(url)) {
      setError('Base URL 必须使用 HTTPS；只有 localhost / 127.0.0.1 可用 HTTP 做本地测试');
      return;
    }
    if (!name) {
      setError('请先填写模型名后再测试连接');
      return;
    }
    await probeAndRecord(effectiveProtocol, url, name, editingProfileId ?? null, apiKey.trim() || null);
  }, [apiKey, editingProfileId, effectiveBaseUrl, effectiveModel, effectiveProtocol, probeAndRecord]);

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
      setModelProfilesLocal(next);
      setModelSettingsLocal(null);
      await setModelConnectionRecord(null);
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
      onSummaryChange({
        ready: false,
        model: '',
        profileName: '默认方案',
        protocol: 'OPENAI_COMPAT',
      });
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, [onSummaryChange]);

  const confirmClear = useCallback(() => {
    showDialog(
      '清除模型设置？',
      '本机 Keystore 中的 API Key 也会删除；下次运行云端任务前需要重新填写。',
      [
        { text: '取消', style: 'cancel' },
        { text: '清除', style: 'destructive', onPress: () => void clear() },
      ],
    );
  }, [clear, showDialog]);

  return (
    <>
      {!guided && (
        <>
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
        </>
      )}

      <SectionLabel text="选择服务商" />
      <View style={styles.card}>
        <View style={styles.presetGrid}>
          {MODEL_PROVIDER_PRESETS.filter(
            (preset, i) => !guided || showProviders || i < 2 || preset.id === activePresetId || preset.id === 'custom',
          ).map((preset) => {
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
                {!guided && (
                  <Text style={[styles.presetBadge, selected ? styles.presetBadgeActive : null]}>
                    {preset.badge}
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
        {guided ? (
          <Pressable accessibilityRole="button" onPress={() => setShowProviders((value) => !value)} style={{ marginTop: 10 }}>
            <Text style={styles.softCardBtnText}>{showProviders ? '收起服务商列表' : '更多服务商'}</Text>
          </Pressable>
        ) : (
          <Text style={styles.hint}>{activePreset.description}</Text>
        )}
      </View>

      <SectionLabel text="连接服务商" />
      <View style={styles.card}>
        {activePresetId === 'custom' ? (
          <>
            <Text style={[styles.label, { marginTop: 0 }]}>服务地址</Text>
            <TextInput
              style={styles.input}
              value={effectiveBaseUrl}
              onChangeText={(value) => {
                setBaseUrl(value);
                setSaved(false);
                setProbeResult(null);
              }}
              placeholder={PROTOCOL_DEFAULT_BASE[effectiveProtocol]}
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
                { backgroundColor: effectiveHasKey ? tv.colors.success : tv.colors.textFaint },
              ]}
            />
            <Text style={[styles.keyState, effectiveHasKey ? styles.keySaved : null]}>
              {effectiveHasKey ? '已加密保存在本机' : '未保存'}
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
            placeholder={effectiveHasKey ? '留空沿用已保存密钥；填入新密钥可替换' : activePreset.keyPlaceholder}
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
                  value={effectiveProtocol}
                  onChange={chooseProtocol}
                  accessibilityLabel="云端模型接口协议"
                />
                <Text style={styles.hint}>{PROTOCOL_LABELS[effectiveProtocol]}</Text>

                {activePresetId !== 'custom' ? (
                  <>
                    <Text style={styles.label}>Base URL</Text>
                    <TextInput
                      style={styles.input}
                      value={effectiveBaseUrl}
                      onChangeText={(value) => {
                        setBaseUrl(value);
                        setSaved(false);
                        setProbeResult(null);
                      }}
                      placeholder={PROTOCOL_DEFAULT_BASE[effectiveProtocol]}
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
                const isCurrent = effectiveModel.trim() === item;
                const spec = getModelThinkingSpec(effectiveProtocol, item);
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

      {catalogFallback || availableModels.length === 0 || advancedOpen ? (
        <>
          <SectionLabel text="默认模型" />
          <View style={styles.card}>
            <Text style={[styles.label, { marginTop: 0 }]}>模型名</Text>
            <TextInput
              style={styles.input}
              value={effectiveModel}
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
                  const picked = effectiveModel.trim() === candidate;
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
              onChangeText={(value) => {
                setStepDraft(value.replace(/[^0-9]/g, '').slice(0, 3));
                setStepError(null);
              }}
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
          style={[styles.probeOkCard, !probeResult.ok ? styles.probeErrCard : null]}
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
          <Text style={styles.probeOkPreview}>
            {!probeResult.ok || probeResult.vision === 'unknown' || probeResult.tools === 'unknown'
              ? '请检查连接后重新测试。'
              : probeResult.tools === 'supported'
                ? probeResult.vision === 'supported'
                  ? '可用模式 · 图文与工具任务'
                  : '可用模式 · 文字与结构化工具任务'
                : probeResult.vision === 'supported'
                  ? '可用模式 · 图片问答与文字对话'
                  : '可用模式 · 文字对话'}
          </Text>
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

      {!guided && (
        <>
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
                      {webHasKey ? '已加密保存在本机' : activeWebPreset.requiresKey ? '需填写' : '可选'}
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

                {/* 单层「高级」折叠：SearXNG 实例地址、自定义端点与局域网 HTTP */}
                <Pressable
                  onPress={() => setWebAdvancedOpen((prev) => !prev)}
                  accessibilityRole="button"
                  accessibilityLabel={webAdvancedOpen ? '收起搜索高级设置（高级 ▾）' : '展开搜索高级设置（高级 ▸）'}
                  accessibilityState={{ expanded: webAdvancedOpen }}
                  style={styles.advancedToggle}
                >
                  <OpticalCapsule
                    height={32}
                    kind="trailing-icon"
                    trailingGlyph={webAdvancedOpen ? '▾' : '▸'}
                    label="高级"
                    fontSize={tv.type.xs + 0.5}
                    style={{ backgroundColor: tv.colors.fillControl }}
                    textStyle={styles.advancedToggleText}
                    glyphStyle={styles.advancedToggleText}
                  />
                  <Text style={styles.advancedSummary} numberOfLines={1}>
                    {webProvider === 'searxng' ? 'SearXNG 实例地址 · 局域网 HTTP' : '自定义请求端点'}
                  </Text>
                </Pressable>
                {webAdvancedOpen ? (
                  <View style={styles.advancedBox}>
                    <Text style={[styles.label, { marginTop: 0 }]}>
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
                  </View>
                ) : null}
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
        </>
      )}
    </>
  );
}
