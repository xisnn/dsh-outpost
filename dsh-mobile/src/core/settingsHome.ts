/**
 * R27.14 设置首页骨架：5 组 + 3 张独立卡。
 *
 *   搜索框（搜索设置）
 *   总状态卡（只显示第一个问题，带修复按钮）
 *   ├─ 模型（独一组，1 行）
 *   ├─ 能力（8-9 行）
 *   ├─ 偏好（7 行）
 *   ├─ 数据（6-7 行）
 *   └─ 高级（1 行）
 *   [独立卡] 少用的总闸（暂停 Rurea）
 *   [独立卡] 关于（版本号 / 可更新）
 *
 * 两条硬规矩：
 *   - 首页各行**不传静态副标题**（那句不会随状态变化的话不写）；会变的才留在行尾。
 *     行组件仍然支持副标题，只是首页调用点省略，避免影响其他页面的行。
 *   - 行尾只有四种形态（见 settingsLayout.rowTrailingForm），胶囊全首页限一处。
 */

import type { FocusKey } from './settingsFocus';
import { rowTrailingForm, type RowTrailingForm } from './settingsLayout';
import type { SettingsPageId, SettingsRequirement } from './settingsPages';

export type HomeGroupId = 'model' | 'capability' | 'preference' | 'data' | 'advanced';

export const HOME_GROUPS: readonly { id: HomeGroupId; titleKey: string }[] = [
  { id: 'model', titleKey: 'group.model' },
  { id: 'capability', titleKey: 'group.capability' },
  { id: 'preference', titleKey: 'group.preference' },
  { id: 'data', titleKey: 'group.data' },
  { id: 'advanced', titleKey: 'group.advanced' },
];

/** 行尾要画成胶囊时，值由屏幕按行 key 提供。 */
export interface HomeCapsuleValue {
  label: string;
  tone: 'neutral' | 'warn' | 'bad';
}

/** 屏幕按行 key 提供的实时状态（会随状态变化的那种字）。 */
export interface HomeRowState {
  /** 行尾值（value / capsule 形态用） */
  value?: string;
  /** 胶囊形态的档位 */
  capsule?: HomeCapsuleValue;
  /** 值的语气；只有 warn / bad 才上色 */
  tone?: 'neutral' | 'warn' | 'bad';
  /** 开关形态的当前值 */
  checked?: boolean;
  /** 开关形态是否正忙 */
  busy?: boolean;
  /** 只用一个克制的小黄点标记待完成设置，不显示提醒文案 */
  attention?: boolean;
}

export type HomeTarget =
  | { kind: 'page'; page: SettingsPageId; focus?: FocusKey }
  | { kind: 'screen'; screen: string; params?: Record<string, unknown> };

export interface HomeRowDef {
  key: string;
  group: HomeGroupId;
  icon: string;
  titleKey: string;
  trailing: RowTrailingForm;
  target: HomeTarget;
  requires?: SettingsRequirement;
  /** 无障碍读屏用的完整句子；不给就用标题 */
  accessibilityLabelKey?: string;
}

function pageRow(
  key: string,
  group: HomeGroupId,
  icon: string,
  titleKey: string,
  target: HomeTarget,
  shape: { valueHiddenOnHome?: boolean; discreteLevels?: number; needsColor?: boolean } = {},
  requires?: SettingsRequirement,
): HomeRowDef {
  return {
    key,
    group,
    icon,
    titleKey,
    trailing: rowTrailingForm({ hasSubPage: true, ...shape }),
    target,
    requires,
  };
}

/**
 * 首页各行。行尾值全部由屏幕按 key 现算（模型名、沙箱状态、主题、审批档位……），
 * 这里不写任何静态说明文字。
 */
export const HOME_ROWS: readonly HomeRowDef[] = [
  // ── 模型（独一组，1 行）
  pageRow('model', 'model', '✧', 'row.model', { kind: 'page', page: 'model' }, { valueHiddenOnHome: true }),

  // ── 能力（8 行 + 门控 1 行 = 9）
  pageRow('phone', 'capability', '▣', 'row.phone', { kind: 'page', page: 'phone' }),
  pageRow('packs', 'capability', '▦', 'row.packs', { kind: 'page', page: 'packs' }),
  pageRow('access', 'capability', '☷', 'row.access', { kind: 'page', page: 'access' }),
  pageRow('nodes', 'capability', '⌘', 'row.nodes', { kind: 'screen', screen: 'AgentNodes' }),
  pageRow('sandbox', 'capability', '▢', 'row.sandbox', { kind: 'screen', screen: 'AgentSandbox' }, { valueHiddenOnHome: true }),
  pageRow('skills', 'capability', '✦', 'row.skills', {
    kind: 'screen',
    screen: 'AgentWorkspace',
    params: { initialTab: 'skills', manageAllSkills: true },
  }),
  pageRow('workspace', 'capability', '▦', 'row.workspace', {
    kind: 'screen',
    screen: 'AgentWorkspace',
    params: { manageAllSkills: true },
  }),
  pageRow('reminders', 'capability', '◷', 'row.reminders', {
    kind: 'screen',
    screen: 'AgentWorkspace',
    params: { initialTab: 'reminders' },
  }),
  pageRow('speech', 'capability', '♪', 'row.speech', { kind: 'screen', screen: 'SpeechSettings' }, {}, 'speech'),

  // ── 偏好（7 行）
  pageRow('appearance', 'preference', '✿', 'row.appearance', { kind: 'page', page: 'appearance' }),
  pageRow('haptics', 'preference', '≈', 'row.haptics', { kind: 'page', page: 'appearance', focus: 'haptics' }, { valueHiddenOnHome: true }),
  pageRow('persona', 'preference', '✎', 'row.persona', { kind: 'page', page: 'persona' }),
  // 全首页唯一一处胶囊：审批策略是 3 个离散档，且需要颜色区分。
  pageRow('safety', 'preference', '◇', 'row.safety', { kind: 'page', page: 'safety' }, { discreteLevels: 3, needsColor: true }),
  pageRow('quickpass', 'preference', '✓', 'row.quickpass', { kind: 'screen', screen: 'QuickPass' }),
  pageRow('memory', 'preference', '❖', 'row.memory', { kind: 'screen', screen: 'AgentMemory' }),
  pageRow('people', 'preference', '◎', 'row.people', { kind: 'screen', screen: 'PeopleContext' }),

  // ── 数据（6 行）
  pageRow('history', 'data', '◴', 'row.history', { kind: 'screen', screen: 'AgentHistory' }),
  pageRow('playbooks', 'data', '▤', 'row.playbooks', { kind: 'screen', screen: 'AgentPlaybooks' }),
  pageRow('outputs', 'data', '❐', 'row.outputs', { kind: 'page', page: 'data', focus: 'outputs' }),
  pageRow('backup', 'data', '⇪', 'row.backup', { kind: 'page', page: 'data', focus: 'backup' }),
  pageRow('mcplog', 'data', '≡', 'row.mcplog', { kind: 'screen', screen: 'McpCallLog' }),
  pageRow('phoneData', 'data', '☷', 'row.phoneData', { kind: 'page', page: 'phoneData' }, {}, 'phoneData'),

  // ── 高级（1 行）
  pageRow('advanced', 'advanced', '⚙', 'row.advanced', { kind: 'page', page: 'advanced' }),
];

/** 少用的总闸：单独成块放首页下方，不进任何分组。 */
export const HOME_MASTER_SWITCH: HomeRowDef = {
  key: 'pause',
  group: 'advanced',
  icon: 'pause',
  titleKey: 'row.pause',
  trailing: rowTrailingForm({ hasSubPage: false, toggleOnly: true }),
  target: { kind: 'page', page: 'home' },
};

/** 关于：单独成块。行尾是版本号 / 可更新。 */
export const HOME_ABOUT_ROW: HomeRowDef = {
  key: 'about',
  group: 'advanced',
  icon: 'ⓘ',
  titleKey: 'row.about',
  trailing: rowTrailingForm({ hasSubPage: true, valueHiddenOnHome: true }),
  target: { kind: 'page', page: 'about' },
};

export function homeRowsOf(group: HomeGroupId): HomeRowDef[] {
  return HOME_ROWS.filter((row) => row.group === group);
}

/** 首页全部行（含两张独立卡），用于胶囊预算与门控核对。 */
export const ALL_HOME_ROWS: readonly HomeRowDef[] = [
  ...HOME_ROWS,
  HOME_MASTER_SWITCH,
  HOME_ABOUT_ROW,
];
