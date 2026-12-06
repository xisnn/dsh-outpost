export const settingsGroups = {
  model: ['✧', '模型与搜索'],
  phone: ['▣', '手机与副屏'],
  packs: ['▦', '工具包'],
  persona: ['✎', '人格'],
  safety: ['◇', '安全与审批'],
  access: ['☷', '应用访问'],
  appearance: ['✿', '外观与品牌'],
  advanced: ['⚙', '高级与诊断'],
} as const;

export type SettingsPage = keyof typeof settingsGroups;

export function settingsPage(value: unknown): SettingsPage | undefined {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(settingsGroups, value)
    ? (value as SettingsPage)
    : undefined;
}

export function settingsHealth(
  model: boolean | null,
  accessibility: boolean | null,
  background: boolean | null,
  battery: boolean | null,
) {
  const items = [
    { key: 'model', label: '主模型', ready: model, page: 'model' },
    { key: 'accessibility', label: '无障碍开关', ready: accessibility, page: 'phone' },
    { key: 'background', label: '后台副屏', ready: background, page: 'phone' },
    { key: 'battery', label: '后台保活', ready: battery, page: 'phone' },
  ] as const;
  return { ready: items.every((item) => item.ready === true), items };
}
