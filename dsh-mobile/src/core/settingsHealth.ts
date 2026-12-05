export const settingsGroups = {
  model: ['✧', '模型与联网搜索'], phone: ['▣', '手机操作与后台副屏'],
  packs: ['▦', '能力与工具包'],
  persona: ['✎', '人格（SOUL.md）'],
  safety: ['◇', '安全与审批策略'], access: ['☷', '应用访问与快捷通过'],
  appearance: ['✿', '外观与品牌'], advanced: ['⚙', '高级与诊断'],
} as const;
export type SettingsPage = keyof typeof settingsGroups;
export function settingsPage(value: unknown): SettingsPage | undefined {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(settingsGroups, value) ? value as SettingsPage : undefined;
}
export function settingsHealth(model: boolean | null, accessibility: boolean | null, background: boolean | null, battery: boolean | null) {
  const items = [
    { label: '主模型', ready: model, page: 'model' },
    { label: '无障碍开关', ready: accessibility, page: 'phone' },
    { label: '后台副屏', ready: background, page: 'phone' },
    { label: '后台保活（电池无限制）', ready: battery, page: 'phone' },
  ] as const;
  return { ready: items.every(item => item.ready === true), items };
}
