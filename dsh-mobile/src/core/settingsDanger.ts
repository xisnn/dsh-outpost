/**
 * R27.14 危险开关单独成卡。
 *
 * 规则：
 *   - 默认关的高风险开关各自独立成卡 + 一条脚注；
 *   - 同类低风险开关合并进一张卡；
 *   - 开启前要过确认弹窗的开关在注册表里标 confirmOnEnable（Root 命令这一类）。
 *
 * ## 边界（不要绕过）
 *
 * 「允许改自己设置」「允许操作自己界面」这两个开关**没有做**：
 * Rurea 的 SELF_UI_WRITE_DENIED 是无条件的硬拒（见 ActionSafetyPolicy /
 * BackgroundDirectInputPolicy / OutpostAccessibilityService），
 * 加一个开关把它放行等于削弱既有安全红线。
 * 「Root 命令」「允许外部脚本建定时任务」同样没有做：Rurea 没有对应能力，
 * 也不替用户启动 Shizuku、不代点 su 授权框。
 * 这四项登记在 DEFERRED_DANGER_SWITCHES 里，等拍板后再加。
 */

export interface DangerSwitchDef {
  id: string;
  titleKey: string;
  /** 脚注：这一条为什么单独成卡 */
  footnoteKey: string;
  /** 开启前要过确认弹窗 */
  confirmOnEnable?: boolean;
}

/** 默认关的高风险开关：各自独立成卡。 */
export const DANGEROUS_SWITCHES: readonly DangerSwitchDef[] = [
  {
    id: 'wechatFileTransfer',
    titleKey: 'danger.wechat.title',
    footnoteKey: 'danger.wechat.footnote',
  },
  {
    id: 'accessibilityRepair',
    titleKey: 'danger.repair.title',
    footnoteKey: 'danger.repair.footnote',
  },
];

/** 同类低风险开关：合并进一张卡。 */
export const LOW_RISK_SWITCH_GROUP: readonly DangerSwitchDef[] = [
  { id: 'backgroundAutoMute', titleKey: 'lowrisk.mute.title', footnoteKey: 'lowrisk.group.footnote' },
  { id: 'floatingCapsule', titleKey: 'lowrisk.capsule.title', footnoteKey: 'lowrisk.group.footnote' },
];

/** 还没做的危险开关，和没做的原因。 */
export const DEFERRED_DANGER_SWITCHES: readonly { id: string; reason: string }[] = [
  {
    id: 'rootCommand',
    reason: 'Rurea 没有 Root 命令能力；也不替用户启动 Shizuku、不代点 su 授权框',
  },
  {
    id: 'selfConfig',
    reason: '「允许改自己设置」会放行对 Rurea 自身设置的写入，削弱既有红线，需拍板',
  },
  {
    id: 'selfOperate',
    reason: '「允许操作自己界面」会放行 SELF_UI_WRITE_DENIED，削弱既有红线，需拍板',
  },
  {
    id: 'externalSchedule',
    reason: 'Rurea 没有「外部脚本建定时任务」这条入口',
  },
];

export function dangerSwitchById(id: string): DangerSwitchDef | undefined {
  return DANGEROUS_SWITCHES.find((item) => item.id === id);
}

/** 开启这一条之前要不要先问一句。 */
export function dangerSwitchNeedsConfirm(def: DangerSwitchDef | undefined): boolean {
  return def?.confirmOnEnable === true;
}

/** 危险开关与低风险开关不允许出现在同一张卡里。 */
export function dangerSwitchesShareCard(): boolean {
  const danger = new Set(DANGEROUS_SWITCHES.map((item) => item.id));
  return LOW_RISK_SWITCH_GROUP.some((item) => danger.has(item.id));
}
