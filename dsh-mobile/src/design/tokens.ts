/**
 * 设计令牌 —— 支持宣纸暖白、素白与暮紫暗夜三套色板，可运行时切换。
 *
 * 配色遵循 Rurea 统一视觉体系（宣纸暖白 × 暮紫暗夜 × 紫藤雅韵），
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
  md: 12,
  lg: 16,
  xl: 20,
  bubble: 18,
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
  turnGap: 24,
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
  screenPadding: 18,
  headerHeight: 52,
  composerMinHeight: 46,
  composerMaxHeight: 132,
  chatMaxWidth: 760,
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

/** 深色主题（暮紫暗夜 × 浅紫藤 × 暖金萤火） */
export const darkPalette: Palette = {
  bg: '#131118',
  bgRaised: '#191722',
  bgCard: '#252232',
  bgOverlay: '#2F2B3E',
  bgHover: '#38334A',

  text: '#EFEBF5',
  textSecondary: '#C2BBD0',
  textTertiary: '#9F98B0',
  textFaint: '#8E87A0',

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

  surfaceElevated: '#1F1C2A',
  fillControl: 'rgba(237,230,250,0.085)',

  bubbleUser: '#272335',
  bubbleUserBorder: 'rgba(176,160,212,0.16)',

  border: 'rgba(237,230,250,0.095)',
  borderStrong: 'rgba(237,230,250,0.17)',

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
  fadeBase: '#272335',
};

export type ThemeMode = 'light' | 'warm' | 'dark' | 'system';
export type ResolvedThemeMode = 'light' | 'warm' | 'dark';

export const palettes: Record<ResolvedThemeMode, Palette> = {
  light: lightPalette,
  warm: warmPalette,
  dark: darkPalette,
};

export const themeLabels: Record<ThemeMode, string> = {
  light: '纯白',
  warm: '暖白',
  dark: '深色',
  system: '跟随系统',
};

/** 「跟随系统」在系统深色下用深色，否则用纯白 */
export function resolveThemeMode(
  mode: ThemeMode,
  systemScheme: 'light' | 'dark' | null | undefined,
): ResolvedThemeMode {
  if (mode === 'system') return systemScheme === 'dark' ? 'dark' : 'light';
  return mode;
}

/** 按模式取色板（非 React 环境用） */
export function paletteOf(
  mode: ThemeMode,
  systemScheme: 'light' | 'dark' | null | undefined = 'light',
): Palette {
  return palettes[resolveThemeMode(mode, systemScheme)] ?? lightPalette;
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
