/**
 * Rurea R27.8.2 回归与契约测试 · 空会话欢迎页四刀极简瘦身精修：
 * 1. 第一刀：彻底移除问候语下方模型名 / 无障碍状态 / 悬浮控制胶囊整排；
 * 2. 第二刀：展开态去外层大圆角白底套娃框、去顶部拖手条与「此刻可以聊聊 / 下滑折回 / 换一批 / 收起」工具条；
 * 3. 第三刀：去卡片右上角「手头进展 / 习惯偏好」分类标签，仅留左标题+右轻图标、1–2 行正文、
 *    底部柔和浅雾底 OpticalCapsule（≥44dp 热区、双品牌浅暗色板高对比），0 记忆机制黑话；
 * 4. 第四刀：1:1 上滑展开时大头像柔和淡出并平滑收拢高度退让，下滑复位，严格遵循 Reduce Motion。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  computeWelcomeHeroAvatarState,
  WELCOME_AVATAR_SLOT_HEIGHT_PX,
  WELCOME_BUDDY_AVATAR_SLOT_HEIGHT_PX,
  WELCOME_HERO_COLLAPSE_OPACITY_END,
} from '../src/core/welcomeCardGesture.ts';
import {
  warmPalette,
  darkPalette,
  hotaruLightPalette,
  hotaruDarkPalette,
} from '../src/design/tokens.ts';
import { containsExternalReference } from './support/reference-check.mjs';
import { componentHarness } from './support/component-harness.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

const SAMPLE_WELCOME_CACHE = {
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
  collapsedPreview: '围绕「清水寺和岚山两日慢游路线」，接着往下聊还是理成清晰要点？',
  rotation: 0,
  generatedAt: 1733500000000,
  cards: [
    {
      id: 'c1',
      icon: '❖',
      badge: '手头进展',
      title: '聊聊「周末京都行程」',
      reason: '围绕「清水寺和岚山两日慢游路线」，接着往下聊、补点资料，还是理成清晰要点？',
      ctaLabel: '立刻开聊',
      prompt: '聊聊「周末京都行程」：围绕清水寺和岚山两日慢游路线整理要点。',
      sourceTopic: '手头进展',
    },
    {
      id: 'c2',
      icon: '✦',
      badge: '习惯偏好',
      title: '顺手安排「手冲咖啡偏好」',
      reason: '按平时的习惯「浅烘耶加雪菲」，直接挑出顺手合拍的方案，省去反复琢磨。',
      ctaLabel: '按习惯安排',
      prompt: '按浅烘耶加雪菲的偏好，帮我安排一份今天顺手实用的建议。',
      sourceTopic: '习惯偏好',
    },
  ],
};

function flattenStyle(style) {
  if (!style) return {};
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.map(flattenStyle));
  }
  return typeof style === 'object' ? style : {};
}

test('computeWelcomeHeroAvatarState smoothly fades, scales, and collapses hero avatar on expand and snaps cleanly under Reduce Motion', () => {
  const collapsed = computeWelcomeHeroAvatarState(0, false);
  assert.deepEqual(collapsed, { opacity: 1, scale: 1, heightRatio: 1, translateY: 0 });

  const quarter = computeWelcomeHeroAvatarState(0.275, false);
  assert.ok(Math.abs(quarter.opacity - 0.5) < 0.01);
  assert.ok(quarter.scale < 1 && quarter.scale > 0.84);
  assert.ok(quarter.heightRatio < 1 && quarter.heightRatio > 0);
  assert.ok(quarter.translateY < 0);

  const pastFade = computeWelcomeHeroAvatarState(WELCOME_HERO_COLLAPSE_OPACITY_END, false);
  assert.equal(pastFade.opacity, 0);
  assert.ok(pastFade.heightRatio > 0);

  const expanded = computeWelcomeHeroAvatarState(1, false);
  assert.equal(expanded.opacity, 0);
  assert.equal(expanded.heightRatio, 0);
  assert.ok(Math.abs(expanded.scale - 0.84) < 0.001);
  assert.equal(expanded.translateY, -12);

  // Reduce Motion: crisp binary switch with zero scale/translate displacement
  assert.deepEqual(computeWelcomeHeroAvatarState(0.2, true), {
    opacity: 1,
    scale: 1,
    heightRatio: 1,
    translateY: 0,
  });
  assert.deepEqual(computeWelcomeHeroAvatarState(0.8, true), {
    opacity: 0,
    scale: 1,
    heightRatio: 0,
    translateY: 0,
  });

  assert.ok(WELCOME_AVATAR_SLOT_HEIGHT_PX >= 100);
  assert.ok(WELCOME_BUDDY_AVATAR_SLOT_HEIGHT_PX >= 90);
});

test('R27.8.2 four-cut visual contracts hold in collapsed, expanded, and reset states across all brand palettes', () => {
  const sent = [];
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true,
    welcomeCache: SAMPLE_WELCOME_CACHE,
    onSelectPrompt: () => {},
    onSendSuggestion: (prompt) => sent.push(prompt),
  });

  // 1. Default collapsed state: zero status pills, 1 collapsed card, avatar visible
  const collapsedText = h.text();
  assert.match(collapsedText, /我是 Rurea/);
  assert.match(collapsedText, /聊聊「周末京都行程」/);
  assert.doesNotMatch(collapsedText, /无障碍未开启|无障碍已连接|悬浮控制已就绪|deepseek-chat|gpt-5/);
  assert.doesNotMatch(collapsedText, /此刻可以聊聊|下滑折回|换一批|手头进展|习惯偏好/);

  const avatarSlotCollapsed = h.nodes().find((n) => n.props?.accessibilityElementsHidden === false);
  assert.ok(avatarSlotCollapsed, 'collapsed state must keep hero avatar accessible');
  assert.equal(flattenStyle(avatarSlotCollapsed.props.style).height, WELCOME_AVATAR_SLOT_HEIGHT_PX);
  assert.equal(flattenStyle(avatarSlotCollapsed.props.style).opacity, 1);

  // 2. Tap collapsed card to expand (works in Reduce Motion & accessibility)
  h.button('展开推荐主题：聊聊「周末京都行程」').props.onPress();
  h.render();

  const expandedText = h.text();
  // Cut 1: zero status pills
  assert.doesNotMatch(expandedText, /无障碍未开启|无障碍已连接|悬浮控制已就绪/);
  // Cut 2: zero header toolbar & zero tutorial text
  assert.doesNotMatch(expandedText, /此刻可以聊聊|下滑折回|点按钮立刻开聊|换一批/);
  assert.ok(!expandedText.includes('收起'), 'expanded state must not render visible 收起 button text');
  // Cut 3: zero category badges (手头进展 / 习惯偏好), both cards present, zero memory jargon
  assert.doesNotMatch(expandedText, /手头进展|习惯偏好|基于记忆|基于我之前记下|记忆建议/);
  assert.ok(expandedText.includes('聊聊「周末京都行程」'));
  assert.ok(expandedText.includes('顺手安排「手冲咖啡偏好」'));
  assert.ok(expandedText.includes('立刻开聊'));
  assert.ok(expandedText.includes('按习惯安排'));

  // Cut 4: avatar smoothly retreated & hidden from pointer/a11y tree while greeting stays
  const avatarSlotExpanded = h.nodes().find((n) => n.props?.accessibilityElementsHidden === true);
  assert.ok(avatarSlotExpanded, 'expanded state must hide retreated avatar from accessibility tree');
  assert.equal(avatarSlotExpanded.props.pointerEvents, 'none');
  assert.equal(flattenStyle(avatarSlotExpanded.props.style).height, 0);
  assert.equal(flattenStyle(avatarSlotExpanded.props.style).opacity, 0);
  assert.match(expandedText, /我是 Rurea/);

  // Cut 3: soft mist optical capsule CTA across all 4 brand x light/dark palettes
  const palettes = [
    { name: 'rurea-warm', colors: warmPalette, isDark: false, expectedBg: warmPalette.bubbleUser },
    { name: 'rurea-dark', colors: darkPalette, isDark: true, expectedBg: darkPalette.brandWash },
    { name: 'hotaru-light', colors: hotaruLightPalette, isDark: false, expectedBg: hotaruLightPalette.bubbleUser },
    { name: 'hotaru-dark', colors: hotaruDarkPalette, isDark: true, expectedBg: hotaruDarkPalette.brandWash },
  ];
  for (const p of palettes) {
    h.theme.colors = p.colors;
    h.theme.isDark = p.isDark;
    h.render();
    const cta = h.button('立刻开聊：聊聊「周末京都行程」');
    assert.ok(cta, `${p.name}: CTA optical capsule must exist`);
    const ctaStyle = flattenStyle(cta.props.style);
    assert.equal(ctaStyle.minHeight, 44, `${p.name}: CTA hit target must be >=44dp`);
    assert.equal(ctaStyle.backgroundColor, p.expectedBg, `${p.name}: CTA must use soft mist tint instead of heavy solid brand bar`);
    assert.notEqual(ctaStyle.backgroundColor, p.colors.brand, `${p.name}: CTA must not use solid brand background`);
    assert.equal(ctaStyle.alignSelf, 'flex-start', `${p.name}: CTA must be a refined optical capsule, not a heavy full-width slab`);
  }

  // Clicking CTA sends suggestion prompt directly
  h.button('立刻开聊：聊聊「周末京都行程」').props.onPress();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /周末京都行程/);

  // 3. Tap greeting in Reduce Motion / a11y mode to fold back and restore avatar
  h.button('收起推荐主题').props.onPress();
  h.render();
  const avatarSlotRestored = h.nodes().find((n) => n.props?.accessibilityElementsHidden === false);
  assert.ok(avatarSlotRestored, 'collapsing must restore hero avatar');
  assert.equal(flattenStyle(avatarSlotRestored.props.style).height, WELCOME_AVATAR_SLOT_HEIGHT_PX);
  assert.equal(flattenStyle(avatarSlotRestored.props.style).opacity, 1);
});

test('R27.8.2 source invariants: zero outer nested box chrome, zero statusStrip/header/badge remnants, zero Alert/external refs', () => {
  const welcomeSrc = read('src/components/AgentWelcomeCanvas.tsx');
  const gestureSrc = read('src/core/welcomeCardGesture.ts');

  assert.doesNotMatch(welcomeSrc, /statusStrip|statusPill|expandedHandle|expandedHeader|memorySourceTag|换一批|此刻可以聊聊|下滑折回/);
  assert.ok(welcomeSrc.includes("backgroundColor: 'transparent'"), 'expandedWrap must float cards directly on page background');
  assert.ok(welcomeSrc.includes('OpticalCapsule'), 'expanded card CTA must reuse R27.8.1 OpticalCapsule');
  assert.ok(welcomeSrc.includes('numberOfLines={2}'), 'card body copy must stay crisp at 1-2 lines');
  assert.doesNotMatch(welcomeSrc, /Alert\.alert/);
  assert.ok(!containsExternalReference(welcomeSrc + '\n' + gestureSrc), 'zero external reference names allowed');
});
