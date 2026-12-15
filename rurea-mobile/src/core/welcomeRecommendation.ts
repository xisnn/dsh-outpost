/**
 * 新对话统一推荐区的纯状态选择器（零 React Native 依赖，可完整单测）：
 * - 记忆优先：已配置模型 + 缓存声明有记忆 + 仍有未划掉的卡 → memory；
 * - 固定任务兜底：未配置模型 / 缓存尚未生成 / 读取失败 / 无记忆 / 记忆卡全部划掉 → fallback；
 * - 首次进入与任何 reset 边界（切换会话、切换伙伴、新缓存）一律默认收起。
 *
 * 组件层只读这一个选择器，因此记忆卡与固定四卡永远不会同时渲染。
 */

export type WelcomeRecommendationSource = 'memory' | 'fallback';

export interface WelcomeRecommendationCardLike {
  readonly id: string;
}

export interface WelcomeRecommendationInput<T extends WelcomeRecommendationCardLike> {
  /** 是否已配置模型；未配置时不使用记忆推荐。 */
  readonly configured: boolean;
  /** welcomeCache.hasMemory；缓存尚未生成或读取失败时为 false/undefined/null。 */
  readonly hasMemory?: boolean | null;
  /** welcomeCache.cards；缓存尚未生成或读取失败时为 null/undefined/空数组。 */
  readonly cards?: readonly T[] | null;
  /** 本轮已划掉的记忆卡 id。 */
  readonly dismissedIds?: readonly string[];
  /** 固定任务兜底卡数量。 */
  readonly fallbackCount?: number;
  /** 记忆卡最多展示几张。 */
  readonly memoryLimit?: number;
}

export interface WelcomeRecommendationState<T extends WelcomeRecommendationCardLike> {
  readonly source: WelcomeRecommendationSource;
  /** 当前来源下仍然可见的记忆卡（fallback 时为空数组）。 */
  readonly memoryCards: readonly T[];
  /** 当前来源下用户实际能看到的卡片数量。 */
  readonly cardCount: number;
  /** 记忆卡是否曾存在但已全部划掉。 */
  readonly allMemoryDismissed: boolean;
  /** 收起态紧凑入口文案（含来源与数量）。 */
  readonly entryLabel: string;
  /** 首次进入与每次 reset 后一律默认收起。 */
  readonly defaultExpanded: false;
}

export const WELCOME_MEMORY_CARD_LIMIT = 3;
export const WELCOME_FALLBACK_CARD_COUNT = 4;

/**
 * 收起态紧凑入口文案：记忆来源写「为你推荐 · N」，固定任务兜底写「试试这些 · N」。
 */
export function welcomeRecommendationEntryLabel(
  source: WelcomeRecommendationSource,
  cardCount: number,
): string {
  const safeCount = Number.isFinite(cardCount) && cardCount > 0 ? Math.round(cardCount) : 0;
  return source === 'memory' ? `为你推荐 · ${safeCount}` : `试试这些 · ${safeCount}`;
}

/**
 * 选择当前推荐来源与可见卡片。任何一组卡都不会与另一组叠加渲染。
 */
export function selectWelcomeRecommendation<T extends WelcomeRecommendationCardLike>(
  input: WelcomeRecommendationInput<T>,
): WelcomeRecommendationState<T> {
  const memoryLimit = input.memoryLimit ?? WELCOME_MEMORY_CARD_LIMIT;
  const fallbackCount = input.fallbackCount ?? WELCOME_FALLBACK_CARD_COUNT;
  const dismissed = new Set(input.dismissedIds ?? []);
  const rawCards = Array.isArray(input.cards) ? input.cards.slice(0, memoryLimit) : [];
  const visibleCards = rawCards.filter((card) => !dismissed.has(card.id));
  const allMemoryDismissed = rawCards.length > 0 && visibleCards.length === 0;
  const useMemory = Boolean(input.configured) && input.hasMemory === true && visibleCards.length > 0;

  const source: WelcomeRecommendationSource = useMemory ? 'memory' : 'fallback';
  const cardCount = useMemory ? visibleCards.length : fallbackCount;

  return {
    source,
    memoryCards: useMemory ? visibleCards : [],
    cardCount,
    allMemoryDismissed,
    entryLabel: welcomeRecommendationEntryLabel(source, cardCount),
    defaultExpanded: false,
  };
}

export interface WelcomeRecommendationResetKeyInput {
  readonly sessionKey?: string | null;
  readonly buddySessionId?: string | null;
  readonly generatedAt?: number | null;
}

/**
 * reset 边界键：切换会话、切换伙伴或拿到新缓存时都会变化，变化即回到默认收起。
 */
export function welcomeRecommendationResetKey(input: WelcomeRecommendationResetKeyInput): string {
  const session = input.sessionKey ?? '';
  const buddy = input.buddySessionId ?? '';
  const generatedAt = Number.isFinite(input.generatedAt) ? String(input.generatedAt) : '';
  return `${session}|${buddy}|${generatedAt}`;
}

/**
 * 是否跨越了 reset 边界（切换会话 / 伙伴 / 新缓存）。
 */
export function shouldResetWelcomeRecommendation(previousKey: string, nextKey: string): boolean {
  return previousKey !== nextKey;
}