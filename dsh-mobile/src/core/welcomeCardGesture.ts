/**
 * 1:1 physical follow-finger gesture math for the empty-session memory
 * recommendation card deck (swipe up to expand 2-3 cards, swipe down to collapse
 * back into the single compact card).
 *
 * Pure TS, zero React Native runtime dependency, fully unit-testable.
 */

export const WELCOME_EXPAND_DRAG_PX = 136;
export const WELCOME_AVATAR_SLOT_HEIGHT_PX = 108;
export const WELCOME_BUDDY_AVATAR_SLOT_HEIGHT_PX = 98;
export const WELCOME_HERO_COLLAPSE_OPACITY_END = 0.55;

export interface WelcomeHeroAvatarState {
  readonly opacity: number;
  readonly scale: number;
  readonly heightRatio: number;
  readonly translateY: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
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
 * Claims vertical drag without interfering with horizontal sidebar edge-swipe or
 * inner scroll content when expanded.
 */
export function isWelcomeSwipeGesture(params: {
  dx: number;
  dy: number;
  expanded: boolean;
  innerScrollY: number;
}): boolean {
  const { dx, dy, expanded, innerScrollY } = params;
  if (Math.abs(dy) < 8) return false;
  if (Math.abs(dy) <= Math.abs(dx) * 1.25) return false;
  if (!expanded) {
    // Collapsed: only upward drag expands the deck.
    return dy < -8;
  }
  // Expanded: downward drag collapses ONLY when inner card list is at top.
  return dy > 8 && innerScrollY <= 1;
}

export function timeSlotForHour(hour: number): 'morning' | 'afternoon' | 'evening' | 'night' {
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 23) return 'evening';
  return 'night';
}
