/**
 * R27.14 前置条件模型（B7）。
 *
 * 命令式 buildList，**顺序即严重度**：
 *   1. blocker   —— 无主模型：挡任务
 *   2. phoneOnly —— 系统太旧 / 无障碍 / 后台副屏：不挡任务，但 phoneReady = false
 *   3. warning   —— 通知关 / 通知被调低 / 焦点可能泄漏：只提示
 *
 * 两条降级链：
 *   - Android 11 及以下只报一个「系统太旧」，不再追问副屏和无障碍；
 *   - 通知总开关关着时只报总开关，不重复报频道问题。
 *
 * 状态卡**只显示第一个问题**，不是问题列表。
 * 改不了也不重要的问题（如焦点泄漏）显式排除在状态卡外，只在相关子页提示。
 */

import type { BackgroundDisplayStatus } from './agent';
import type { SettingsPageId } from './settingsPages';

/** 无障碍三态（不要只做开关两态）。 */
export type AccessibilityState = 'off' | 'enabledNotRunning' | 'on';

export type PreconditionSeverity = 'blocker' | 'phoneOnly' | 'warning';

export type PreconditionFix =
  | { kind: 'page'; page: SettingsPageId; focus?: string }
  | { kind: 'screen'; screen: string; params?: Record<string, unknown> }
  | { kind: 'native'; action: 'openAccessibility' | 'openBattery' | 'openNotifications' }
  | { kind: 'none' };

export interface Precondition {
  id: string;
  severity: PreconditionSeverity;
  titleKey: string;
  detailKey: string;
  fix: PreconditionFix;
  /** 显式排除在状态卡外：改不了也不重要，只在相关子页提示 */
  statusCardExcluded: boolean;
}

export interface PreflightInput {
  /** 主模型配好了吗；null = 还在检查 */
  modelReady: boolean | null;
  /** Build.VERSION.SDK_INT */
  sdkInt: number;
  backgroundIssue: BackgroundIssue | null;
  accessibility: AccessibilityState | null;
  notificationsEnabled: boolean | null;
  notificationChannelMuted: boolean | null;
  /** 焦点可能被其他应用抢走（改不了也不重要） */
  focusMayLeak: boolean;
}

/** 手机操作需要的最低系统版本（无线调试从 Android 11 起，但助手链路要 12）。 */
export const PHONE_MIN_SDK = 31;

/** 显式排除在状态卡外的问题 id。 */
export const STATUS_CARD_EXCLUDED_IDS: readonly string[] = ['focusLeak'];

export type BackgroundIssue = 'pairing' | 'connection';

export function backgroundDisplayIssue(status: BackgroundDisplayStatus): BackgroundIssue | null {
  if (!status.supported || (status.connected && status.displayId > 0)) return null;
  switch (status.state) {
    case 'permission_revoked':
    case 'permission_denied':
    case 'permission_required':
    case 'wireless_connect_required':
    case 'shizuku_not_running':
    case 'shizuku_stopped':
    case 'retry_exhausted':
    case 'disconnected':
    case 'not_running':
    case 'error':
      return 'connection';
    case 'wireless_setup_required':
    case 'idle':
    case 'stopped':
      return status.builtinPaired === false && !status.permissionGranted ? 'pairing' : null;
    default:
      return null;
  }
}

export function buildPreconditions(input: PreflightInput): Precondition[] {
  const list: Precondition[] = [];

  // ── blocker：无主模型，挡任务
  if (input.modelReady === false) {
    list.push({
      id: 'model',
      severity: 'blocker',
      titleKey: 'preflight.model.title',
      detailKey: 'preflight.model.detail',
      fix: { kind: 'page', page: 'model' },
      statusCardExcluded: false,
    });
  }

  // ── phoneOnly：系统太旧 / 无障碍 / 后台副屏
  if (input.sdkInt < PHONE_MIN_SDK) {
    // Android 11 及以下只报这一个，不再追问助手和无障碍。
    list.push({
      id: 'oldSystem',
      severity: 'phoneOnly',
      titleKey: 'preflight.oldSystem.title',
      detailKey: 'preflight.oldSystem.detail',
      fix: { kind: 'none' },
      statusCardExcluded: false,
    });
  } else {
    if (input.accessibility === 'off') {
      list.push({
        id: 'accessibility',
        severity: 'phoneOnly',
        titleKey: 'preflight.accessibility.title',
        detailKey: 'preflight.accessibility.detail',
        fix: { kind: 'native', action: 'openAccessibility' },
        statusCardExcluded: false,
      });
    } else if (input.accessibility === 'enabledNotRunning') {
      list.push({
        id: 'accessibilityStuck',
        severity: 'phoneOnly',
        titleKey: 'preflight.accessibilityStuck.title',
        detailKey: 'preflight.accessibilityStuck.detail',
        fix: { kind: 'native', action: 'openAccessibility' },
        statusCardExcluded: false,
      });
    }
    if (input.backgroundIssue) {
      list.push({
        id: 'backgroundDisplay',
        severity: 'phoneOnly',
        titleKey: 'preflight.background.' + input.backgroundIssue + '.title',
        detailKey: 'preflight.background.' + input.backgroundIssue + '.detail',
        fix: { kind: 'screen', screen: 'BackgroundDisplay' },
        statusCardExcluded: false,
      });
    }
  }

  // ── warning：通知降级链（总开关关着时只报总开关）
  if (input.notificationsEnabled === false) {
    list.push({
      id: 'notifications',
      severity: 'warning',
      titleKey: 'preflight.notifications.title',
      detailKey: 'preflight.notifications.detail',
      fix: { kind: 'native', action: 'openNotifications' },
      statusCardExcluded: false,
    });
  } else if (input.notificationChannelMuted === true) {
    list.push({
      id: 'notificationChannel',
      severity: 'warning',
      titleKey: 'preflight.notificationChannel.title',
      detailKey: 'preflight.notificationChannel.detail',
      fix: { kind: 'native', action: 'openNotifications' },
      statusCardExcluded: false,
    });
  }

  if (input.focusMayLeak) {
    list.push({
      id: 'focusLeak',
      severity: 'warning',
      titleKey: 'preflight.focusLeak.title',
      detailKey: 'preflight.focusLeak.detail',
      fix: { kind: 'none' },
      statusCardExcluded: true,
    });
  }

  return list;
}

/** 手机侧能不能用：有 phoneOnly 问题就不算就绪。 */
export function phoneReady(list: readonly Precondition[]): boolean {
  return !list.some((item) => item.severity === 'phoneOnly');
}

/** 任务能不能跑：有 blocker 就挡。 */
export function blocksTask(list: readonly Precondition[]): boolean {
  return list.some((item) => item.severity === 'blocker');
}

/** 状态卡只显示第一个问题（排除显式不显示的那些）。 */
export function statusCardProblem(list: readonly Precondition[]): Precondition | null {
  return list.find((item) => !item.statusCardExcluded) ?? null;
}

/** 只在相关子页提示、不进状态卡的问题。 */
export function subPageProblems(list: readonly Precondition[]): Precondition[] {
  return list.filter((item) => item.statusCardExcluded);
}
