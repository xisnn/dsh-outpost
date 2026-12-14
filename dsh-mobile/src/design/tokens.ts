/**
 * 设计令牌 —— 支持两套官方品牌主题（Rurea / Hotaru），每套各有浅色与暗夜色板，可运行时切换。
 *
 * 配色遵循 Rurea 统一视觉体系（宣纸暖白 × 暮紫暗夜 × 紫藤雅韵）
 * 与 Hotaru 樱花白猫柔月体系（浅樱宣纸 × 樱夜深紫 × 樱玫雅韵），
 * 正文对比度 ≥ 7:1，辅助文字与四色语义标签 ≥ 4.5:1。
 *
 * 用法：
 *   const t = useTheme();           // 在组件里
 *   t.colors.bg / t.space.md / t.type.base
 *
 * 注意：非颜色类令牌（圆角/间距/字号/动效）与主题无关，直接导出常量。
 */

// ── 圆角（与主题无关） ───────────────────────────────────────────────
export const radius = {
  xs: 4,
  sm: 8,
  md: 14,
  lg: 18,
  xl: 22,
  bubble: 18,
  composer: 26,
  sheet: 24,
  pill: 999,
} as const;

// ── 间距 ────────────────────────────────────────────────────────────
export const space = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 28,
  xxxl: 40,
  turnGap: 28,
  itemGap: 10,
} as const;

// ── 字号 ────────────────────────────────────────────────────────────
export const type = {
  micro: 10,
  xs: 11,
  sm: 13,
  base: 15,
  lg: 17,
  xl: 20,
  title: 26,
  display: 32,
  lineHeight: 1.55,
  lineTight: 1.25,
} as const;

// ── 字重 ────────────────────────────────────────────────────────────
export const weight = {
  regular: '400' as const,
  medium: '500' as const,
  semibold: '600' as const,
  bold: '700' as const,
};

// ── 布局 ────────────────────────────────────────────────────────────
export const layout = {
  bubbleMaxWidthRatio: 0.84,
  assistantInset: 2,
  screenPadding: 20,
  headerHeight: 52,
  controlHeight: 44,
  composerMinHeight: 48,
  composerMaxHeight: 132,
  chatMaxWidth: 680,
  avatarSm: 32,
  avatarMd: 44,
  avatarLg: 52,
} as const;

// ── 动效 ────────────────────────────────────────────────────────────
export const motion = {
  thinkingCycleMs: 1600,
  thinkingDotStaggerMs: 180,
  collapseThresholdPx: 220,
  collapseFadePx: 56,
  enterMs: 220,
  pressOpacity: 0.7,
  dragDeadZonePx: 8,
} as const;

// ── 色板类型 ────────────────────────────────────────────────────────
export interface Palette {
  bg: string;
  bgRaised: string;
  bgCard: string;
  bgOverlay: string;
  bgHover: string;

  text: string;
  textSecondary: string;
  textTertiary: string;
  textFaint: string;

  accent: string;
  accentBright: string;
  accentDim: string;
  accentWash: string;
  onAccent: string;

  brand: string;
  brandHover: string;
  brandWash: string;
  onBrand: string;

  blue: string;
  blueWash: string;

  surfaceElevated: string;
  fillControl: string;

  bubbleUser: string;
  bubbleUserBorder: string;

  border: string;
  borderStrong: string;

  success: string;
  successWash: string;
  warning: string;
  warningWash: string;
  danger: string;
  dangerWash: string;

  gold: string;
  goldWash: string;
  sakura: string;
  sakuraWash: string;

  toolBg: string;
  toolBorder: string;

  scrim: string;

  /** 图标渐变的两个止点 */
  iconFrom: string;
  iconTo: string;
  /** 渐变图标上的字色 */
  iconText: string;
  /** 折叠遮罩基色（与 bubbleUser 同色） */
  fadeBase: string;
}

/** 纯白主题（素白纸面 × 紫藤墨调） */
export const lightPalette: Palette = {
  bg: '#FDFCFE',
  bgRaised: '#F9F7FB',
  bgCard: '#F2EEF6',
  bgOverlay: '#EAE4F0',
  bgHover: '#E2DAE9',

  text: '#231F2D',
  textSecondary: '#585168',
  textTertiary: '#635B73',
  textFaint: '#6F677F',

  accent: '#4A689E',
  accentBright: '#365080',
  accentDim: 'rgba(110,91,146,0.44)',
  accentWash: 'rgba(74,104,158,0.09)',
  onAccent: '#FFFFFF',

  brand: '#756497',
  brandHover: '#8776A9',
  brandWash: 'rgba(117,100,151,0.07)',
  onBrand: '#FFFFFF',

  blue: '#4A689E',
  blueWash: 'rgba(74,104,158,0.09)',

  surfaceElevated: '#FFFFFF',
  fillControl: 'rgba(68,58,86,0.055)',

  bubbleUser: '#F1EDF6',
  bubbleUserBorder: 'rgba(110,91,146,0.13)',

  border: 'rgba(68,58,86,0.085)',
  borderStrong: 'rgba(68,58,86,0.15)',

  success: '#3A6B59',
  successWash: 'rgba(58,107,89,0.095)',
  warning: '#8F5B1B',
  warningWash: 'rgba(143,91,27,0.095)',
  danger: '#A63E52',
  dangerWash: 'rgba(166,62,82,0.09)',

  gold: '#B68042',
  goldWash: 'rgba(182,128,66,0.11)',
  sakura: '#BC5F7C',
  sakuraWash: 'rgba(188,95,124,0.10)',

  toolBg: 'rgba(68,58,86,0.025)',
  toolBorder: 'rgba(68,58,86,0.08)',

  scrim: 'rgba(26,22,36,0.30)',

  iconFrom: 'rgba(110,91,146,0.16)',
  iconTo: 'rgba(168,196,240,0.08)',
  iconText: '#58477A',
  fadeBase: '#F1EDF6',
};

/** 暖白主题（Rurea 宣纸暖白 × 紫藤雅韵 × 萤火微金） */
export const warmPalette: Palette = {
  bg: '#FAF6F5',
  bgRaised: '#FCF9F8',
  bgCard: '#F2EAEF',
  bgOverlay: '#E8DFE6',
  bgHover: '#DFD4DD',

  text: '#282334',
  textSecondary: '#5A526A',
  textTertiary: '#635B73',
  textFaint: '#6E667D',

  accent: '#4E6B9E',
  accentBright: '#395382',
  accentDim: 'rgba(117,100,151,0.46)',
  accentWash: 'rgba(78,107,158,0.09)',
  onAccent: '#FFFFFF',

  brand: '#756497',
  brandHover: '#8776A9',
  brandWash: 'rgba(117,100,151,0.055)',
  onBrand: '#FFFFFF',

  blue: '#4E6B9E',
  blueWash: 'rgba(78,107,158,0.095)',

  surfaceElevated: '#FFFFFF',
  fillControl: 'rgba(68,58,86,0.06)',

  bubbleUser: '#F0E8EE',
  bubbleUserBorder: 'rgba(110,91,146,0.14)',

  border: 'rgba(68,58,86,0.095)',
  borderStrong: 'rgba(68,58,86,0.165)',

  success: '#3A6B59',
  successWash: 'rgba(58,107,89,0.10)',
  warning: '#8F5B1B',
  warningWash: 'rgba(143,91,27,0.10)',
  danger: '#A63E52',
  dangerWash: 'rgba(166,62,82,0.095)',

  gold: '#B68042',
  goldWash: 'rgba(182,128,66,0.11)',
  sakura: '#BC5F7C',
  sakuraWash: 'rgba(188,95,124,0.10)',

  toolBg: 'rgba(68,58,86,0.03)',
  toolBorder: 'rgba(68,58,86,0.09)',

  scrim: 'rgba(32,27,42,0.34)',

  iconFrom: 'rgba(110,91,146,0.17)',
  iconTo: 'rgba(168,196,240,0.09)',
  iconText: '#58477A',
  fadeBase: '#F0E8EE',
};

/**
 * 深色主题（暮紫暗夜 × 浅紫藤 × 暖金萤火）
 *
 * 三层表面灰阶梯次（页面底色 → 浮起卡片 → 悬浮控制层/雾底胶囊）按可感知的亮度台阶拉开：
 * 浮起卡片相对页面底色 ≥1.25:1（低于该阈值时人眼读不出「浮起」，整屏发平发灰），
 * 悬浮控制层再抬一级；全站描边与投影只做辅助，不再承担分层主任务。
 */
export const darkPalette: Palette = {
  bg: '#131118',
  bgRaised: '#1B1824',
  bgCard: '#332D42',
  bgOverlay: '#3D374D',
  bgHover: '#484159',

  text: '#EFEBF5',
  textSecondary: '#C5BFD3',
  textTertiary: '#A8A1BA',
  textFaint: '#9A93AC',

  accent: '#94B3E6',
  accentBright: '#B1CAF2',
  accentDim: 'rgba(176,160,212,0.52)',
  accentWash: 'rgba(148,179,230,0.15)',
  onAccent: '#111522',

  brand: '#A496C4',
  brandHover: '#B6A8D6',
  brandWash: 'rgba(164,150,196,0.16)',
  onBrand: '#14121B',

  blue: '#94B3E6',
  blueWash: 'rgba(148,179,230,0.15)',

  surfaceElevated: '#2A2536',
  fillControl: 'rgba(237,230,250,0.085)',

  bubbleUser: '#2C2739',
  bubbleUserBorder: 'rgba(176,160,212,0.16)',

  border: 'rgba(237,230,250,0.055)',
  borderStrong: 'rgba(237,230,250,0.115)',

  success: '#7AB09B',
  successWash: 'rgba(122,176,155,0.16)',
  warning: '#E5B56E',
  warningWash: 'rgba(229,181,110,0.16)',
  danger: '#EC9CB0',
  dangerWash: 'rgba(236,156,176,0.16)',

  gold: '#F7D291',
  goldWash: 'rgba(247,210,145,0.16)',
  sakura: '#FFA8C0',
  sakuraWash: 'rgba(255,168,192,0.16)',

  toolBg: 'rgba(237,230,250,0.035)',
  toolBorder: 'rgba(237,230,250,0.085)',

  scrim: 'rgba(10,8,15,0.66)',

  iconFrom: 'rgba(176,160,212,0.26)',
  iconTo: 'rgba(148,179,230,0.08)',
  iconText: '#CBC0E6',
  fadeBase: '#2C2739',
};

export type ThemeMode = 'light' | 'warm' | 'dark' | 'system';
export type ResolvedThemeMode = 'light' | 'warm' | 'dark';

/** 官方内置品牌：Rurea（宣纸暖白 × 紫藤雅韵）与 Hotaru（浅樱宣纸 × 樱玫柔月）。 */
export type BrandId = 'rurea' | 'hotaru';

/** Hotaru 浅色（浅樱宣纸 × 樱玫雅韵） */
export const hotaruLightPalette: Palette = {
  bg: '#FDF7F8',
  bgRaised: '#FFFDFD',
  bgCard: '#F7ECEE',
  bgOverlay: '#F0E0E4',
  bgHover: '#E9D5DB',

  text: '#33222E',
  textSecondary: '#6B5261',
  textTertiary: '#77596A',
  textFaint: '#7E6272',

  accent: '#8A4A6E',
  accentBright: '#743A5B',
  accentDim: 'rgba(160,84,120,0.46)',
  accentWash: 'rgba(138,74,110,0.09)',
  onAccent: '#FFFFFF',

  brand: '#A1446E',
  brandHover: '#B35580',
  brandWash: 'rgba(161,68,110,0.07)',
  onBrand: '#FFFFFF',

  blue: '#4A689E',
  blueWash: 'rgba(74,104,158,0.09)',

  surfaceElevated: '#FFFFFF',
  fillControl: 'rgba(88,52,72,0.055)',

  bubbleUser: '#F8ECEF',
  bubbleUserBorder: 'rgba(160,84,120,0.15)',

  border: 'rgba(88,52,72,0.095)',
  borderStrong: 'rgba(88,52,72,0.165)',

  success: '#3A6B59',
  successWash: 'rgba(58,107,89,0.10)',
  warning: '#8F5B1B',
  warningWash: 'rgba(143,91,27,0.10)',
  danger: '#A63E52',
  dangerWash: 'rgba(166,62,82,0.095)',

  gold: '#8E5F24',
  goldWash: 'rgba(142,95,36,0.11)',
  sakura: '#B04870',
  sakuraWash: 'rgba(176,72,112,0.10)',

  toolBg: 'rgba(88,52,72,0.03)',
  toolBorder: 'rgba(88,52,72,0.09)',

  scrim: 'rgba(40,22,32,0.34)',

  iconFrom: 'rgba(160,84,120,0.17)',
  iconTo: 'rgba(244,182,204,0.09)',
  iconText: '#7A3F5C',
  fadeBase: '#F8ECEF',
};

/**
 * Hotaru 暗夜（樱夜深紫 × 柔粉樱花高光）
 *
 * 与 Rurea 暗夜同构的三层表面灰阶梯次：浮起卡片相对页面底色 ≥1.2:1、悬浮控制层再抬一级，
 * 消除「灰蒙蒙发平」与「靠亮描边割裂」两种暗色通病。
 */
export const hotaruDarkPalette: Palette = {
  bg: '#171219',
  bgRaised: '#201A22',
  bgCard: '#382B38',
  bgOverlay: '#423342',
  bgHover: '#4D3C4B',

  text: '#F6EDF1',
  textSecondary: '#D8C7D0',
  textTertiary: '#BBA6B2',
  textFaint: '#AC97A3',

  accent: '#F0A8C4',
  accentBright: '#F7C0D6',
  accentDim: 'rgba(240,168,196,0.52)',
  accentWash: 'rgba(240,168,196,0.15)',
  onAccent: '#1F1219',

  brand: '#E89AB8',
  brandHover: '#F2B0CA',
  brandWash: 'rgba(232,154,184,0.16)',
  onBrand: '#1F1219',

  blue: '#94B3E6',
  blueWash: 'rgba(148,179,230,0.15)',

  surfaceElevated: '#2E232E',
  fillControl: 'rgba(250,232,240,0.085)',

  bubbleUser: '#30252F',
  bubbleUserBorder: 'rgba(240,168,196,0.16)',

  border: 'rgba(250,232,240,0.055)',
  borderStrong: 'rgba(250,232,240,0.115)',

  success: '#7AB09B',
  successWash: 'rgba(122,176,155,0.16)',
  warning: '#E5B56E',
  warningWash: 'rgba(229,181,110,0.16)',
  danger: '#EC9CB0',
  dangerWash: 'rgba(236,156,176,0.16)',

  gold: '#F7D291',
  goldWash: 'rgba(247,210,145,0.16)',
  sakura: '#FFB4CC',
  sakuraWash: 'rgba(255,180,204,0.16)',

  toolBg: 'rgba(250,232,240,0.035)',
  toolBorder: 'rgba(250,232,240,0.085)',

  scrim: 'rgba(12,7,11,0.66)',

  iconFrom: 'rgba(240,168,196,0.26)',
  iconTo: 'rgba(240,168,196,0.08)',
  iconText: '#F0C4D6',
  fadeBase: '#30252F',
};

/** Rurea 品牌下的三套色板（保持既有宣纸暖白 / 素白瓷感 / 暮紫暗夜零破坏） */
export const rureaPalettes: Record<ResolvedThemeMode, Palette> = {
  light: lightPalette,
  warm: warmPalette,
  dark: darkPalette,
};

/** Hotaru 品牌下的浅色与暗夜色板；warm 与 light 共用浅樱宣纸 */
export const hotaruPalettes: Record<ResolvedThemeMode, Palette> = {
  light: hotaruLightPalette,
  warm: hotaruLightPalette,
  dark: hotaruDarkPalette,
};

/** 按品牌取色板表 */
export const brandPalettes: Record<BrandId, Record<ResolvedThemeMode, Palette>> = {
  rurea: rureaPalettes,
  hotaru: hotaruPalettes,
};

/** 兼容旧调用点：默认 Rurea 品牌的三套色板 */
export const palettes: Record<ResolvedThemeMode, Palette> = rureaPalettes;

export const themeLabels: Record<ThemeMode, string> = {
  light: '纯白',
  warm: '暖白',
  dark: '深色',
  system: '跟随系统',
};

/** 应用内主题的默认展示名 */
export const brandNames: Record<BrandId, string> = {
  rurea: 'Rurea',
  hotaru: 'Hotaru',
};

export const brandIds = Object.keys(brandNames) as BrandId[];

export function isBrandId(value: unknown): value is BrandId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(brandNames, value);
}

/** 「跟随系统」在系统深色下用深色，否则用纯白 */
export function resolveThemeMode(
  mode: ThemeMode,
  systemScheme: 'light' | 'dark' | null | undefined,
): ResolvedThemeMode {
  if (mode === 'system') return systemScheme === 'dark' ? 'dark' : 'light';
  return mode;
}

/** 按品牌与模式取色板（非 React 环境用） */
export function paletteOf(
  mode: ThemeMode,
  systemScheme: 'light' | 'dark' | null | undefined = 'light',
  brand: BrandId = 'rurea',
): Palette {
  return brandPalettes[brand][resolveThemeMode(mode, systemScheme)] ?? lightPalette;
}

// ── 工具标签 ────────────────────────────────────────────────────────
export const toolLabels: Record<string, { label: string; icon: string }> = {
  read: { label: '读取文件', icon: '◷' },
  write: { label: '写入文件', icon: '✎' },
  edit: { label: '编辑文件', icon: '✎' },
  glob: { label: '查找文件', icon: '⌕' },
  grep: { label: '搜索内容', icon: '⌕' },
  pwsh: { label: '执行命令', icon: '❯' },
  bash: { label: '执行命令', icon: '❯' },
  web_search: { label: '网络搜索', icon: '◎' },
  web_fetch: { label: '抓取网页', icon: '◎' },
  todo_write: { label: '更新待办', icon: '☑' },
  spawn_teammate: { label: '创建队友', icon: '⊕' },
  send_message: { label: '发送消息', icon: '→' },
  team_task_create: { label: '创建任务', icon: '⊕' },
  team_task_update: { label: '更新任务', icon: '☑' },
  team_task_list: { label: '查看任务', icon: '☰' },
  list_agents: { label: '查看成员', icon: '☰' },
  ask_user_question: { label: '提问', icon: '?' },
  present: { label: '展示产物', icon: '◫' },
  working_directory: { label: '切换目录', icon: '▸' },
  read_image: { label: '读取图片', icon: '◷' },
  skill: { label: '加载技能', icon: '◇' },
  wait_agent: { label: '等待成员', icon: '◌' },
  interrupt_agent: { label: '中断成员', icon: '⊘' },
};

export function toolMeta(name: string): { label: string; icon: string } {
  return toolLabels[name] ?? { label: name, icon: '•' };
}

/** 按名字生成稳定的色调（同一个人始终同色） */
export function avatarTone(seed: string): 'accent' | 'blue' {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 997;
  return h % 2 === 0 ? 'accent' : 'blue';
}
