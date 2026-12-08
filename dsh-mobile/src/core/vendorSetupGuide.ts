/**
 * R27.14 手机设置引导页模型（B8：永不卡死）。
 *
 * 无状态纯函数：每次输入变化整体重算，不存中间状态 ——
 * 所以不会出现「进不去下一步」这种状态机卡死的可能。
 *
 * 三条逃生通道：
 *   1. confirmed —— 用户点「已打开，下一步」，当前步直接算完成；
 *   2. skipped   —— 只有无障碍这一步能跳过，其余步骤跳过就没有意义；
 *   3. revisit   —— 清单里前面的步骤随时可以点回去重做。
 *
 * 失败时给出最可能的原因（见 GuideFailure）。
 * 环境完全不可用（开发者选项页打不开、也没有无线调试、助手没在跑）时，
 * 只给一张说明卡，不列走不通的步骤。
 */

import type { AccessibilityState } from './settingsPreflight';

export type GuideStepId = 'accessibility' | 'developer' | 'usb' | 'wireless' | 'pairing';

export const GUIDE_STEP_ORDER: readonly GuideStepId[] = [
  'accessibility',
  'developer',
  'usb',
  'wireless',
  'pairing',
];

/** 只有这一步能跳过。 */
export const SKIPPABLE_STEPS: readonly GuideStepId[] = ['accessibility'];

export type GuideFailure =
  | 'blocked'
  | 'notFound'
  | 'ambiguous'
  | 'otherApp'
  | 'refused'
  | 'turnedBack'
  | 'noPermission';

export const GUIDE_FAILURE_HINT_KEYS: Readonly<Record<GuideFailure, string>> = {
  blocked: 'guide.failure.blocked',
  notFound: 'guide.failure.notFound',
  ambiguous: 'guide.failure.ambiguous',
  otherApp: 'guide.failure.otherApp',
  refused: 'guide.failure.refused',
  turnedBack: 'guide.failure.turnedBack',
  noPermission: 'guide.failure.noPermission',
};

export interface GuideInput {
  /** 系统设置里找得到开发者选项这一页吗 */
  developerOptionsPageAvailable: boolean;
  developerOptionsEnabled: boolean;
  wirelessDebuggingAvailable: boolean;
  wirelessDebuggingEnabled: boolean;
  usbDebuggingEnabled: boolean;
  accessibility: AccessibilityState | null;
  assistantRunning: boolean | null;
  /** 现在还需要配对码吗（无线调试开着且已有配对码时为 false） */
  pairingNeeded: boolean;
  /** 用户点过「已打开，下一步」的步骤 */
  confirmed: readonly GuideStepId[];
  /** 用户跳过的步骤 */
  skipped: readonly GuideStepId[];
  /** 上一次代点失败的原因；没有就是 null */
  lastFailure: GuideFailure | null;
}

export interface GuideStep {
  id: GuideStepId;
  titleKey: string;
  bodyKey: string;
  /** 这一步此刻做完了吗 */
  done: boolean;
  /** 能跳过吗（只有无障碍） */
  canSkip: boolean;
  /** 这一步现在走不通（前置步骤没做） */
  blocked: boolean;
  /** 已经走过的步骤可以点回去重做 */
  revisitable: boolean;
}

export interface GuideModel {
  /** 环境完全不可用：只给一张说明卡，不列步骤 */
  deadEnd: boolean;
  deadEndTitleKey: string;
  deadEndBodyKey: string;
  steps: GuideStep[];
  /** 当前要做的那一步；全部做完为 null */
  currentId: GuideStepId | null;
  /** 失败提示；没有为 null */
  failureHintKey: string | null;
  /** 是否还有需要用户动手的事 */
  finished: boolean;
}

const STEP_COPY: Readonly<Record<GuideStepId, { titleKey: string; bodyKey: string }>> = {
  accessibility: { titleKey: 'guide.step.accessibility.title', bodyKey: 'guide.step.accessibility.body' },
  developer: { titleKey: 'guide.step.developer.title', bodyKey: 'guide.step.developer.body' },
  usb: { titleKey: 'guide.step.usb.title', bodyKey: 'guide.step.usb.body' },
  wireless: { titleKey: 'guide.step.wireless.title', bodyKey: 'guide.step.wireless.body' },
  pairing: { titleKey: 'guide.step.pairing.title', bodyKey: 'guide.step.pairing.body' },
};

export function vendorSetupGuide(input: GuideInput): GuideModel {
  const deadEnd =
    !input.developerOptionsPageAvailable && !input.wirelessDebuggingAvailable && input.assistantRunning !== true;
  if (deadEnd) {
    return {
      deadEnd: true,
      deadEndTitleKey: 'guide.deadEnd.title',
      deadEndBodyKey: 'guide.deadEnd.body',
      steps: [],
      currentId: null,
      failureHintKey: input.lastFailure ? GUIDE_FAILURE_HINT_KEYS[input.lastFailure] : null,
      finished: false,
    };
  }

  const confirmed = new Set(input.confirmed);
  const skipped = new Set(input.skipped);

  const observedDone: Record<GuideStepId, boolean> = {
    accessibility: input.accessibility === 'on' || skipped.has('accessibility'),
    developer: input.developerOptionsEnabled,
    usb: input.usbDebuggingEnabled,
    wireless: input.wirelessDebuggingEnabled,
    pairing: !input.pairingNeeded,
  };

  const steps: GuideStep[] = [];
  let firstOpen: GuideStepId | null = null;
  let previousDone = true;
  for (const id of GUIDE_STEP_ORDER) {
    const done = observedDone[id] || confirmed.has(id);
    const blocked = !previousDone;
    steps.push({
      id,
      titleKey: STEP_COPY[id].titleKey,
      bodyKey: STEP_COPY[id].bodyKey,
      done,
      canSkip: SKIPPABLE_STEPS.includes(id),
      blocked,
      revisitable: false,
    });
    if (!done && firstOpen === null) firstOpen = id;
    previousDone = done;
  }

  // 前面的步骤随时可以点回去重做。
  const currentIndex = firstOpen === null ? steps.length : GUIDE_STEP_ORDER.indexOf(firstOpen);
  steps.forEach((step, index) => {
    step.revisitable = index < currentIndex;
  });

  return {
    deadEnd: false,
    deadEndTitleKey: '',
    deadEndBodyKey: '',
    steps,
    currentId: firstOpen,
    failureHintKey: input.lastFailure ? GUIDE_FAILURE_HINT_KEYS[input.lastFailure] : null,
    finished: firstOpen === null,
  };
}

/** 引导页永远不会把用户关在里面：只要没全做完，就一定还有一步可点或可跳过。 */
export function guideAlwaysHasWayOut(model: GuideModel): boolean {
  if (model.deadEnd) return true; // 说明卡本身就是出路
  if (model.finished) return true;
  if (model.currentId === null) return false;
  const current = model.steps.find((step) => step.id === model.currentId);
  if (!current) return false;
  if (current.blocked) return false;
  return true;
}
