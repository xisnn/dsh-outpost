export const ONBOARDING_KEY = ['rurea', 'onboarding', 'v1'].join('.');
export const ONBOARDING_STATE_KEY = ['rurea', 'onboarding', 'state', 'v1'].join('.');
export const MODEL_CONNECTION_KEY = ['rurea', 'model', 'connection', 'v1'].join('.');
export const steps = ['welcome', 'model', 'phone'] as const;
export type OnboardingStep = typeof steps[number];
export type Progress = OnboardingStep | 'done';
export type StepStatus = 'done' | 'deferred' | 'pending';

export interface OnboardingState {
  welcome: StepStatus;
  model: StepStatus;
  phone: StepStatus;
  chatOnly: boolean;
  cardDismissed: boolean;
}

export interface OnboardingFacts {
  consent: boolean;
  modelVerified: boolean;
  phoneReady: boolean;
}

export interface ModelIdentity {
  hasKey?: boolean;
  model?: string;
  baseUrl?: string;
  activeProfileId?: string | null;
}

export interface ModelConnectionRecord {
  ok: boolean;
  profileId: string | null;
  model: string;
  baseUrl: string;
  at: number;
  errorCode?: string | null;
  message?: string | null;
}

const STEP_STATUSES: readonly StepStatus[] = ['done', 'deferred', 'pending'];

export function initialOnboardingState(): OnboardingState {
  return { welcome: 'pending', model: 'pending', phone: 'pending', chatOnly: false, cardDismissed: false };
}

export function parseOnboardingState(raw: string | null): OnboardingState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<OnboardingState>;
    if (!value || typeof value !== 'object') return null;
    for (const step of steps) {
      if (!STEP_STATUSES.includes(value[step] as StepStatus)) return null;
    }
    if (typeof value.chatOnly !== 'boolean' || typeof value.cardDismissed !== 'boolean') return null;
    return {
      welcome: value.welcome as StepStatus,
      model: value.model as StepStatus,
      phone: value.phone as StepStatus,
      chatOnly: value.chatOnly,
      cardDismissed: value.cardDismissed,
    };
  } catch {
    return null;
  }
}

export function parseModelConnectionRecord(raw: string | null): ModelConnectionRecord | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ModelConnectionRecord>;
    if (!value || typeof value !== 'object' || typeof value.ok !== 'boolean') return null;
    if (typeof value.model !== 'string' || typeof value.baseUrl !== 'string' || typeof value.at !== 'number') return null;
    return {
      ok: value.ok,
      profileId: typeof value.profileId === 'string' ? value.profileId : null,
      model: value.model,
      baseUrl: value.baseUrl,
      at: value.at,
      errorCode: typeof value.errorCode === 'string' ? value.errorCode : null,
      message: typeof value.message === 'string' ? value.message : null,
    };
  } catch {
    return null;
  }
}

export function connectionRecordFor(
  result: { ok: boolean; errorCode?: string | null; message?: string | null },
  identity: { profileId?: string | null; model: string; baseUrl: string },
  at: number,
): ModelConnectionRecord {
  return {
    ok: result.ok,
    profileId: identity.profileId ?? null,
    model: identity.model,
    baseUrl: identity.baseUrl,
    at,
    errorCode: result.errorCode ?? null,
    message: result.message ?? null,
  };
}

export function phoneOperationReady(
  caps: { accessibilityConnected?: boolean } | null | undefined,
  background: { builtinPaired?: boolean; connected?: boolean } | null | undefined,
): boolean {
  return Boolean(caps?.accessibilityConnected && (background?.builtinPaired || background?.connected));
}

export function modelConnectionMatches(
  record: ModelConnectionRecord | null | undefined,
  settings: ModelIdentity | null | undefined,
): boolean {
  if (!record || !settings) return false;
  return record.model === (settings.model ?? '') &&
    record.baseUrl === (settings.baseUrl ?? '') &&
    record.profileId === (settings.activeProfileId ?? null);
}

export function modelConnectionReady(
  record: ModelConnectionRecord | null | undefined,
  settings: ModelIdentity | null | undefined,
): boolean {
  return Boolean(settings?.hasKey && settings.model && record?.ok && modelConnectionMatches(record, settings));
}

export function migrateOnboarding(
  saved: string | null,
  facts: OnboardingFacts & { modelConfigured: boolean },
): OnboardingState {
  const state = initialOnboardingState();
  const legacyDone = saved === 'done';
  const beyondWelcome = saved === 'model' || saved === 'phone' || legacyDone;
  state.welcome = facts.consent || beyondWelcome ? 'done' : 'pending';
  state.model = facts.modelVerified ? 'done' : facts.modelConfigured || legacyDone ? 'deferred' : 'pending';
  state.phone = facts.phoneReady ? 'done' : legacyDone ? 'deferred' : 'pending';
  return state;
}

export function recomputeOnboarding(state: OnboardingState, facts: OnboardingFacts): OnboardingState {
  const downgrade = (status: StepStatus, ready: boolean): StepStatus =>
    ready ? 'done' : status === 'pending' ? 'pending' : 'deferred';
  return {
    ...state,
    welcome: downgrade(state.welcome, facts.consent),
    model: downgrade(state.model, facts.modelVerified),
    phone: downgrade(state.phone, facts.phoneReady),
    chatOnly: facts.phoneReady ? false : state.chatOnly,
  };
}

export function wizardResume(state: OnboardingState): Progress {
  if (state.chatOnly || steps.some((step) => state[step] === 'deferred')) return 'done';
  return steps.find((step) => state[step] === 'pending') ?? 'done';
}

export function resumeCardStep(state: OnboardingState): OnboardingStep | null {
  return steps.find((step) => state[step] !== 'done') ?? null;
}

export function completeOnboardingStep(state: OnboardingState, step: OnboardingStep): OnboardingState {
  return {
    ...state,
    [step]: 'done',
    chatOnly: step === 'phone' ? false : state.chatOnly,
    cardDismissed: false,
  };
}

export function deferOnboardingStep(state: OnboardingState, step: OnboardingStep, chatOnly = false): OnboardingState {
  return {
    ...state,
    [step]: 'deferred',
    chatOnly: step === 'phone' ? chatOnly : state.chatOnly,
  };
}

export function wizardStepAfter(state: OnboardingState, current: OnboardingStep): Progress {
  const index = steps.indexOf(current);
  return steps.slice(index + 1).find((step) => state[step] !== 'done') ?? 'done';
}

export function dismissResumeCard(state: OnboardingState): OnboardingState {
  return { ...state, cardDismissed: true };
}

export function greeting(hour: number): string {
  if (hour >= 5 && hour < 12) return '早上好';
  if (hour >= 12 && hour < 18) return '下午好';
  return '晚上好';
}
