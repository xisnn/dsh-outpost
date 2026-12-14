/**
 * R27.14 设置搜索。
 *
 * - 索引条目**存字符串 key，不存字面量**（多语言自动跟上）。
 * - 每个子页要么登记，要么在 UNINDEXED_PAGES 写明不登记的理由；
 *   新增页面忘了登记，`settingsSearchCoverage()` 会把它交出来，测试必须失败。
 * - 匹配是 AND 语义：每个词都要命中标题 / 路径 / 别名。
 * - 排序阶梯：标题开头 > 标题词首 > 标题中间 > 仅路径 > 仅别名；同分标题短者前，再按登记顺序。
 * - 结果行不画图标，靠「标题 + 组 › 上级页 路径」区分，命中字高亮。
 */

import { FOCUS_KEYS, type FocusKey } from './settingsFocus';
import { ALL_HOME_ROWS, type HomeTarget } from './settingsHome';
import {
  ALL_SETTINGS_REQUIREMENTS,
  SETTINGS_PAGES,
  settingsRequirementMet,
  type SettingsPageId,
  type SettingsRequirement,
} from './settingsPages';

export type SearchDestination =
  | { kind: 'page'; page: SettingsPageId; focus?: FocusKey }
  | { kind: 'screen'; screen: string; params?: Record<string, unknown> };

export interface SettingsSearchEntry {
  /** 稳定的条目 id */
  id: string;
  destination: SearchDestination;
  /** 标题的字符串 key */
  titleKey: string;
  /** 位置（组名、上级页）的字符串 key，渲染时用 PATH_SEPARATOR 连起来 */
  pathKeys: readonly string[];
  /** 只在某种能力在时才出现；与设置里那一行的显示条件共用同一份枚举 */
  requires?: SettingsRequirement;
  /** 辅助匹配的同义选项 key */
  aliasKeys?: readonly string[];
}

const MODEL = 'group.model';
const CAPABILITY = 'group.capability';
const PREFERENCE = 'group.preference';
const DATA = 'group.data';
const ADVANCED = 'group.advanced';

const PAGE_APPEARANCE = 'page.appearance';
const PAGE_PERSONA = 'page.persona';
const PAGE_SAFETY = 'page.safety';
const PAGE_ACCESS = 'page.access';
const PAGE_PHONE = 'page.phone';
const PAGE_DATA = 'page.data';
const PAGE_ADVANCED = 'page.advanced';
const PAGE_ABOUT = 'page.about';

function screen(
  id: string,
  titleKey: string,
  pathKeys: readonly string[],
  screenName: string,
  params?: Record<string, unknown>,
  requires?: SettingsRequirement,
): SettingsSearchEntry {
  return {
    id,
    destination: params ? { kind: 'screen', screen: screenName, params } : { kind: 'screen', screen: screenName },
    titleKey,
    pathKeys,
    requires,
  };
}

function pageItem(
  id: string,
  page: SettingsPageId,
  focus: FocusKey,
  titleKey: string,
  pathKeys: readonly string[],
  requires?: SettingsRequirement,
  aliasKeys?: readonly string[],
): SettingsSearchEntry {
  return {
    id,
    destination: { kind: 'page', page, focus },
    titleKey,
    pathKeys,
    requires,
    aliasKeys,
  };
}

function pageEntry(id: string, page: SettingsPageId, titleKey: string, pathKeys: readonly string[]): SettingsSearchEntry {
  return { id, destination: { kind: 'page', page }, titleKey, pathKeys };
}

/**
 * 设置搜索能找到的页面和页内条目。顺序就是同分时的先后：
 * 按设置首页从上到下、再到各级子页排。
 */
export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = [
  // ── 模型
  pageEntry('model', 'model', 'row.model', [MODEL]),

  // ── 能力
  pageEntry('phone', 'phone', 'row.phone', [CAPABILITY]),
  pageItem('phone_accessibility', 'phone', 'accessibility', 'item.accessibility', [CAPABILITY, PAGE_PHONE]),
  screen('phone_background', 'item.background', [CAPABILITY, PAGE_PHONE], 'BackgroundDisplay'),
  pageItem('phone_battery', 'phone', 'battery', 'item.battery', [CAPABILITY, PAGE_PHONE]),
  pageItem('phone_assistant', 'phone', 'system_assistant', 'item.assistant', [CAPABILITY, PAGE_PHONE]),
  pageItem('phone_floating_capsule', 'phone', FOCUS_KEYS.FLOATING_CAPSULE, 'lowrisk.capsule.title',
    [CAPABILITY, PAGE_PHONE], 'floatingCapsule', ['search.alias.floatingCapsule']),
  pageEntry('packs', 'packs', 'row.packs', [ADVANCED, PAGE_ADVANCED]),
  pageEntry('access', 'access', 'row.access', [PREFERENCE, PAGE_SAFETY]),
  screen('nodes', 'row.nodes', [ADVANCED, PAGE_ADVANCED], 'AgentNodes'),
  screen('sandbox', 'row.sandbox', [ADVANCED, PAGE_ADVANCED], 'AgentSandbox'),
  screen('skills', 'row.skills', [CAPABILITY], 'AgentWorkspace', {
    initialTab: 'skills',
    manageAllSkills: true,
  }),
  screen('workspace', 'row.workspace', [CAPABILITY], 'AgentWorkspace', { manageAllSkills: true }),
  screen('reminders', 'row.reminders', [CAPABILITY], 'AgentWorkspace', { initialTab: 'reminders' }),
  screen('speech', 'row.speech', [CAPABILITY], 'SpeechSettings', undefined, 'speech'),

  // ── 偏好
  pageEntry('appearance', 'appearance', 'row.appearance', [PREFERENCE]),
  pageItem('appearance_theme', 'appearance', 'theme', 'item.theme', [PREFERENCE, PAGE_APPEARANCE]),
  pageItem('appearance_brand', 'appearance', 'brand', 'item.brand', [PREFERENCE, PAGE_APPEARANCE]),
  pageItem('appearance_haptics', 'appearance', 'haptics', 'item.haptics', [PREFERENCE, PAGE_APPEARANCE]),
  pageItem(
    'appearance_haptic_intensity',
    'appearance',
    'haptic_intensity',
    'item.hapticIntensity',
    [PREFERENCE, PAGE_APPEARANCE],
  ),
  pageEntry('persona', 'persona', 'row.persona', [PREFERENCE]),
  screen('memory', 'row.memory', [PREFERENCE, PAGE_PERSONA], 'AgentMemory'),
  screen('people', 'row.people', [PREFERENCE, PAGE_PERSONA], 'PeopleContext'),
  pageEntry('safety', 'safety', 'row.safety', [PREFERENCE]),
  pageItem('safety_approval', 'safety', 'approval_mode', 'item.approvalMode', [PREFERENCE, PAGE_SAFETY]),
  pageItem('safety_wechat', 'safety', 'wechat_file_transfer', 'item.wechatTransfer', [PREFERENCE, PAGE_SAFETY]),
  screen('quickpass', 'row.quickpass', [PREFERENCE, PAGE_SAFETY, PAGE_ACCESS], 'QuickPass'),
  screen('playbooks', 'row.playbooks', [PREFERENCE, PAGE_SAFETY, PAGE_ACCESS], 'AgentPlaybooks'),
  screen('history', 'row.history', [PREFERENCE, PAGE_SAFETY], 'AgentHistory'),

  // ── 数据
  pageEntry('data', 'data', 'page.data', [DATA]),
  pageItem('data_outputs', 'data', 'outputs', 'item.outputs', [DATA, PAGE_DATA]),
  pageItem('data_backup', 'data', 'backup', 'item.backup', [DATA, PAGE_DATA]),
  screen('mcplog', 'row.mcplog', [ADVANCED, PAGE_ADVANCED], 'McpCallLog'),
  {
    id: 'phone_data',
    destination: { kind: 'page', page: 'phoneData' },
    titleKey: 'item.phoneData',
    pathKeys: [DATA],
    requires: 'phoneData',
  },

  // ── 高级
  pageEntry('advanced', 'advanced', 'row.advanced', [ADVANCED]),
  pageItem('advanced_diagnostics', 'advanced', 'diagnostics', 'item.diagnostics', [ADVANCED, PAGE_ADVANCED]),

  // ── 独立卡
  { id: 'pause', destination: { kind: 'page', page: 'home' }, titleKey: 'row.pause', pathKeys: [] },
  pageEntry('about', 'about', 'row.about', []),
  pageItem('about_version', 'about', 'version', 'item.version', [PAGE_ABOUT]),
];

/** 设置里有、但不进搜索的页，和不登记的原因。 */
export const UNINDEXED_PAGES: Readonly<Partial<Record<SettingsPageId, string>>> = {
  home: '设置首页本身，搜索框就在这一页',
};

/** 登记了条目的页。 */
export function indexedPages(): Set<SettingsPageId> {
  const pages = new Set<SettingsPageId>();
  for (const entry of SETTINGS_SEARCH_INDEX) {
    if (entry.destination.kind === 'page') pages.add(entry.destination.page);
  }
  return pages;
}

/** 不进索引的理由必须是写出来的，空串不算。 */
function unindexedReason(id: SettingsPageId): string | undefined {
  const reason = UNINDEXED_PAGES[id];
  return typeof reason === 'string' && reason.trim().length > 0 ? reason : undefined;
}

/**
 * 漏登记的页：既没有条目、又没写明理由。
 * 新增页面忘了登记时这里非空，测试必须失败。
 */
export function settingsSearchCoverage(): SettingsPageId[] {
  const indexed = indexedPages();
  return SETTINGS_PAGES.map((page) => page.id).filter(
    (id) => !indexed.has(id) && unindexedReason(id) === undefined,
  );
}

/** 两个目的地是不是同一个（页 + 定位行，或屏 + 参数）。 */
function sameDestination(a: SearchDestination, b: HomeTarget): boolean {
  if (a.kind === 'page' && b.kind === 'page') return a.page === b.page && a.focus === b.focus;
  if (a.kind === 'screen' && b.kind === 'screen') {
    return a.screen === b.screen && JSON.stringify(a.params ?? null) === JSON.stringify(b.params ?? null);
  }
  return false;
}

/**
 * 首页有、搜索里却找不到的入口（按首页行 key）。
 * 只查「页」会漏掉首页上那些直接跳屏的行（节点 / 沙箱 / 技能 / 历史……），
 * 所以这里按目的地逐行核对：首页加一行、搜索没加，这里就非空。
 */
export function settingsHomeCoverage(
  rows: readonly { key: string; target: HomeTarget }[] = ALL_HOME_ROWS,
  index: readonly SettingsSearchEntry[] = SETTINGS_SEARCH_INDEX,
): string[] {
  return rows.filter(
    (row) => !index.some((entry) => sameDestination(entry.destination, row.target)),
  ).map((row) => row.key);
}

/** 在 [have] 这些能力下设置里看得到的条目。 */
export function availableSearchEntries(
  have: ReadonlySet<SettingsRequirement> = new Set(ALL_SETTINGS_REQUIREMENTS),
): SettingsSearchEntry[] {
  return SETTINGS_SEARCH_INDEX.filter((entry) => settingsRequirementMet(entry.requires, have));
}

export const PATH_SEPARATOR = ' › ';

/** 一条条目换成当前语言后的样子：path 是「组 › 上级页」连起来的一行。 */
export interface SettingsSearchItem {
  entry: SettingsSearchEntry;
  title: string;
  path: string;
  aliases: readonly string[];
}

export function resolveSearchItems(
  entries: readonly SettingsSearchEntry[],
  text: (key: string) => string,
): SettingsSearchItem[] {
  return entries.map((entry) => ({
    entry,
    title: text(entry.titleKey),
    path: entry.pathKeys.map(text).join(PATH_SEPARATOR),
    aliases: (entry.aliasKeys ?? []).map(text),
  }));
}

/** 一条命中：标题和路径里各自要高亮的区间（闭区间下标，指向原文）。 */
export interface SettingsSearchHit {
  item: SettingsSearchItem;
  titleRanges: readonly (readonly [number, number])[];
  pathRanges: readonly (readonly [number, number])[];
}

/** 排序阶梯：标题开头 0 > 标题词首 1 > 标题中间 2 > 仅路径 3 > 仅别名 4。 */
export const SEARCH_RANK = {
  titleStart: 0,
  titleWordStart: 1,
  titleMiddle: 2,
  pathOnly: 3,
  aliasOnly: 4,
} as const;

const WHITESPACE = /\s+/;

export function searchSettings(
  items: readonly SettingsSearchItem[],
  query: string,
): SettingsSearchHit[] {
  const words = fold(query).split(WHITESPACE).filter((word) => word.length > 0);
  if (words.length === 0) return [];
  const scored: { hit: SettingsSearchHit; score: number; order: number }[] = [];
  items.forEach((item, order) => {
    const score = scoreItem(item, words);
    if (score === null) return;
    scored.push({ hit: hitOf(item, words), score, order });
  });
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const byTitle = a.hit.item.title.length - b.hit.item.title.length;
    if (byTitle !== 0) return byTitle;
    return a.order - b.order;
  });
  return scored.map((entry) => entry.hit);
}

function scoreItem(item: SettingsSearchItem, words: readonly string[]): number | null {
  const title = fold(item.title);
  const path = fold(item.path);
  const aliases = item.aliases.map(fold);
  let total = 0;
  for (const word of words) {
    const at = title.indexOf(word);
    if (at === 0) {
      total += SEARCH_RANK.titleStart;
    } else if (at > 0 && wordStartIn(title, word)) {
      total += SEARCH_RANK.titleWordStart;
    } else if (at > 0) {
      total += SEARCH_RANK.titleMiddle;
    } else if (path.includes(word)) {
      total += SEARCH_RANK.pathOnly;
    } else if (aliases.some((alias) => alias.includes(word))) {
      total += SEARCH_RANK.aliasOnly;
    } else {
      // AND 语义：任何一个词没命中，整条不算。
      return null;
    }
  }
  return total;
}

function wordStartIn(text: string, word: string): boolean {
  let at = text.indexOf(word);
  while (at >= 0) {
    if (at === 0 || !isLetterOrDigit(text[at - 1])) return true;
    at = text.indexOf(word, at + 1);
  }
  return false;
}

function hitOf(item: SettingsSearchItem, words: readonly string[]): SettingsSearchHit {
  return {
    item,
    titleRanges: ranges(fold(item.title), words),
    pathRanges: ranges(fold(item.path), words),
  };
}

/** words 在 text 里出现的每一处，重叠或相接的合并成一段。 */
function ranges(text: string, words: readonly string[]): [number, number][] {
  const found: [number, number][] = [];
  for (const word of words) {
    let at = text.indexOf(word);
    while (at >= 0) {
      found.push([at, at + word.length - 1]);
      at = text.indexOf(word, at + 1);
    }
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of found) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1] + 1) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      merged.push([range[0], range[1]]);
    }
  }
  return merged;
}

function isLetterOrDigit(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char);
}

/**
 * 逐字折叠成小写、去掉拉丁字母上的附加符号；长度不变，
 * 命中的下标可以直接用在原文上。
 */
export function fold(text: string): string {
  let out = '';
  for (const char of text) {
    out += foldChar(char);
  }
  return out;
}

function foldChar(char: string): string {
  if (char === 'đ' || char === 'Đ') return 'd';
  if (char === 'ı') return 'i';
  const base = char.normalize('NFD');
  const stripped =
    base.length > 1 && base.charCodeAt(0) < 0x0250 && [...base.slice(1)].every(isNonSpacingMark)
      ? base[0]
      : char;
  return stripped.toLowerCase();
}

function isNonSpacingMark(char: string): boolean {
  return /\p{Mn}/u.test(char);
}
