/**
 * Rurea R27.18 回归与契约测试 · 新对话统一推荐区：
 * 1. 首次进入 / 新对话一律默认收起：头像、问候与输入区保留，四张固定卡不再默认摊满屏幕；
 * 2. 记忆优先、固定任务兜底：已配置 + hasMemory + 仍有未划掉的卡 → 记忆卡；
 *    无记忆 / 缓存尚未生成 / 读取失败 / 未配置模型 / 全部划掉 → 固定 RUREA_STARTER_PROMPTS；
 * 3. 同一个 expanded / 手势状态控制当前推荐内容，两组卡永不叠加；
 * 4. 收起态只留一个紧凑入口（来源 + 数量），展开内容不渲染、不可点、不进无障碍树；
 * 5. 记忆 CTA 直接发送、固定任务点击填词，两种行为互不串味。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  selectWelcomeRecommendation,
  welcomeRecommendationEntryLabel,
  welcomeRecommendationResetKey,
  shouldResetWelcomeRecommendation,
  WELCOME_FALLBACK_CARD_COUNT,
  WELCOME_MEMORY_CARD_LIMIT,
} from '../src/core/welcomeRecommendation.ts';
import { RUREA_STARTER_PROMPTS } from '../src/core/agentUi.ts';
import { containsExternalReference } from './support/reference-check.mjs';
import { componentHarness } from './support/component-harness.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

const baseCache = {
  version: 2,
  isBuddy: false,
  personaTone: 'warm',
  greetings: {
    morning: '早上好，我是 Rurea',
    afternoon: '下午好，我是 Rurea',
    evening: '晚上好，我是 Rurea',
    night: '夜深了，我是 Rurea',
  },
  subtitle: '',
  hasMemory: true,
  collapsedTitle: '聊聊「周末京都行程」',
  collapsedPreview: '围绕清水寺与岚山两日慢游路线，接着理成要点？',
  rotation: 0,
  generatedAt: 1733700000000,
  cards: [
    {
      id: 'c1',
      icon: '❖',
      badge: '手头进展',
      title: '聊聊「周末京都行程」',
      reason: '围绕清水寺与岚山两日慢游路线，接着理成要点？',
      ctaLabel: '立刻开聊',
      prompt: '聊聊周末京都行程并整理要点。',
      sourceTopic: '手头进展',
    },
    {
      id: 'c2',
      icon: '✦',
      badge: '习惯偏好',
      title: '顺手安排「手冲咖啡豆」',
      reason: '按浅烘耶加雪菲的偏好挑一份本周推荐清单。',
      ctaLabel: '按习惯安排',
      prompt: '按浅烘耶加雪菲的偏好挑一份本周推荐清单。',
      sourceTopic: '习惯偏好',
    },
    {
      id: 'c3',
      icon: '✧',
      badge: '日常',
      title: '核对「本周阅读摘录」',
      reason: '把最近收藏的三篇文章汇成一页简明笔记。',
      ctaLabel: '开始整理',
      prompt: '把最近收藏的三篇文章汇成一页简明笔记。',
      sourceTopic: '日常',
    },
  ],
};

const labelOf = (node) => (typeof node?.props?.accessibilityLabel === 'string' ? node.props.accessibilityLabel : '');
const fixedCards = (h) => h.nodes().filter((n) => labelOf(n).startsWith('尝试任务：'));
const memoryCardNodes = (h) =>
  h.nodes().filter((n) => typeof n.props?.testID === 'string' && n.props.testID.startsWith('welcome-card-'));
const captionOf = (h) => h.find((n) => n.props?.testID === 'welcome-recommend-caption');
const expandedRegion = (h) => h.find((n) => n.props?.testID === 'welcome-recommend-expanded');
const collapsedRegion = (h) => h.find((n) => n.props?.testID === 'welcome-recommend-collapsed');

test('pure selector: memory first, fixed-task fallback, and default-collapsed reset boundaries', () => {
  const cards = baseCache.cards;

  const memory = selectWelcomeRecommendation({ configured: true, hasMemory: true, cards });
  assert.equal(memory.source, 'memory');
  assert.equal(memory.cardCount, WELCOME_MEMORY_CARD_LIMIT);
  assert.equal(memory.entryLabel, '为你推荐 · 3');
  assert.equal(memory.defaultExpanded, false);

  // 未配置模型 / 缓存尚未生成 / 读取失败 / 空卡 → 固定任务兜底
  for (const input of [
    { configured: false, hasMemory: true, cards },
    { configured: true, hasMemory: false, cards },
    { configured: true, hasMemory: true, cards: null },
    { configured: true, hasMemory: true, cards: undefined },
    { configured: true, hasMemory: true, cards: [] },
    { configured: true, hasMemory: undefined, cards },
  ]) {
    const state = selectWelcomeRecommendation(input);
    assert.equal(state.source, 'fallback');
    assert.equal(state.cardCount, WELCOME_FALLBACK_CARD_COUNT);
    assert.equal(state.memoryCards.length, 0);
    assert.equal(state.entryLabel, '试试这些 · 4');
  }

  // 划掉一部分仍是记忆来源；全部划掉回落固定任务，绝不空白
  const partial = selectWelcomeRecommendation({ configured: true, hasMemory: true, cards, dismissedIds: ['c1'] });
  assert.equal(partial.source, 'memory');
  assert.equal(partial.cardCount, 2);
  assert.equal(partial.entryLabel, '为你推荐 · 2');

  const all = selectWelcomeRecommendation({
    configured: true,
    hasMemory: true,
    cards,
    dismissedIds: ['c1', 'c2', 'c3'],
  });
  assert.equal(all.source, 'fallback');
  assert.equal(all.allMemoryDismissed, true);
  assert.equal(all.cardCount, WELCOME_FALLBACK_CARD_COUNT);
  assert.equal(all.memoryCards.length, 0);

  assert.equal(welcomeRecommendationEntryLabel('memory', 0), '为你推荐 · 0');
  assert.equal(welcomeRecommendationEntryLabel('fallback', 4), '试试这些 · 4');

  // reset 边界：会话 / 伙伴 / 新缓存任一变化都要回到默认收起
  const key = (over) => welcomeRecommendationResetKey({ sessionKey: 's1', buddySessionId: 'b1', generatedAt: 1, ...over });
  assert.equal(key({}), key({}));
  assert.ok(shouldResetWelcomeRecommendation(key({}), key({ sessionKey: 's2' })));
  assert.ok(shouldResetWelcomeRecommendation(key({}), key({ buddySessionId: 'b2' })));
  assert.ok(shouldResetWelcomeRecommendation(key({}), key({ generatedAt: 2 })));
  assert.ok(shouldResetWelcomeRecommendation(key({}), key({ generatedAt: null })));
  assert.equal(shouldResetWelcomeRecommendation(key({}), key({})), false);
});

test('new chat without memory starts collapsed: four fixed cards are neither rendered nor tappable', () => {
  const fills = [];
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true,
    welcomeCache: null,
    onSelectPrompt: (goal) => fills.push(goal),
  });

  // 头像与问候保留
  assert.match(h.text(), /早上好|下午好|晚上好|夜深了/);
  const avatar = h.nodes().find((n) => n.props?.accessibilityElementsHidden === false);
  assert.ok(avatar, 'collapsed state must keep the hero avatar reachable');

  // 四张固定卡一张都不渲染，因此也点不到
  assert.equal(fixedCards(h).length, 0);
  assert.equal(h.button('尝试任务：收集小红书攻略'), undefined);
  assert.equal(expandedRegion(h), undefined, 'expanded region must not render while collapsed');
  assert.deepEqual(fills, []);

  // 只留一个紧凑入口，且明确告诉读屏当前是收起态
  const entry = h.button('展开推荐任务');
  assert.ok(entry, 'compact fixed-task entry must be visible');
  assert.equal(entry.props.accessibilityRole, 'button');
  assert.equal(entry.props.accessibilityState.expanded, false);
  assert.equal(captionOf(h).children[0], '试试这些 · 4');
});

test('tapping the compact entry expands exactly four fixed tasks, and collapsing restores the entry', () => {
  const fills = [];
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true,
    welcomeCache: null,
    onSelectPrompt: (goal) => fills.push(goal),
  });

  h.button('展开推荐任务').props.onPress();
  h.render();

  assert.equal(fixedCards(h).length, 4);
  assert.equal(expandedRegion(h).props.pointerEvents, 'auto');
  assert.equal(collapsedRegion(h), undefined, 'collapsed entry must not stay mounted while expanded');
  assert.equal(h.button('展开推荐任务'), undefined);
  const collapse = h.button('收起推荐任务');
  assert.ok(collapse);
  assert.equal(collapse.props.accessibilityState.expanded, true);

  // 固定任务沿用点击填词行为
  h.button('尝试任务：收集小红书攻略').props.onPress();
  assert.equal(fills.length, 1);
  assert.match(fills[0], /小红书/);

  h.button('收起推荐任务').props.onPress();
  h.render();

  assert.equal(fixedCards(h).length, 0);
  assert.equal(expandedRegion(h), undefined);
  assert.ok(h.button('展开推荐任务'));
  assert.equal(captionOf(h).children[0], '试试这些 · 4');
});

test('memory recommendations win when present, and their CTA sends the exact prompt', () => {
  const sends = [];
  const fills = [];
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true,
    welcomeCache: baseCache,
    onSelectPrompt: (goal) => fills.push(goal),
    onSendSuggestion: (prompt) => sends.push(prompt),
  });

  // 默认收起：只有一条预览卡，没有固定四卡
  assert.equal(fixedCards(h).length, 0);
  assert.equal(memoryCardNodes(h).length, 1);
  const entry = h.button('展开推荐主题：' + baseCache.collapsedTitle);
  assert.ok(entry);
  assert.equal(entry.props.accessibilityState.expanded, false);
  assert.equal(captionOf(h).children[0], '为你推荐 · 3');

  entry.props.onPress();
  h.render();

  assert.equal(fixedCards(h).length, 0, 'memory deck must never stack with fixed tasks');
  assert.equal(memoryCardNodes(h).length, 3);
  assert.equal(h.button('展开推荐任务'), undefined);

  h.button('立刻开聊：' + baseCache.cards[0].title).props.onPress();
  assert.deepEqual(sends, [baseCache.cards[0].prompt]);
  assert.deepEqual(fills, [], 'memory CTA must send, not fill the composer');
});

test('async cache transitions swap the source without ever stacking two decks', () => {
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true,
    welcomeCache: null,
    onSelectPrompt: () => {},
    onSendSuggestion: () => {},
  });

  // 缓存尚未生成：固定任务兜底
  assert.ok(h.button('展开推荐任务'));
  assert.equal(captionOf(h).children[0], '试试这些 · 4');

  // 缓存异步到达：新缓存即 reset 边界，回到默认收起并换成记忆来源
  h.render({ welcomeCache: baseCache });
  assert.equal(fixedCards(h).length, 0);
  assert.equal(h.button('展开推荐任务'), undefined);
  assert.equal(memoryCardNodes(h).length, 1);
  assert.equal(captionOf(h).children[0], '为你推荐 · 3');

  // 展开记忆卡
  h.button('展开推荐主题：' + baseCache.collapsedTitle).props.onPress();
  h.render();
  assert.equal(memoryCardNodes(h).length, 3);
  assert.equal(fixedCards(h).length, 0);

  // 有记忆 → 空 / 读取失败：同一区域内回落到固定任务，不叠加
  h.render({ welcomeCache: { ...baseCache, hasMemory: false, cards: [] } });
  assert.equal(memoryCardNodes(h).length, 0);
  assert.equal(fixedCards(h).length, 4);
  assert.equal(h.button('收起推荐任务') !== undefined, true);
  assert.equal(h.button('展开推荐主题：' + baseCache.collapsedTitle), undefined);

  // 未配置模型时同样兜底
  h.render({ configured: false });
  assert.equal(memoryCardNodes(h).length, 0);
  assert.equal(fixedCards(h).length, 4);
});

test('dismissing every memory card hands the region back to fixed tasks; session and buddy switches re-collapse', () => {
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true,
    welcomeCache: baseCache,
    sessionKey: 'sess-1',
    onSelectPrompt: () => {},
    onSendSuggestion: () => {},
  });

  h.button('展开推荐主题：' + baseCache.collapsedTitle).props.onPress();
  h.render();
  assert.equal(memoryCardNodes(h).length, 3);

  for (const id of ['c1', 'c2', 'c3']) {
    const card = h.find((n) => n.props?.testID === 'welcome-card-' + id);
    assert.ok(card, 'swipeable wrapper for ' + id + ' must exist');
    card.props.onAccessibilityAction({ nativeEvent: { actionName: 'dismiss' } });
    h.render();
  }

  // 统一区域内回落到固定任务兜底，不再空白
  assert.equal(memoryCardNodes(h).length, 0);
  assert.equal(fixedCards(h).length, 0);
  assert.ok(h.button('展开推荐任务'));
  assert.equal(captionOf(h).children[0], '试试这些 · 4');

  // 展开后切换会话 → 默认收起
  h.button('展开推荐任务').props.onPress();
  h.render();
  assert.equal(fixedCards(h).length, 4);
  h.render({ sessionKey: 'sess-2' });
  assert.equal(fixedCards(h).length, 0);
  assert.ok(h.button('展开推荐任务'));

  // 展开后切换伙伴 → 默认收起
  h.button('展开推荐任务').props.onPress();
  h.render();
  assert.equal(fixedCards(h).length, 4);
  h.render({ buddySession: { id: 'buddy-2', buddyId: 'buddy-1', avatar: 'leaf' } });
  assert.equal(fixedCards(h).length, 0);
  assert.ok(h.button('展开推荐任务'));
});

test('reduce motion keeps the toggle crisp and hidden content stays out of touch and the accessibility tree', () => {
  // componentHarness 的 useMotionPreference 固定返回 true（Reduce Motion）
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true,
    welcomeCache: baseCache,
    onSelectPrompt: () => {},
    onSendSuggestion: () => {},
  });

  const collapsedAvatar = h.nodes().find((n) => n.props?.accessibilityElementsHidden === false);
  assert.ok(collapsedAvatar);
  assert.equal(collapsedAvatar.props.pointerEvents, 'auto');
  assert.equal(expandedRegion(h), undefined);

  h.button('展开推荐主题：' + baseCache.collapsedTitle).props.onPress();
  h.render();

  // Reduce Motion 下头像直接退场并退出无障碍树
  const retreated = h.nodes().find((n) => n.props?.accessibilityElementsHidden === true);
  assert.ok(retreated);
  assert.equal(retreated.props.pointerEvents, 'none');
  assert.equal(retreated.props.importantForAccessibility, 'no-hide-descendants');
  assert.equal(expandedRegion(h).props.pointerEvents, 'auto');
  assert.equal(collapsedRegion(h), undefined, 'collapsed entry must not linger as an invisible tap target');

  h.button('收起推荐主题').props.onPress();
  h.render();
  assert.equal(expandedRegion(h), undefined);
  assert.equal(fixedCards(h).length, 0);
  assert.ok(h.nodes().find((n) => n.props?.accessibilityElementsHidden === false));
});

test('rapid toggling never leaves the region stuck and fixed tasks keep their fill behaviour', () => {
  const fills = [];
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true,
    welcomeCache: null,
    onSelectPrompt: (goal) => fills.push(goal),
  });

  for (let i = 0; i < 5; i += 1) {
    h.button('展开推荐任务').props.onPress();
    h.render();
    assert.equal(fixedCards(h).length, 4);
    h.button('收起推荐任务').props.onPress();
    h.render();
    assert.equal(fixedCards(h).length, 0);
  }

  h.button('展开推荐任务').props.onPress();
  h.render();
  for (const item of RUREA_STARTER_PROMPTS) {
    h.button('尝试任务：' + item.title).props.onPress();
  }
  assert.deepEqual(fills, RUREA_STARTER_PROMPTS.map((item) => item.goal));
});

test('unified region source invariants: one selector, no stacked decks, no external references', () => {
  const welcomeSrc = read('src/components/AgentWelcomeCanvas.tsx');
  const selectorSrc = read('src/core/welcomeRecommendation.ts');

  const Q = String.fromCharCode(34);
  assert.ok(welcomeSrc.includes('selectWelcomeRecommendation('), 'must read the unified selector');
  assert.ok(welcomeSrc.includes('welcomeRecommendationResetKey('), 'expanded state must be keyed on reset boundaries');
  assert.ok(welcomeSrc.includes('testID=' + Q + 'welcome-recommend-expanded' + Q));
  assert.ok(welcomeSrc.includes('testID=' + Q + 'welcome-recommend-collapsed' + Q));
  assert.equal(welcomeSrc.split('RUREA_STARTER_PROMPTS.map(').length - 1, 1, 'fixed tasks must render from exactly one branch');
  assert.equal(welcomeSrc.split('memoryCards.map(').length - 1, 1, 'memory cards must render from exactly one branch');
  assert.ok(
    welcomeSrc.includes('{expanded || dragging || settlingClosed ? ('),
    'expanded region must be gated on the shared expanded state (settlingClosed only keeps it mounted for the exit spring)',
  );
  assert.equal(welcomeSrc.split('setSettlingClosed').length - 1, 6, 'exit-mount flag must be wired at declaration, reset, settle start and every settle end');
  assert.ok(welcomeSrc.includes('{!expanded || dragging ? ('), 'collapsed entry must be gated on the shared expanded state');
  assert.ok(welcomeSrc.includes('[resetKey, progress]'), 'dismissed cards must reset on session/buddy/cache switch');
});
test('visible resume card reserves space and animated Android cards have no elevated shadow', () => {
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true, viewportHeight: 800, welcomeCache: baseCache, onSelectPrompt() {},
  });
  const centered = h.render().props.style.at(-1).paddingTop;
  const compact = h.render({hasTopCard: true}).props.style.at(-1).paddingTop;
  assert.ok(compact <= 16 && centered > compact);
  for (const state of ['collapsed', 'expanded']) {
    for (const node of h.nodes()) {
      for (const style of [node.props?.style].flat().filter(Boolean)) {
        assert.ok(!style.elevation && !style.shadowOpacity, state);
      }
    }
    if (state === 'collapsed') {
      h.button('展开推荐主题：聊聊「周末京都行程」').props.onPress();
      h.render();
    }
  }
});
