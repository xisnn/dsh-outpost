/**
 * 设置页分组与就绪清单。
 *
 * `settingsGroups` 从设置页注册表（core/settingsPages）派生：
 * 页面、首页行、搜索索引只有一张表，不会各写一份标题。
 */
import { SETTINGS_PAGES, type SettingsPageId } from './settingsPages';
import { settingsText } from './settingsStrings';

export const settingsGroups = Object.fromEntries(
  SETTINGS_PAGES.filter((page) => page.id !== 'home').map((page) => [
    page.id,
    [page.icon, settingsText(page.titleKey)] as const,
  ]),
) as Record<Exclude<SettingsPageId, 'home'>, readonly [string, string]>;

export type SettingsPage = Exclude<SettingsPageId, 'home'>;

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
