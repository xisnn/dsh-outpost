/**
 * R27.14 设置页注册表：页面、上一层、门控条件。
 *
 * - **只有一张 parent() 表**：顶栏返回和系统返回键共用，depth() 从它递归算出用于滑动方向。
 *   两处各写一套就会漏，返回时直接跳回设置首页。
 * - **门控共用一份枚举**：显示条件和搜索索引用同一个 `settingsRequirementMet`，
 *   能力不在时入口不显示、搜索里也不出现。
 * - **兜底**：能力消失时不允许停在隐藏页，直接降级到上一层。
 */

import { settingsText } from './settingsStrings';

/** 只在某种能力在时才出现的入口；和设置里对应那一行的显示条件一一对应。 */
export type SettingsRequirement = 'speech' | 'phoneData' | 'floatingCapsule';

export const ALL_SETTINGS_REQUIREMENTS: readonly SettingsRequirement[] = [
  'speech',
  'phoneData',
  'floatingCapsule',
];

export type SettingsPageId =
  | 'home'
  | 'model'
  | 'phone'
  | 'packs'
  | 'persona'
  | 'safety'
  | 'access'
  | 'appearance'
  | 'advanced'
  | 'data'
  | 'phoneData'
  | 'about';

export interface SettingsPageDef {
  id: SettingsPageId;
  /** 标题的字符串 key（不存字面量） */
  titleKey: string;
  /** 行首图标 */
  icon: string;
  /** 上一层；首页的上一层是自己 */
  parent: SettingsPageId;
  /** 进入这一页需要的能力；没有就是任何时候都在 */
  requires?: SettingsRequirement;
}

/**
 * 全部设置页。顺序即同分时的先后，按设置首页从上到下、再到各级子页排。
 */
export const SETTINGS_PAGES: readonly SettingsPageDef[] = [
  { id: 'home', titleKey: 'page.home', icon: '⚙', parent: 'home' },
  { id: 'model', titleKey: 'page.model', icon: '✧', parent: 'home' },
  { id: 'phone', titleKey: 'page.phone', icon: '▣', parent: 'home' },
  { id: 'phoneData', titleKey: 'page.phoneData', icon: '☷', parent: 'home', requires: 'phoneData' },
  { id: 'packs', titleKey: 'page.packs', icon: '▦', parent: 'advanced' },
  { id: 'access', titleKey: 'page.access', icon: '☷', parent: 'safety' },
  { id: 'persona', titleKey: 'page.persona', icon: '✎', parent: 'home' },
  { id: 'safety', titleKey: 'page.safety', icon: '◇', parent: 'home' },
  { id: 'appearance', titleKey: 'page.appearance', icon: '✿', parent: 'home' },
  { id: 'data', titleKey: 'page.data', icon: '▤', parent: 'home' },
  { id: 'advanced', titleKey: 'page.advanced', icon: '⚙', parent: 'home' },
  { id: 'about', titleKey: 'page.about', icon: 'ⓘ', parent: 'home' },
];

const PAGE_INDEX: ReadonlyMap<SettingsPageId, SettingsPageDef> = new Map(
  SETTINGS_PAGES.map((page) => [page.id, page]),
);

export function settingsPageDef(page: SettingsPageId): SettingsPageDef {
  const def = PAGE_INDEX.get(page);
  if (!def) throw new Error(`未登记的设置页：${page}`);
  return def;
}

export function settingsPageTitle(page: SettingsPageId): string {
  return settingsText(settingsPageDef(page).titleKey);
}

/** 认一个页面 id；认不出返回 undefined（不猜）。 */
export function settingsPageId(value: unknown): SettingsPageId | undefined {
  return typeof value === 'string' && PAGE_INDEX.has(value as SettingsPageId)
    ? (value as SettingsPageId)
    : undefined;
}

/** 子页的上一层。顶栏返回和系统返回键都按这一张表走。首页没有上一层，返回自己。 */
export function settingsParent(page: SettingsPageId): SettingsPageId {
  return settingsPageDef(page).parent;
}

/** 在设置层级里的深度，用于决定滑动方向。 */
export function settingsDepth(page: SettingsPageId): number {
  let depth = 0;
  let current = page;
  // parent 表无环（单测保证），这里仍加步数上限，免得注册表写错时死循环。
  for (let guard = 0; guard <= SETTINGS_PAGES.length; guard += 1) {
    const parent = settingsParent(current);
    if (parent === current) return depth;
    depth += 1;
    current = parent;
  }
  throw new Error(`设置页 parent 表有环：${page}`);
}

/** 从当前页一路回到首页的链路（含自己）。 */
export function settingsPageChain(page: SettingsPageId): SettingsPageId[] {
  const chain: SettingsPageId[] = [];
  let current = page;
  for (let guard = 0; guard <= SETTINGS_PAGES.length; guard += 1) {
    chain.push(current);
    const parent = settingsParent(current);
    if (parent === current) return chain;
    current = parent;
  }
  throw new Error(`设置页 parent 表有环：${page}`);
}

/** parent 表有没有环（单测用）。 */
export function settingsParentHasCycle(): boolean {
  try {
    for (const page of SETTINGS_PAGES) settingsPageChain(page.id);
    return false;
  } catch {
    return true;
  }
}

/** 门控：UI 显示条件和搜索索引条件共用这一个函数。 */
export function settingsRequirementMet(
  requires: SettingsRequirement | undefined,
  have: ReadonlySet<SettingsRequirement>,
): boolean {
  return requires === undefined || have.has(requires);
}

/** 这一页此刻能不能进。 */
export function settingsPageVisible(
  page: SettingsPageId,
  have: ReadonlySet<SettingsRequirement>,
): boolean {
  return settingsRequirementMet(settingsPageDef(page).requires, have);
}

/**
 * 兜底：能力消失时不允许停在隐藏页，直接降级到上一层（递归到能停的一页）。
 */
export function settingsResolveVisiblePage(
  page: SettingsPageId,
  have: ReadonlySet<SettingsRequirement>,
): SettingsPageId {
  let current = page;
  for (let guard = 0; guard <= SETTINGS_PAGES.length; guard += 1) {
    if (settingsPageVisible(current, have)) return current;
    const parent = settingsParent(current);
    if (parent === current) return current;
    current = parent;
  }
  return 'home';
}
