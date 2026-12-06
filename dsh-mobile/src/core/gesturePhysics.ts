/**
 * 全站 1:1 物理跟手手势纯数学模块：
 * - 橡皮筋阻尼（iOS/原生渐近曲线，不撞死墙）
 * - 左侧边二级抽屉拉出/推回手势判定、进度映射与速度感知落位
 * - MotionModal 底部卡片 1:1 下拉关闭、遮罩透明度联动与内部 ScrollView 顶边交接
 * - VoiceCallScreen 立绘区向下轻拉微缩收起
 * - VoiceHoldButton 上滑阻尼跟随位移与连续进度
 * - SlideSegmented 两端越界橡皮筋阻尼
 * - 动态品牌高光色（hex → rgba）
 */

export const SIDEBAR_SYSTEM_EDGE_GUARD = 24;
export const SIDEBAR_RIGHT_EDGE_GUARD = 24;
export const SIDEBAR_EDGE_PRIORITY_MAX = 28;
export const SIDEBAR_OPEN_DX_MIN = 14;
export const SIDEBAR_CLOSE_DX_MIN = 10;
export const SIDEBAR_FLING_VELOCITY = 0.35;
export const SIDEBAR_OPEN_THRESHOLD = 0.38;
export const SIDEBAR_CLOSE_KEEP_THRESHOLD = 0.62;

export const SHEET_DRAG_START_DY = 6;
export const SHEET_DISMISS_VELOCITY = 0.55;
export const SHEET_DISMISS_RATIO = 0.28;

export const VOICE_CALL_COLLAPSE_DY_MIN = 14;
export const VOICE_CALL_COLLAPSE_VELOCITY = 0.65;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * 渐近橡皮筋阻尼函数：越界越远阻力越大，平滑趋近 dimension，绝不撞死墙。
 */
export function rubberBand(offset: number, dimension: number, coeff = 0.55): number {
  if (offset === 0 || dimension <= 0) return 0;
  const sign = offset < 0 ? -1 : 1;
  const abs = Math.abs(offset);
  const damped = (1 - 1 / ((abs * coeff) / dimension + 1)) * dimension;
  return sign * damped;
}

/** 侧边抽屉宽度：自适应屏宽，窄屏不挤占全部视觉，宽屏克制在 336dp 以内。 */
export function sidebarWidthForScreen(screenWidth: number): number {
  if (!Number.isFinite(screenWidth) || screenWidth <= 0) return 304;
  return Math.min(Math.max(280, Math.round(screenWidth * 0.82)), 336);
}

/** 侧边抽屉允许左内侧拉出的起手热区上限（避开右半屏操作与左边缘系统返回区）。 */
export function sidebarInnerEdgeMax(screenWidth: number): number {
  if (!Number.isFinite(screenWidth) || screenWidth <= 0) return 112;
  return Math.min(124, Math.max(88, Math.round(screenWidth * 0.30)));
}

/**
 * 判断起手位于可横滑子容器（空会话建议卡、代码块、横向附件轨）内时，
 * 侧边抽屉是否应让位给子容器：
 * - 左缘优先带（startX <= 28dp）：始终优先拉出侧边抽屉；
 * - 其余内容区且命中横滑子容器：让位给子容器，互不抢手势。
 */
export function shouldYieldSidebarOpenToChild(
  startX: number,
  childHorizontalActive: boolean,
): boolean {
  if (!childHorizontalActive) return false;
  return startX > SIDEBAR_EDGE_PRIORITY_MAX;
}

/**
 * 判断是否应从对话页任意内容区横向右拉 1:1 跟手拉出侧边抽屉：
 * - startX >= 24dp：让出 Android 左侧系统边缘返回手势区；
 * - startX <= screenWidth - 24dp：让出右侧系统边缘返回手势区；
 * - dx >= 14 && dx > |dy| * 1.5：严格水平右滑主导，纵向（|dy| >= |dx|）绝不抢消息列表滚屏；
 * - blocked === true：触摸落在横滑子容器（非左缘优先带）时让位子容器。
 */
export function isSidebarOpenGesture(
  startX: number,
  dx: number,
  dy: number,
  screenWidth: number,
  drawerOpen: boolean,
  blocked = false,
): boolean {
  if (drawerOpen || blocked) return false;
  if (startX < SIDEBAR_SYSTEM_EDGE_GUARD) return false;
  if (
    Number.isFinite(screenWidth) &&
    screenWidth > SIDEBAR_SYSTEM_EDGE_GUARD + SIDEBAR_RIGHT_EDGE_GUARD &&
    startX > screenWidth - SIDEBAR_RIGHT_EDGE_GUARD
  ) {
    return false;
  }
  if (dx < SIDEBAR_OPEN_DX_MIN) return false;
  return dx > Math.abs(dy) * 1.5;
}

/** 判断抽屉已打开时是否应由手势向左推回关闭（严格水平主导，不抢抽屉内聊天列表纵滑）。 */
export function isSidebarCloseGesture(dx: number, dy: number, drawerOpen: boolean): boolean {
  if (!drawerOpen) return false;
  if (dx > -SIDEBAR_CLOSE_DX_MIN) return false;
  return Math.abs(dx) > Math.abs(dy) * 1.35;
}

/** 将侧边抽屉手指横向位移实时映射为 [0, 1] 进度（1:1 贴手，左缘紧贴无裂隙）。 */
export function sidebarDragProgress(startProgress: number, dx: number, drawerWidth: number): number {
  if (drawerWidth <= 0) return clamp(startProgress, 0, 1);
  return clamp(startProgress + dx / drawerWidth, 0, 1);
}

/** 松手后根据当前进度与甩动速度决定抽屉最终是展开还是关闭。 */
export function shouldSettleSidebarOpen(progress: number, vx: number, wasOpen: boolean): boolean {
  if (vx >= SIDEBAR_FLING_VELOCITY) return true;
  if (vx <= -SIDEBAR_FLING_VELOCITY) return false;
  return wasOpen ? progress > SIDEBAR_CLOSE_KEEP_THRESHOLD : progress >= SIDEBAR_OPEN_THRESHOLD;
}

/**
 * 底部弹窗（MotionModal SheetPanel / SheetScrollPanel）下拉位移映射：
 * - 向下（dy >= 0）：1:1 贴手下移
 * - 向上（dy < 0）：柔和橡皮筋过拉阻尼（不撞死墙）
 */
export function sheetDragOffset(dy: number, sheetHeight: number): number {
  if (dy >= 0) return dy;
  const limit = Math.max(sheetHeight * 0.24, 68);
  return -rubberBand(-dy, limit, 0.36);
}

/** 底部弹窗遮罩透明度随下拉距离实时插值（[0, 1]）。 */
export function sheetScrimOpacity(dragY: number, sheetHeight: number): number {
  if (dragY <= 0) return 1;
  const span = Math.max(sheetHeight, 240);
  return clamp(1 - dragY / span, 0, 1);
}

/** 判断底部弹窗内部存在 ScrollView 时是否可无缝交接给下拉关闭手势。 */
export function canStartSheetDrag(dx: number, dy: number, scrollOffsetY: number): boolean {
  if (scrollOffsetY > 1) return false;
  if (dy < SHEET_DRAG_START_DY) return false;
  return dy > Math.abs(dx) * 1.25;
}

/** 松手后判断底部弹窗是否满足关闭条件（距离阈值或向下甩动速度）。 */
export function shouldDismissSheet(dy: number, vy: number, sheetHeight: number): boolean {
  if (dy <= 0) return false;
  if (vy >= SHEET_DISMISS_VELOCITY && dy > 18) return true;
  const threshold = clamp(sheetHeight * SHEET_DISMISS_RATIO, 72, 160);
  return dy >= threshold;
}

/**
 * 全屏语音通话立绘区下拉收起判定与 1:1 实时微缩变换：
 * 明确区分单点打断（dy < 14）、顶部/底部按钮点击（startY 越界）与向下轻拉。
 */
export function isVoiceCallPullGesture(
  startY: number,
  dx: number,
  dy: number,
  topGuard: number,
  bottomGuard: number,
): boolean {
  if (startY < topGuard || startY > bottomGuard) return false;
  if (dy < VOICE_CALL_COLLAPSE_DY_MIN) return false;
  return dy > Math.abs(dx) * 1.4;
}

export function voiceCallPullTransform(
  dy: number,
  screenHeight: number,
): { translateY: number; scale: number; borderRadius: number; opacity: number; progress: number } {
  const span = Math.max(screenHeight * 0.45, 240);
  if (dy < 0) {
    return {
      translateY: -rubberBand(-dy, 52, 0.28),
      scale: 1,
      borderRadius: 0,
      opacity: 1,
      progress: 0,
    };
  }
  const progress = clamp(dy / span, 0, 1);
  return {
    translateY: dy * 0.72,
    scale: 1 - progress * 0.11,
    borderRadius: Math.round(progress * 28),
    opacity: 1 - progress * 0.22,
    progress,
  };
}

export function shouldCollapseVoiceCall(dy: number, vy: number, screenHeight: number): boolean {
  if (dy <= 0) return false;
  if (vy >= VOICE_CALL_COLLAPSE_VELOCITY && dy > 24) return true;
  const threshold = clamp(screenHeight * 0.18, 96, 170);
  return dy >= threshold;
}

/**
 * 按住说话上滑时的连续阻尼跟随偏移：
 * 按钮轻微上浮（最多 18dp），浮层更明显随手上提（最多 34dp），并输出 [0, 1] 连续进度。
 */
export function voiceHoldDragOffset(
  rise: number,
  cancelDistance = 136,
): { buttonY: number; feedbackY: number; progress: number } {
  if (rise >= 0) {
    return {
      buttonY: -rubberBand(rise, 18, 0.24),
      feedbackY: -rubberBand(rise, 34, 0.34),
      progress: clamp(rise / Math.max(cancelDistance, 1), 0, 1),
    };
  }
  const down = -rise;
  return {
    buttonY: rubberBand(down, 5, 0.18),
    feedbackY: rubberBand(down, 8, 0.2),
    progress: 0,
  };
}

/** 分段控件拖动越界时的柔和橡皮筋阻尼映射。 */
export function segmentedDragPosition(rawPos: number, maxIndex: number): number {
  const safeMax = Math.max(0, maxIndex);
  if (rawPos < 0) return -rubberBand(-rawPos, 0.32, 0.52);
  if (rawPos > safeMax) return safeMax + rubberBand(rawPos - safeMax, 0.32, 0.52);
  return rawPos;
}

/** 将主题 #RRGGBB / #RGB 品牌色转为带透明度的 rgba 字符串，用于动态按压高光。 */
export function brandAlphaColor(hex: string | undefined, alpha: number, fallback = 'rgba(117,100,151,0.11)'): string {
  if (!hex || typeof hex !== 'string') return fallback;
  const clean = hex.trim();
  if (!clean.startsWith('#')) return fallback;
  const body = clean.slice(1);
  let r: number;
  let g: number;
  let b: number;
  if (body.length === 3) {
    r = parseInt(body[0] + body[0], 16);
    g = parseInt(body[1] + body[1], 16);
    b = parseInt(body[2] + body[2], 16);
  } else if (body.length === 6) {
    r = parseInt(body.slice(0, 2), 16);
    g = parseInt(body.slice(2, 4), 16);
    b = parseInt(body.slice(4, 6), 16);
  } else {
    return fallback;
  }
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return fallback;
  const a = Math.round(clamp(alpha, 0, 1) * 1000) / 1000;
  return `rgba(${r},${g},${b},${a})`;
}
