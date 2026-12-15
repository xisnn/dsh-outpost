/**
 * 1:1 physical follow-finger gesture math for the empty-session memory
 * recommendation card deck:
 * - Optical vertical centering (~45% golden center) in default collapsed state;
 * - Upper & lower stacked deck peek cards fanning smoothly apart on swipe-up;
 * - Swipe up to expand 2-3 cards, swipe down to collapse back into the stacked card;
 * - 1:1 horizontal left/right swipe to dismiss individual suggestion cards
 *   (strict axis lock, yielding <=28dp left screen edge to the sidebar drawer).
 *
 * Pure TS, zero React Native runtime dependency, fully unit-testable.
 */

export const WELCOME_EXPAND_DRAG_PX = 136;
/** 纵向拖拽认领阈值：低于此值一律视为点按抖动，避免吞掉滚动与轻点。 */
export const WELCOME_SWIPE_MIN_PX = 12;
export const WELCOME_AVATAR_SLOT_HEIGHT_PX = 108;
export const WELCOME_BUDDY_AVATAR_SLOT_HEIGHT_PX = 98;
export const WELCOME_HERO_COLLAPSE_OPACITY_END = 0.55;

/** Optical vertical center ratio (44%–46% golden midpoint between top bar and composer). */
export const WELCOME_OPTICAL_CENTER_RATIO = 0.45;
export const WELCOME_COLLAPSED_MIN_TOP_PX = 24;
export const WELCOME_EXPANDED_TOP_PX = 12;

/** Horizontal card dismiss thresholds & sidebar left-edge yield zone. */
export const WELCOME_SIDEBAR_EDGE_YIELD_PX = 28;
export const WELCOME_CARD_DISMISS_RATIO = 0.32;
export const WELCOME_CARD_DISMISS_VELOCITY = 0.45;
export const WELCOME_CARD_DISMISS_DX_MIN = 8;

export interface WelcomeHeroAvatarState {
  readonly opacity: number;
  readonly scale: number;
  readonly heightRatio: number;
  readonly translateY: number;
}

export interface WelcomeStackFoldState {
  readonly topOffsetY: number;
  readonly topScaleX: number;
  readonly topOpacity: number;
  readonly bottom1OffsetY: number;
  readonly bottom1ScaleX: number;
  readonly bottom1Opacity: number;
  readonly bottom2OffsetY: number;
  readonly bottom2ScaleX: number;
  readonly bottom2Opacity: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Computes top padding to optically center the collapsed empty-session block
 * (avatar + greeting + stacked card) at ~45% between top bar and bottom composer.
 * Clamps safely when viewport is compact (e.g. keyboard open) or unmeasured.
 */
export function computeWelcomeOpticalTopPadding(
  viewportHeight: number,
  contentHeight: number,
  minTop = WELCOME_COLLAPSED_MIN_TOP_PX,
): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return Math.max(minTop, 32);
  }
  const safeContent = Number.isFinite(contentHeight) && contentHeight > 0 ? contentHeight : 260;
  const targetCenterY = viewportHeight * WELCOME_OPTICAL_CENTER_RATIO;
  const idealTop = Math.round(targetCenterY - safeContent / 2);
  const maxTop = Math.max(minTop, Math.round(viewportHeight - safeContent - 16));
  return Math.max(minTop, Math.min(idealTop, maxTop));
}

/**
 * Computes upper & lower stacked deck peek card transforms as swipe-up progress
 * advances from 0 (folded stack) to 1 (fanned out into expanded cards).
 * Under Reduce Motion, omits translate/scale displacement and fades cleanly.
 */
export function computeWelcomeStackFoldState(
  progress: number,
  reduceMotion = false,
): WelcomeStackFoldState {
  const p = clamp01(progress);
  const fade = clamp01(1 - p / 0.55);
  if (reduceMotion) {
    const reducedFade = 1 - p;
    return {
      topOffsetY: 0,
      topScaleX: 1,
      topOpacity: 0.78 * reducedFade,
      bottom1OffsetY: 0,
      bottom1ScaleX: 1,
      bottom1Opacity: 0.88 * reducedFade,
      bottom2OffsetY: 0,
      bottom2ScaleX: 1,
      bottom2Opacity: 0.56 * reducedFade,
    };
  }
  return {
    topOffsetY: p === 0 ? 0 : -16 * p,
    topScaleX: 1 + 0.04 * p,
    topOpacity: 0.78 * fade,
    bottom1OffsetY: 16 * p,
    bottom1ScaleX: 1 + 0.04 * p,
    bottom1Opacity: 0.88 * fade,
    bottom2OffsetY: 26 * p,
    bottom2ScaleX: 1 + 0.05 * p,
    bottom2Opacity: 0.56 * fade,
  };
}

/**
 * Computes hero avatar retreat geometry as the recommendation deck expands (0 -> 1)
 * and restores smoothly on collapse (1 -> 0).
 * Under Reduce Motion, switches cleanly without partial scale/translate displacement.
 */
export function computeWelcomeHeroAvatarState(
  progress: number,
  reduceMotion = false,
): WelcomeHeroAvatarState {
  const p = clamp01(progress);
  if (reduceMotion) {
    const visible = p < 0.5;
    return {
      opacity: visible ? 1 : 0,
      scale: 1,
      heightRatio: visible ? 1 : 0,
      translateY: 0,
    };
  }
  const opacity = clamp01(1 - p / WELCOME_HERO_COLLAPSE_OPACITY_END);
  const scale = 1 - 0.16 * p;
  const heightRatio = 1 - p;
  const translateY = p === 0 ? 0 : -12 * p;
  return { opacity, scale, heightRatio, translateY };
}

/**
 * Computes continuous 1:1 follow-finger progress in [0, 1] from a vertical drag delta `dy`.
 * - Negative `dy` (swiping up) increases progress toward 1 (expanded).
 * - Positive `dy` (swiping down) decreases progress toward 0 (collapsed).
 */
export function welcomeSwipeProgress(
  startExpanded: boolean,
  dy: number,
  distancePx = WELCOME_EXPAND_DRAG_PX,
): number {
  const span = Math.max(48, distancePx);
  const base = startExpanded ? 1 : 0;
  return clamp01(base - dy / span);
}

/**
 * Decides whether releasing the gesture should settle expanded (`true`) or collapsed (`false`),
 * combining displacement threshold with vertical flick velocity (`vy`, negative = upward flick).
 */
export function shouldSettleWelcomeExpanded(
  progress: number,
  vy: number,
  startExpanded: boolean,
): boolean {
  if (vy <= -0.35) return true;
  if (vy >= 0.35) return false;
  return startExpanded ? progress >= 0.62 : progress >= 0.34;
}

/**
 * Claims vertical drag without interfering with horizontal card dismiss,
 * horizontal sidebar edge-swipe, or inner scroll content when expanded.
 */
export function isWelcomeSwipeGesture(params: {
  dx: number;
  dy: number;
  expanded: boolean;
  innerScrollY: number;
}): boolean {
  const { dx, dy, expanded, innerScrollY } = params;
  if (Math.abs(dy) < WELCOME_SWIPE_MIN_PX) return false;
  if (Math.abs(dy) <= Math.abs(dx) * 1.25) return false;
  if (!expanded) {
    // Collapsed: only upward drag expands the deck.
    return dy <= -WELCOME_SWIPE_MIN_PX;
  }
  // Expanded: downward drag collapses ONLY when inner card list is at top.
  return dy >= WELCOME_SWIPE_MIN_PX && innerScrollY <= 1;
}

/**
 * Claims horizontal left/right drag on a welcome suggestion card to dismiss it.
 * - Strict axis lock: `|dx| > |dy| * 1.15` (mutually exclusive with vertical expand/collapse).
 * - Screen left edge (`startX <= 28dp`) right-swipe always yields to the sidebar drawer.
 */
export function isWelcomeCardDismissGesture(params: {
  startX: number;
  dx: number;
  dy: number;
}): boolean {
  const { startX, dx, dy } = params;
  if (dx > 0 && startX <= WELCOME_SIDEBAR_EDGE_YIELD_PX) return false;
  if (Math.abs(dx) < WELCOME_CARD_DISMISS_DX_MIN) return false;
  return Math.abs(dx) > Math.abs(dy) * 1.15;
}

/**
 * Decides whether releasing a horizontal card drag dismisses the card
 * (~32% card width displacement or consistent-direction flick velocity).
 */
export function shouldDismissWelcomeCard(
  dx: number,
  vx: number,
  cardWidth: number,
): boolean {
  const width = Math.max(180, Number.isFinite(cardWidth) && cardWidth > 0 ? cardWidth : 320);
  if (Math.abs(vx) >= WELCOME_CARD_DISMISS_VELOCITY && Math.abs(dx) >= 20) {
    return dx * vx > 0;
  }
  return Math.abs(dx) >= width * WELCOME_CARD_DISMISS_RATIO;
}

export function timeSlotForHour(hour: number): 'morning' | 'afternoon' | 'evening' | 'night' {
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 23) return 'evening';
  return 'night';
}
