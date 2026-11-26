/**
 * 设计令牌 —— 支持明暗两套色板，可运行时切换。
 *
 * 视觉元素与动效借鉴 open-claude-ui 的 CDS 规范，配色对齐 Rurea × 小依姐妹视觉体系
 * （宣纸粉白 × 紫藤墨调 × 星蓝与萤火微金）。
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

/** 纯白主题（素白纸面 × 紫藤星蓝） */
export const lightPalette: Palette = {
  bg: '#FFFFFF',
  bgRaised: '#FBFAFC',
  bgCard: '#F4F1F6',
  bgOverlay: '#ECE7F0',
  bgHover: '#E4DDE9',

  text: '#24212E',
  textSecondary: '#5B556B',
  textTertiary: '#857F96',
  textFaint: '#B5AFC4',

  accent: '#4F6FA6',
  accentBright: '#395587',
  accentDim: 'rgba(117,100,151,0.45)',
  accentWash: 'rgba(79,111,166,0.09)',
  onAccent: '#FFFFFF',

  brand: '#756497',
  brandHover: '#8776A9',
  brandWash: 'rgba(117,100,151,0.10)',
  onBrand: '#FFFFFF',

  blue: '#4F6FA6',
  blueWash: 'rgba(79,111,166,0.09)',

  surfaceElevated: '#FFFFFF',
  fillControl: 'rgba(70,66,88,0.055)',

  bubbleUser: '#F2EFF5',
  bubbleUserBorder: 'rgba(117,100,151,0.12)',

  border: 'rgba(70,66,88,0.085)',
  borderStrong: 'rgba(70,66,88,0.15)',

  success: '#4D7C6B',
  successWash: 'rgba(77,124,107,0.10)',
  warning: '#A6722E',
  warningWash: 'rgba(166,114,46,0.10)',
  danger: '#A64456',
  dangerWash: 'rgba(166,68,86,0.09)',

  gold: '#C99355',
  goldWash: 'rgba(201,147,85,0.11)',
  sakura: '#C96D89',
  sakuraWash: 'rgba(201,109,137,0.10)',

  toolBg: 'rgba(70,66,88,0.025)',
  toolBorder: 'rgba(70,66,88,0.075)',

  scrim: 'rgba(28,24,36,0.28)',

  iconFrom: 'rgba(117,100,151,0.16)',
  iconTo: 'rgba(168,196,240,0.08)',
  iconText: '#5D4D7E',
  fadeBase: '#F2EFF5',
};

/** 暖白主题（Rurea 宣纸粉白 × 紫藤墨调 × 星蓝微金） */
export const warmPalette: Palette = {
  bg: '#FAF6F5',
  bgRaised: '#FCF9F8',
  bgCard: '#F3ECEF',
  bgOverlay: '#EAE1E6',
  bgHover: '#E2D7DE',

  text: '#2A2635',
  textSecondary: '#5D566D',
  textTertiary: '#878098',
  textFaint: '#B5AEC4',

  accent: '#5472A6',
  accentBright: '#3E5989',
  accentDim: 'rgba(117,100,151,0.48)',
  accentWash: 'rgba(84,114,166,0.10)',
  onAccent: '#FFFFFF',

  brand: '#756497',
  brandHover: '#8776A9',
  brandWash: 'rgba(117,100,151,0.11)',
  onBrand: '#FFFFFF',

  blue: '#5472A6',
  blueWash: 'rgba(84,114,166,0.10)',

  surfaceElevated: '#FFFFFF',
  fillControl: 'rgba(70,66,88,0.065)',

  bubbleUser: '#F1E9EE',
  bubbleUserBorder: 'rgba(117,100,151,0.14)',

  border: 'rgba(70,66,88,0.10)',
  borderStrong: 'rgba(70,66,88,0.17)',

  success: '#4D7C6B',
  successWash: 'rgba(77,124,107,0.11)',
  warning: '#A6722E',
  warningWash: 'rgba(166,114,46,0.11)',
  danger: '#A64456',
  dangerWash: 'rgba(166,68,86,0.10)',

  gold: '#C99355',
  goldWash: 'rgba(201,147,85,0.12)',
  sakura: '#C96D89',
  sakuraWash: 'rgba(201,109,137,0.11)',

  toolBg: 'rgba(70,66,88,0.03)',
  toolBorder: 'rgba(70,66,88,0.09)',

  scrim: 'rgba(34,29,44,0.34)',

  iconFrom: 'rgba(117,100,151,0.18)',
  iconTo: 'rgba(168,196,240,0.10)',
  iconText: '#5D4D7E',
  fadeBase: '#F1E9EE',
};

/** 深色主题（暮夜墨紫 × 浅紫藤 × 暖金萤火） */
export const darkPalette: Palette = {
  bg: '#111014',
  bgRaised: '#17161C',
  bgCard: '#201E26',
  bgOverlay: '#2A2732',
  bgHover: '#34303E',

  text: '#ECE9F1',
  textSecondary: '#B9B3C4',
  textTertiary: '#8B8599',
  textFaint: '#5D5869',

  accent: '#8FAFE2',
  accentBright: '#ADC7F0',
  accentDim: 'rgba(164,150,196,0.52)',
  accentWash: 'rgba(143,175,226,0.16)',
  onAccent: '#101420',

  brand: '#A496C4',
  brandHover: '#B4A7D2',
  brandWash: 'rgba(164,150,196,0.18)',
  onBrand: '#14121B',

  blue: '#8FAFE2',
  blueWash: 'rgba(143,175,226,0.16)',

  surfaceElevated: '#1A1820',
  fillControl: 'rgba(235,230,245,0.09)',

  bubbleUser: '#24212D',
  bubbleUserBorder: 'rgba(164,150,196,0.14)',

  border: 'rgba(235,230,245,0.09)',
  borderStrong: 'rgba(235,230,245,0.16)',

  success: '#739B8A',
  successWash: 'rgba(115,155,138,0.16)',
  warning: '#E0B06A',
  warningWash: 'rgba(224,176,106,0.16)',
  danger: '#E898AA',
  dangerWash: 'rgba(232,152,170,0.16)',

  gold: '#F7D291',
  goldWash: 'rgba(247,210,145,0.16)',
  sakura: '#FFA8C0',
  sakuraWash: 'rgba(255,168,192,0.16)',

  toolBg: 'rgba(235,230,245,0.035)',
  toolBorder: 'rgba(235,230,245,0.08)',

  scrim: 'rgba(8,7,12,0.62)',

  iconFrom: 'rgba(164,150,196,0.26)',
  iconTo: 'rgba(143,175,226,0.08)',
  iconText: '#C3B7E0',
  fadeBase: '#24212D',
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
