/**
 * R27.14 设置页排版常量与行尾形态规则。
 *
 * 尺寸一组写死在这里，页面与行组件都从这里取，避免各屏各写一套数字：
 *   页面左右留白 16 · 行最小高度 52 · 行左右 padding 16
 *   文字列上下 padding 11 · 图标块 30 / 内图形 18 · 图标块→文字 14
 *   行尾元素间 14 · 标题→副标题 2 · 组标题 上8 下8
 *   卡片底部 12（+下组标题 8 = 组间 20）
 *   分隔线 0.5dp，起点 60（有图标）/ 16（无图标）
 *   行标题 15.5/22 · 副标题 13/18 · 组标题 13/18 Medium · 行尾值 15/20
 *   图标块圆角 9 · 卡片圆角 16 · 胶囊全圆 · 开关 44×26
 */

/** 页面左右留白 */
export const SETTINGS_PAGE_MARGIN = 16;
/** 行最小高度 */
export const SETTINGS_ROW_MIN_HEIGHT = 52;
/** 行左右 padding */
export const SETTINGS_ROW_PADDING_H = 16;
/** 文字列上下 padding */
export const SETTINGS_ROW_TEXT_PADDING_V = 11;
/** 图标块边长 */
export const SETTINGS_ICON_TILE = 30;
/** 图标块里的图形边长 */
export const SETTINGS_ICON_GLYPH = 18;
/** 图标块到文字的间距 */
export const SETTINGS_ICON_GAP = 14;
/** 行尾元素之间的间距 */
export const SETTINGS_TRAILING_GAP = 14;
/** 标题到副标题的间距 */
export const SETTINGS_TITLE_SUBTITLE_GAP = 2;
/** 组标题上方留白 */
export const SETTINGS_GROUP_TITLE_TOP = 8;
/** 组标题下方留白 */
export const SETTINGS_GROUP_TITLE_BOTTOM = 8;
/** 卡片底部留白（再加下一组标题的 8 = 组间 20） */
export const SETTINGS_CARD_BOTTOM = 12;
/** 分隔线粗细（dp） */
export const SETTINGS_DIVIDER_WIDTH = 0.5;
/** 分隔线起点：有图标块时对齐文字起始线 */
export const SETTINGS_DIVIDER_INSET_ICON = 60;
/** 分隔线起点：无图标块时对齐行内边距 */
export const SETTINGS_DIVIDER_INSET_PLAIN = 16;

export const SETTINGS_ROW_TITLE_SIZE = 15.5;
export const SETTINGS_ROW_TITLE_LINE_HEIGHT = 22;
export const SETTINGS_ROW_SUBTITLE_SIZE = 13;
export const SETTINGS_ROW_SUBTITLE_LINE_HEIGHT = 18;
export const SETTINGS_GROUP_TITLE_SIZE = 13;
export const SETTINGS_GROUP_TITLE_LINE_HEIGHT = 18;
export const SETTINGS_ROW_VALUE_SIZE = 15;
export const SETTINGS_ROW_VALUE_LINE_HEIGHT = 20;

export const SETTINGS_ICON_TILE_RADIUS = 9;
export const SETTINGS_CARD_RADIUS = 16;
export const SETTINGS_SWITCH_WIDTH = 44;
export const SETTINGS_SWITCH_HEIGHT = 26;
/** 待完成设置的小黄点：只用色点，不附加状态文案 */
export const SETTINGS_ATTENTION_DOT_SIZE = 7;

/** 行尾值最多占「图标块以外宽度」的比例：值放不下时只省略值，标题不被挤没。 */
export const SETTINGS_VALUE_MAX_WIDTH_RATIO = 0.52;

/** 页内定位滚动时上下各留的空隙（dp） */
export const SETTINGS_FOCUS_SCROLL_PADDING = 72;
/** 高亮淡入 / 停留 / 淡出（ms） */
export const SETTINGS_FOCUS_FADE_IN_MS = 180;
export const SETTINGS_FOCUS_HOLD_MS = 650;
export const SETTINGS_FOCUS_FADE_OUT_MS = 600;
/** 高亮峰值透明度：浅色 / 深色 */
export const SETTINGS_FOCUS_PEAK_ALPHA_LIGHT = 0.16;
export const SETTINGS_FOCUS_PEAK_ALPHA_DARK = 0.28;

/**
 * 行尾只有四种形态，规则写死：
 *
 * | 形态 | 何时用 |
 * |---|---|
 * | arrow   | 点进去还有一页，行尾无需显示状态 |
 * | value   | 入口，且「现在选的是什么」在主界面看不到 |
 * | capsule | 入口，状态是 3 个离散档且需颜色区分（全首页限一处） |
 * | switch  | 这行的全部动作就是切换，没有子页 |
 */
export type RowTrailingForm = 'arrow' | 'value' | 'capsule' | 'switch';

export const ROW_TRAILING_FORMS: readonly RowTrailingForm[] = ['arrow', 'value', 'capsule', 'switch'];

/** 胶囊形态全首页只允许一处。 */
export const HOME_CAPSULE_BUDGET = 1;

/** 胶囊形态要求的离散档数。 */
export const CAPSULE_DISCRETE_LEVELS = 3;

export interface RowShape {
  /** 点进去还有一页吗 */
  hasSubPage: boolean;
  /** 「现在选的是什么」在主界面看不到吗（看不到才需要行尾值） */
  valueHiddenOnHome?: boolean;
  /** 状态是几个离散档 */
  discreteLevels?: number;
  /** 离散档需要颜色区分 */
  needsColor?: boolean;
  /** 这行的全部动作就是切换、没有子页 */
  toggleOnly?: boolean;
}

/**
 * 按规则推出行尾形态。四种形态之外一律报错：行尾样式写死在注册表里，
 * 规则之外的东西不该靠渲染时静默兜底。
 */
export function rowTrailingForm(shape: RowShape): RowTrailingForm {
  if (shape.toggleOnly) {
    if (shape.hasSubPage) {
      throw new Error('开关形态的行不能同时有子页');
    }
    return 'switch';
  }
  if (!shape.hasSubPage) {
    throw new Error('没有子页也不是纯切换的行不属于四种行尾形态');
  }
  if (shape.discreteLevels === CAPSULE_DISCRETE_LEVELS && shape.needsColor) {
    return 'capsule';
  }
  if (shape.valueHiddenOnHome) return 'value';
  return 'arrow';
}

/** 胶囊形态是否超预算；`forms` 按首页从上到下的顺序给。 */
export function capsuleOverBudget(forms: readonly RowTrailingForm[]): boolean {
  return forms.filter((form) => form === 'capsule').length > HOME_CAPSULE_BUDGET;
}

/**
 * 颜色只标记「需要你处理」。
 *
 * 正常 / 已开启 / 可用 一律用辅助灰字，只有 Warn / Bad 才上色。
 */
export type RowStatus = 'ok' | 'enabled' | 'available' | 'warn' | 'bad';
export type RowTone = 'neutral' | 'warn' | 'bad';

export function rowTone(status: RowStatus): RowTone {
  if (status === 'warn') return 'warn';
  if (status === 'bad') return 'bad';
  return 'neutral';
}
