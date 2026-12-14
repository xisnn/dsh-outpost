import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, DeviceEventEmitter, PermissionsAndroid, Platform, type ScrollView } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  agentClient,
  type AgentAttachment,
  type AgentModelSettings,
  type AgentSnapshot,
  type BackgroundDisplayStatus,
  type PhoneCapabilities,
} from '../core/agent';
import { subscribeLivePhoneCapabilities } from '../core/agentCapabilities';
import {
  hydrateModelConnection,
  probeModelConnection,
  setBackgroundStatusLocal,
  setModelSettingsLocal,
  setPhoneCapabilitiesLocal,
} from '../core/agentStore';
import { applyStreamEvent, isTerminalAgentPhase } from '../core/agentStream';
import { consumePendingSkillDraft } from '../core/agentSkills';
import { mergeCapsuleAttachments } from '../core/capsuleDraft';
import { getThreadDraft, saveThreadDraft } from '../core/draftStore';
import {
  ONBOARDING_KEY,
  ONBOARDING_STATE_KEY,
  completeOnboardingStep,
  deferOnboardingStep,
  initialOnboardingState,
  migrateOnboarding,
  modelConnectionReady,
  parseOnboardingState,
  phoneOperationReady,
  recomputeOnboarding,
  wizardResume,
  wizardStepAfter,
  type ModelConnectionRecord,
  type OnboardingState,
  type Progress,
} from '../core/onboarding';
import { rureaR21 } from '../core/rureaR21';
import {
  acknowledgeSharedMessage,
  listSharedMessages,
  subscribeSharedMessages,
} from '../core/shareIntake';
import { appendVoiceTranscript } from '../core/voiceHold';

export const CONSENT_KEY = 'agent_consent_v1';
const isAppForeground = () => AppState.currentState === 'active';

export interface ButlerOnboardingState {
  progress: Progress | null;
  consent: boolean | null;
  state: OnboardingState | null;
}

export function useAgentButlerIntake(params: {
  active: boolean;
  visible: boolean;
  foreground: boolean;
  setForeground: (fg: boolean) => void;
  reduceMotion: boolean;
  maxDraft: number;
  maxStagedAttachments: number;
  draft: string;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  stagedAttachments: AgentAttachment[];
  setStagedAttachments: React.Dispatch<React.SetStateAction<AgentAttachment[]>>;
  liveComposerRef: React.MutableRefObject<{ text: string; files: AgentAttachment[] }>;
  selectedThreadRef: React.MutableRefObject<string | null>;
  autoStartRef: React.MutableRefObject<boolean>;
  scrollRef: React.RefObject<ScrollView | null>;
  attentionCardYRef: React.MutableRefObject<{ approval: number; handoff: number }>;
  snapshot: AgentSnapshot | null;
  setSnapshot: (update: React.SetStateAction<AgentSnapshot | null>) => void;
  settings: AgentModelSettings | null;
  modelConnection: ModelConnectionRecord | null;
  connectionLoaded: boolean;
  phone: PhoneCapabilities | null;
  background: BackgroundDisplayStatus | null;
  overlayAttention: boolean;
  patchUi: (patch: Record<string, unknown>) => void;
  bumpComposerFocus: () => void;
  setFollowing: (follow: boolean) => void;
  persistCurrentDraft: (text: string, files: AgentAttachment[]) => void;
  acceptStaged: (origin: string | null, items: AgentAttachment[]) => void;
  handleDraftChange: (next: string) => void;
  voiceResult: (text: string, sendNow: boolean) => void;
  openVoiceCall: () => void;
  reportError: (source: 'read' | 'action', failure: unknown) => void;
  showDialog: (title: string, message: string, buttons?: Array<{ text: string; style?: 'cancel' | 'destructive' | 'default'; onPress?: () => void }>) => void;
  nav: { push: (screen: string, params?: Record<string, unknown>) => void; popToRoot: () => void };
  refresh: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshThread: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  refreshStorage: () => Promise<void>;
  refreshPhone: () => Promise<void>;
  refreshBackground: () => Promise<void>;
  checkPendingSkillLaunch: () => Promise<void>;
  ensureAutoStart: () => Promise<void>;
}) {
  const {
    active,
    visible,
    foreground,
    setForeground,
    reduceMotion,
    maxDraft,
    maxStagedAttachments,
    draft,
    setDraft,
    stagedAttachments,
    setStagedAttachments,
    liveComposerRef,
    selectedThreadRef,
    autoStartRef,
    scrollRef,
    attentionCardYRef,
    snapshot,
    setSnapshot,
    settings,
    modelConnection,
    connectionLoaded,
    phone,
    background,
    overlayAttention,
    patchUi,
    bumpComposerFocus,
    setFollowing,
    persistCurrentDraft,
    acceptStaged,
    handleDraftChange,
    voiceResult,
    openVoiceCall,
    reportError,
    showDialog,
    nav,
    refresh,
    refreshSettings,
    refreshThread,
    refreshSessions,
    refreshStorage,
    refreshPhone,
    refreshBackground,
    checkPendingSkillLaunch,
    ensureAutoStart,
  } = params;

  const [onboarding, setOnboarding] = useState<ButlerOnboardingState>({
    progress: null,
    consent: null,
    state: null,
  });

  const shareIntakeBusyRef = useRef(false);
  const overlayIntakeRef = useRef(false);

  const persistOnboarding = useCallback((next: OnboardingState) => {
    setOnboarding((prev) => ({ ...prev, state: next }));
    void AsyncStorage.setItem(ONBOARDING_STATE_KEY, JSON.stringify(next)).catch(() => undefined);
  }, []);

  const verifyModelConnection = useCallback(async () => {
    await probeModelConnection();
  }, []);

  // Initial onboarding & store hydration
  useEffect(() => {
    let live = true;
    void Promise.all([
      AsyncStorage.getItem(CONSENT_KEY).catch(() => null),
      AsyncStorage.getItem(ONBOARDING_KEY).catch(() => null),
      AsyncStorage.getItem(ONBOARDING_STATE_KEY).catch(() => null),
      hydrateModelConnection(true),
      agentClient.getModelSettings().catch(() => null),
      agentClient.getPhoneCapabilities().catch(() => null),
      agentClient.backgroundStatus().catch(() => null),
    ]).then(([agreed, saved, stateRaw, record, cfg, caps, bg]) => {
      if (!live) return;
      const consentNow = agreed === '1';
      if (cfg) setModelSettingsLocal(cfg);
      if (caps) setPhoneCapabilitiesLocal(caps);
      if (bg) setBackgroundStatusLocal(bg);
      const facts = {
        consent: consentNow,
        modelVerified: modelConnectionReady(record, cfg),
        phoneReady: phoneOperationReady(caps, bg),
      };
      const parsed = parseOnboardingState(stateRaw);
      const base =
        parsed ??
        migrateOnboarding(saved, { ...facts, modelConfigured: Boolean(cfg?.hasKey && cfg.model) });
      const next = recomputeOnboarding(base, facts);
      void AsyncStorage.setItem(ONBOARDING_STATE_KEY, JSON.stringify(next)).catch(() => undefined);
      setOnboarding({
        consent: consentNow,
        state: next,
        progress: wizardResume(next),
      });
      if (cfg?.hasKey && cfg.model && !modelConnectionReady(record, cfg)) {
        void verifyModelConnection();
      }
    });
    return () => {
      live = false;
    };
  }, [verifyModelConnection]);

  const onboardingFacts = useMemo(
    () => ({
      consent: onboarding.consent === true,
      modelVerified: modelConnectionReady(modelConnection, settings),
      phoneReady: phoneOperationReady(phone, background),
    }),
    [onboarding.consent, modelConnection, settings, phone, background],
  );
  const onboardingFactsReady =
    onboarding.consent !== null &&
    settings !== null &&
    phone !== null &&
    background !== null &&
    connectionLoaded;

  useEffect(() => {
    if (!onboardingFactsReady) return;
    setOnboarding((prev) => {
      if (!prev.state) return prev;
      const next = recomputeOnboarding(prev.state, onboardingFacts);
      if (JSON.stringify(next) === JSON.stringify(prev.state)) return prev;
      void AsyncStorage.setItem(ONBOARDING_STATE_KEY, JSON.stringify(next)).catch(() => undefined);
      return { ...prev, state: next };
    });
  }, [onboardingFactsReady, onboardingFacts]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setForeground(state === 'active');
      if (state === 'active') {
        void refreshSettings();
        void refreshPhone();
        void refreshBackground();
        void verifyModelConnection();
      }
    });
    setForeground(isAppForeground());
    return () => sub.remove();
  }, [refreshSettings, refreshPhone, refreshBackground, setForeground, verifyModelConnection]);

  useEffect(() => {
    if (!visible) return;
    let stopped = false;
    const unsubscribeStream = agentClient.subscribeStream((event) => {
      if (stopped || !isAppForeground()) return;
      if (event.threadId && selectedThreadRef.current && event.threadId !== selectedThreadRef.current) {
        if (
          event.threadChanged ||
          event.phase === 'waiting_user' ||
          isTerminalAgentPhase(event.phase)
        ) {
          void refreshSessions();
        }
        return;
      }
      setSnapshot((prev) => applyStreamEvent(prev, event));
      if (event.threadChanged) {
        void refreshThread();
        void refresh();
        void refreshSessions();
      } else if (isTerminalAgentPhase(event.phase)) {
        void refresh();
      }
    });
    const unsubscribeCapabilities = subscribeLivePhoneCapabilities({
      onUpdate: (cap) => {
        if (!stopped) setPhoneCapabilitiesLocal(cap);
      },
    });
    void refresh();
    void refreshSettings();
    void refreshThread();
    void refreshSessions();
    void refreshStorage();
    void refreshBackground();
    void checkPendingSkillLaunch();
    void ensureAutoStart();
    return () => {
      stopped = true;
      unsubscribeCapabilities();
      unsubscribeStream();
      autoStartRef.current = false;
    };
  }, [
    visible,
    autoStartRef,
    checkPendingSkillLaunch,
    ensureAutoStart,
    refresh,
    refreshBackground,
    refreshSessions,
    refreshSettings,
    refreshStorage,
    refreshThread,
    selectedThreadRef,
    setSnapshot,
  ]);

  // Share intake + pending skill draft
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const absorbShareInbox = async () => {
      if (stopped || !isAppForeground() || shareIntakeBusyRef.current) return;
      shareIntakeBusyRef.current = true;
      try {
        const pendingShares = await listSharedMessages();
        for (const msg of pendingShares) {
          if (stopped) break;
          if (msg.text && msg.text.trim()) {
            setDraft((prev) => {
              const next = (prev ? `${prev}\n${msg.text.trim()}` : msg.text.trim()).slice(0, maxDraft);
              persistCurrentDraft(next, liveComposerRef.current.files);
              return next;
            });
          }
          const shareFiles = [...msg.files, ...(msg.textFile ? [msg.textFile] : [])].slice(
            0,
            maxStagedAttachments,
          );
          if (shareFiles.length > 0) {
            patchUi({ stagingBusy: true });
            try {
              const origin = selectedThreadRef.current;
              const staged = await agentClient.stageAttachments(
                shareFiles.map((f) => ({
                  uri: f.uri,
                  name: f.name,
                  size: f.size,
                  mime: f.mime,
                  kind: f.kind,
                })),
              );
              if (!stopped && staged.length > 0) acceptStaged(origin, staged);
            } finally {
              if (!stopped) patchUi({ stagingBusy: false });
            }
          }
          await acknowledgeSharedMessage(msg.id).catch(() => undefined);
        }
      } catch {
        // Optional Android system Share intake.
      } finally {
        shareIntakeBusyRef.current = false;
      }
    };
    const unsubscribeShare = subscribeSharedMessages(() => {
      void absorbShareInbox();
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void absorbShareInbox();
    });
    void absorbShareInbox();
    const pendingSkill = consumePendingSkillDraft();
    if (pendingSkill) {
      setDraft(pendingSkill);
      persistCurrentDraft(pendingSkill, liveComposerRef.current.files);
      patchUi({ slashTrayOpen: false });
    }
    return () => {
      stopped = true;
      unsubscribeShare();
      sub.remove();
    };
  }, [
    active,
    acceptStaged,
    liveComposerRef,
    maxDraft,
    maxStagedAttachments,
    patchUi,
    persistCurrentDraft,
    selectedThreadRef,
    setDraft,
  ]);

  useEffect(() => {
    if (!visible) return;
    if (snapshot?.runId) void refreshThread();
    if (isTerminalAgentPhase(snapshot?.phase ?? 'idle')) {
      void refreshSessions();
      void refreshBackground();
    }
  }, [visible, snapshot?.runId, snapshot?.phase, refreshThread, refreshSessions, refreshBackground]);

  useEffect(() => {
    if (onboarding.consent) rureaR21.confirmOverlayDataNotice();
  }, [onboarding.consent]);

  // R21 overlay intake
  const handleOverlay = useRef<() => Promise<void>>(async () => {});
  handleOverlay.current = async () => {
    if (!isAppForeground() || overlayIntakeRef.current) return;
    overlayIntakeRef.current = true;
    try {
      const next = await rureaR21.takeOverlayAction(
        maxStagedAttachments - stagedAttachments.length,
        maxDraft - draft.length - (draft ? 1 : 0),
      );
      if (!next) return;
      if (!active) nav.popToRoot();
      if (next.route === 'teach') patchUi({ teachOpen: true });
      else if (next.route === 'people') nav.push('PeopleContext');
      else if (next.route === 'attention') patchUi({ overlayAttention: true });
      else if (next.route === 'mini_apps') nav.push('MiniApps');
      else if (next.route === 'arc_voice') openVoiceCall();
      else if (next.route === 'voice_settings') nav.push('SpeechSettings');
      else if (next.route === 'voice_permission') {
        if (Platform.OS === 'android') {
          void PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO).catch(() => undefined);
        }
        bumpComposerFocus();
      } else if (next.route === 'voice_draft' || next.route === 'voice_send') {
        voiceResult(next.text, next.route === 'voice_send');
      } else if (next.route === 'compose') {
        bumpComposerFocus();
      } else if (next.route === 'assistant') {
        if (next.text) {
          handleDraftChange(appendVoiceTranscript(draft, '当前页面摘要\n' + next.text, maxDraft));
        } else {
          showDialog(
            '页面内容未带入',
            '当前页面受保护、系统未提供内容，或草稿空间已满。你可以直接输入想问的问题。',
          );
        }
        bumpComposerFocus();
      } else if (next.route === 'tray_draft') {
        if (selectedThreadRef.current !== next.sessionId) {
          const saved = getThreadDraft(next.sessionId);
          void saveThreadDraft(
            next.sessionId,
            next.text ? appendVoiceTranscript(saved.text, next.text, maxDraft) : saved.text,
            mergeCapsuleAttachments(saved.files, next.attachments),
          );
          return;
        }
        const mergedFiles = mergeCapsuleAttachments(liveComposerRef.current.files, next.attachments);
        const mergedText = next.text
          ? appendVoiceTranscript(liveComposerRef.current.text, next.text ?? '', maxDraft)
          : liveComposerRef.current.text;
        persistCurrentDraft(mergedText, mergedFiles);
        setStagedAttachments(mergedFiles);
        if (next.text) setDraft(mergedText);
        bumpComposerFocus();
      }
    } catch (failure) {
      reportError('action', failure);
    } finally {
      overlayIntakeRef.current = false;
    }
  };

  useEffect(() => {
    if (foreground) void handleOverlay.current();
    const listener = DeviceEventEmitter.addListener('rureaOverlayAction', () => {
      void handleOverlay.current();
    });
    return () => listener.remove();
  }, [foreground]);

  useEffect(() => {
    if (!overlayAttention || !visible || !(snapshot?.pendingApproval || snapshot?.pendingHandoff)) {
      return;
    }
    setFollowing(false);
    const timer = setTimeout(() => {
      scrollRef.current?.scrollTo({
        y: attentionCardYRef.current[snapshot.pendingApproval ? 'approval' : 'handoff'],
        animated: !reduceMotion,
      });
      patchUi({ overlayAttention: false });
    }, 180);
    return () => clearTimeout(timer);
  }, [
    attentionCardYRef,
    overlayAttention,
    patchUi,
    reduceMotion,
    scrollRef,
    setFollowing,
    snapshot?.pendingApproval,
    snapshot?.pendingHandoff,
    visible,
  ]);

  const agreeConsent = useCallback(() => {
    setOnboarding((prev) => ({ ...prev, consent: true }));
    void AsyncStorage.setItem(CONSENT_KEY, '1').catch(() => undefined);
  }, []);

  const advanceOnboardingAction = useCallback(
    async (defer = false, chatOnly = false) => {
      if (!onboarding.progress || onboarding.progress === 'done') return;
      const step = onboarding.progress;
      const base = onboarding.state ?? initialOnboardingState();
      if (!defer && step === 'welcome') agreeConsent();
      if (!defer && step === 'model') {
        const [, cfg] = await Promise.all([
          hydrateModelConnection(true),
          agentClient.getModelSettings().catch(() => null),
        ]);
        if (cfg) setModelSettingsLocal(cfg);
      }
      const next = defer
        ? deferOnboardingStep(base, step, chatOnly)
        : completeOnboardingStep(base, step);
      persistOnboarding(next);
      if (defer) {
        setOnboarding((prev) => ({ ...prev, progress: 'done' }));
        return;
      }
      if (step === 'model') void refreshSettings();
      if (step === 'phone') {
        void refreshPhone();
        void refreshBackground();
      }
      setOnboarding((prev) => ({ ...prev, progress: wizardStepAfter(next, step) }));
    },
    [
      onboarding.progress,
      onboarding.state,
      agreeConsent,
      persistOnboarding,
      refreshSettings,
      refreshPhone,
      refreshBackground,
    ],
  );

  return {
    onboarding,
    persistOnboarding,
    agreeConsent,
    advanceOnboardingAction,
  };
}
