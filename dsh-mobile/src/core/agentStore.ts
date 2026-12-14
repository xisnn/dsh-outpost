import { useEffect, useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  agentClient,
  type AgentModelProfilesState,
  type AgentModelSettings,
  type AgentPhase,
  type AgentSessionSummary,
  type AgentSnapshot,
  type AgentThinkingEffort,
  type AgentWebSearchMode,
  type BackgroundDisplayStatus,
  type PhoneCapabilities,
} from './agent';
import {
  connectionRecordFor,
  MODEL_CONNECTION_KEY,
  modelConnectionReady,
  parseModelConnectionRecord,
  type ModelConnectionRecord,
} from './onboarding';
import {
  agentScreenPollIntervals,
  sameBackgroundStatus,
  startAgentScreenPoll,
} from './agentScreenRefresh';

export interface ModelProbeResult {
  ok: boolean;
  latencyMs?: number;
  errorCode?: string | null;
  message?: string | null;
}

export interface AgentStoreState {
  modelSettings: AgentModelSettings | null;
  profiles: AgentModelProfilesState | null;
  connectionRecord: ModelConnectionRecord | null;
  connectionHydrated: boolean;
  phoneCapabilities: PhoneCapabilities | null;
  backgroundStatus: BackgroundDisplayStatus | null;
  sessions: AgentSessionSummary[];
  snapshot: AgentSnapshot | null;
  backgroundFrame: string | null;
  backgroundFrameAt: number | null;
}

export interface ButlerPollingDemand {
  active: boolean;
  phase: AgentPhase;
  hasWorkQueued: boolean;
  background: BackgroundDisplayStatus | null;
  backgroundBusy: boolean;
  sidebarOpen: boolean;
  pipFramePollMs: number | null;
  onSnapshotPoll: () => Promise<void>;
  onBackgroundPoll: () => Promise<void>;
  onSessionsPoll: () => Promise<void>;
  onPipFramePoll: () => Promise<void>;
}

const INITIAL_STATE: AgentStoreState = {
  modelSettings: null,
  profiles: null,
  connectionRecord: null,
  connectionHydrated: false,
  phoneCapabilities: null,
  backgroundStatus: null,
  sessions: [],
  snapshot: null,
  backgroundFrame: null,
  backgroundFrameAt: null,
};

let state: AgentStoreState = { ...INITIAL_STATE };
let connectionHydratePromise: Promise<ModelConnectionRecord | null> | null = null;
let modelProbeInFlight = false;
const listeners = new Set<() => void>();

function patchState(patch: Partial<AgentStoreState>): void {
  let changed = false;
  for (const key of Object.keys(patch) as Array<keyof AgentStoreState>) {
    if (!Object.is(state[key], patch[key])) {
      changed = true;
      break;
    }
  }
  if (!changed) return;
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

export function getAgentStoreSnapshot(): AgentStoreState {
  return state;
}

export function subscribeAgentStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAgentStore(): AgentStoreState {
  return useSyncExternalStore(subscribeAgentStore, getAgentStoreSnapshot, getAgentStoreSnapshot);
}

export function hydrateModelConnection(force = false): Promise<ModelConnectionRecord | null> {
  if (!force && state.connectionHydrated) return Promise.resolve(state.connectionRecord);
  if (connectionHydratePromise) return connectionHydratePromise;
  connectionHydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(MODEL_CONNECTION_KEY);
      const parsed = parseModelConnectionRecord(raw);
      patchState({ connectionRecord: parsed, connectionHydrated: true });
      return parsed;
    } catch {
      patchState({ connectionHydrated: true });
      return state.connectionRecord;
    } finally {
      connectionHydratePromise = null;
    }
  })();
  return connectionHydratePromise;
}

export async function setModelConnectionRecord(
  record: ModelConnectionRecord | null,
): Promise<ModelConnectionRecord | null> {
  patchState({ connectionRecord: record, connectionHydrated: true });
  try {
    if (record) {
      await AsyncStorage.setItem(MODEL_CONNECTION_KEY, JSON.stringify(record));
    } else {
      await AsyncStorage.removeItem(MODEL_CONNECTION_KEY);
    }
  } catch {
    // Keep in-memory store synced even if storage fails.
  }
  return record;
}

/**
 * Single authoritative model connection probe used by both chat and settings screens.
 * Updates both the shared store and `MODEL_CONNECTION_KEY` in AsyncStorage.
 */
export async function probeModelConnection(
  overrideCfg?: AgentModelSettings | null,
  options?: { force?: boolean },
): Promise<{ probe: ModelProbeResult | null; record: ModelConnectionRecord | null }> {
  if (modelProbeInFlight && !options?.force) {
    return { probe: null, record: state.connectionRecord };
  }
  modelProbeInFlight = true;
  try {
    const [cfg, currentRecord] = await Promise.all([
      overrideCfg ? Promise.resolve(overrideCfg) : refreshModelSettings(),
      hydrateModelConnection(true),
    ]);
    if (!cfg?.hasKey || !cfg.model) {
      return { probe: null, record: currentRecord };
    }
    if (!options?.force && modelConnectionReady(currentRecord, cfg)) {
      return { probe: null, record: currentRecord };
    }
    const probe = await agentClient
      .testModelConnection(cfg.protocol, cfg.baseUrl, cfg.model, null)
      .catch(() => ({
        ok: false,
        latencyMs: 0,
        errorCode: 'probe-error',
        message: '模型连接暂时不可用',
      }));
    const record = connectionRecordFor(
      probe,
      {
        profileId: cfg.activeProfileId ?? null,
        model: cfg.model,
        baseUrl: cfg.baseUrl,
      },
      Date.now(),
    );
    await setModelConnectionRecord(record);
    return { probe, record };
  } finally {
    modelProbeInFlight = false;
  }
}

export async function refreshModelSettings(): Promise<AgentModelSettings | null> {
  try {
    const cfg = await agentClient.getModelSettings();
    patchState({ modelSettings: cfg });
    return cfg;
  } catch {
    return state.modelSettings;
  }
}

export async function refreshModelProfiles(): Promise<AgentModelProfilesState | null> {
  try {
    const profiles = await agentClient.listModelProfiles();
    patchState({ profiles });
    return profiles;
  } catch {
    return state.profiles;
  }
}

export async function refreshPhoneCapabilities(): Promise<PhoneCapabilities | null> {
  try {
    const caps = await agentClient.getPhoneCapabilities();
    patchState({ phoneCapabilities: caps });
    return caps;
  } catch {
    return state.phoneCapabilities;
  }
}

export async function refreshBackgroundStatus(): Promise<BackgroundDisplayStatus | null> {
  try {
    const bg = await agentClient.backgroundStatus();
    if (!sameBackgroundStatus(state.backgroundStatus, bg)) {
      patchState({ backgroundStatus: bg });
    }
    return bg;
  } catch {
    return state.backgroundStatus;
  }
}

export async function refreshAgentSessions(): Promise<AgentSessionSummary[]> {
  try {
    const res = await agentClient.sessions();
    const list = res.sessions ?? [];
    patchState({ sessions: list });
    return list;
  } catch {
    return state.sessions;
  }
}

/**
 * Switches the active model profile and synchronously refreshes both
 * `modelSettings` and `MODEL_CONNECTION_KEY` so chat and settings never diverge.
 */
export async function selectAgentProfile(profileId: string): Promise<{
  profiles: AgentModelProfilesState;
  modelSettings: AgentModelSettings | null;
  record: ModelConnectionRecord | null;
}> {
  const profiles = await agentClient.selectModelProfile(profileId);
  patchState({ profiles });
  const modelSettings = await refreshModelSettings();
  let record: ModelConnectionRecord | null = null;
  if (modelSettings?.hasKey && modelSettings.model) {
    const result = await probeModelConnection(modelSettings, { force: true });
    record = result.record;
  } else {
    record = await setModelConnectionRecord(null);
  }
  return { profiles, modelSettings, record };
}

/**
 * Switches the model within a profile and synchronously refreshes both
 * `modelSettings` and `MODEL_CONNECTION_KEY`.
 */
export async function selectAgentProfileModel(
  profileId: string,
  modelId: string,
): Promise<{
  profiles: AgentModelProfilesState;
  modelSettings: AgentModelSettings | null;
  record: ModelConnectionRecord | null;
}> {
  const profiles = await agentClient.selectProfileModel(profileId, modelId);
  patchState({ profiles });
  const modelSettings = await refreshModelSettings();
  let record: ModelConnectionRecord | null = null;
  if (modelSettings?.hasKey && modelSettings.model) {
    const result = await probeModelConnection(modelSettings, { force: true });
    record = result.record;
  } else {
    record = await setModelConnectionRecord(null);
  }
  return { profiles, modelSettings, record };
}

export async function setAgentThinkingEffort(
  effort: AgentThinkingEffort,
): Promise<AgentModelProfilesState> {
  const profiles = await agentClient.setThinkingEffort(effort);
  patchState({
    profiles,
    modelSettings: state.modelSettings
      ? { ...state.modelSettings, thinkingEffort: effort }
      : state.modelSettings,
  });
  return profiles;
}

export async function setAgentWebSearchMode(
  mode: AgentWebSearchMode,
): Promise<AgentModelProfilesState> {
  const profiles = await agentClient.setWebSearchMode(mode);
  patchState({
    profiles,
    modelSettings: state.modelSettings
      ? { ...state.modelSettings, webSearchMode: mode }
      : state.modelSettings,
  });
  return profiles;
}

export function setModelSettingsLocal(modelSettings: AgentModelSettings | null): void {
  patchState({ modelSettings });
}

export function setModelProfilesLocal(profiles: AgentModelProfilesState | null): void {
  patchState({ profiles });
}

export function setPhoneCapabilitiesLocal(phoneCapabilities: PhoneCapabilities | null): void {
  patchState({ phoneCapabilities });
}

export function setBackgroundStatusLocal(backgroundStatus: BackgroundDisplayStatus | null): void {
  if (backgroundStatus && sameBackgroundStatus(state.backgroundStatus, backgroundStatus)) return;
  patchState({ backgroundStatus });
}

export function setSessionsLocal(sessions: AgentSessionSummary[]): void {
  patchState({ sessions });
}

export function setSnapshotLocal(snapshot: AgentSnapshot | null): void {
  patchState({ snapshot });
}

export function setBackgroundFrameLocal(frame: string | null, at: number | null = null): void {
  patchState({ backgroundFrame: frame, backgroundFrameAt: at });
}

/**
 * Unified polling coordinator for the chat butler surface.
 *
 * Hoists all 4 polling loops (snapshot, background display status, sidebar
 * sessions, and PiP frame) out of `AgentButlerScreen` into a single foreground-
 * and focus-aware lifecycle that pauses completely when inactive or backgrounded.
 */
export function useButlerPolling(demand: ButlerPollingDemand): void {
  const {
    active,
    phase,
    hasWorkQueued,
    background,
    backgroundBusy,
    sidebarOpen,
    pipFramePollMs,
    onSnapshotPoll,
    onBackgroundPoll,
    onSessionsPoll,
    onPipFramePoll,
  } = demand;

  const intervals = agentScreenPollIntervals(phase, hasWorkQueued, background, backgroundBusy);
  const { snapshotMs, backgroundMs } = intervals;

  useEffect(() => {
    if (!active) return;

    let appState: AppStateStatus = AppState.currentState ?? 'active';
    const isForeground = () => appState === 'active';
    let cleanups: Array<() => void> = [];

    const stopAll = () => {
      cleanups.forEach((fn) => fn());
      cleanups = [];
    };

    const startLoops = () => {
      stopAll();
      if (!isForeground()) return;

      // 1. Snapshot poll
      cleanups.push(startAgentScreenPoll(onSnapshotPoll, snapshotMs, isForeground));

      // 2. Background display status poll
      cleanups.push(startAgentScreenPoll(onBackgroundPoll, backgroundMs, isForeground));

      // 3. Sidebar sessions poll (only while sidebar drawer is open)
      if (sidebarOpen) {
        cleanups.push(startAgentScreenPoll(onSessionsPoll, 650, isForeground));
      }

      // 4. PiP frame poll (only while PiP is visible & connected with an active cadence)
      if (pipFramePollMs !== null) {
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const loop = async () => {
          if (stopped || !isForeground()) return;
          try {
            await onPipFramePoll();
          } catch {
            // Status polling will surface a disconnected display.
          }
          if (!stopped && isForeground()) {
            timer = setTimeout(() => {
              void loop();
            }, pipFramePollMs);
          }
        };
        void loop();
        cleanups.push(() => {
          stopped = true;
          if (timer) clearTimeout(timer);
        });
      }
    };

    startLoops();

    const sub = AppState.addEventListener('change', (nextState) => {
      const wasForeground = appState === 'active';
      appState = nextState;
      if (nextState === 'active' && !wasForeground) {
        startLoops();
      } else if (nextState !== 'active' && wasForeground) {
        stopAll();
      }
    });

    return () => {
      sub.remove();
      stopAll();
    };
  }, [
    active,
    snapshotMs,
    backgroundMs,
    sidebarOpen,
    pipFramePollMs,
    onSnapshotPoll,
    onBackgroundPoll,
    onSessionsPoll,
    onPipFramePoll,
  ]);
}

export function __resetAgentStoreForTests(): void {
  state = { ...INITIAL_STATE };
  connectionHydratePromise = null;
  modelProbeInFlight = false;
  listeners.forEach((listener) => listener());
}
