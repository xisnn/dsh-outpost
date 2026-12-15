import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

import {
  getModelThinkingSpec,
  normalizeEffortForModel,
  compactModelLabel,
} from '../src/core/modelThinking.ts';
import {
  computeViewportShrinkScrollAction,
  resolveNextNearBottom,
  computeComposerBottomPadding,
} from '../src/core/chatKeyboardLift.ts';
import {
  welcomeSwipeProgress,
  shouldSettleWelcomeExpanded,
  isWelcomeSwipeGesture,
  timeSlotForHour,
} from '../src/core/welcomeCardGesture.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('modelThinking accurately classifies reasoning vs non-reasoning models across providers', () => {
  for (const [protocol, model] of [
    ['OPENAI_RESPONSES', 'gpt-4o'],
    ['OPENAI_COMPAT', 'gpt-4o-mini'],
    ['OPENAI_COMPAT', 'deepseek-chat'],
    ['ANTHROPIC', 'claude-3-5-haiku-latest'],
    ['GEMINI', 'gemini-2.0-flash'],
    ['OPENAI_COMPAT', 'qwen-plus'],
  ]) {
    const spec = getModelThinkingSpec(protocol, model);
    assert.equal(spec.mode, 'none', `expected none for ${model}`);
    assert.deepEqual(spec.tiers, []);
    assert.equal(normalizeEffortForModel(protocol, model, 'high'), null);
  }

  const dsReasoner = getModelThinkingSpec('OPENAI_COMPAT', 'deepseek-reasoner');
  assert.equal(dsReasoner.mode, 'fixed_on');
  assert.deepEqual(dsReasoner.tiers, []);

  const o4 = getModelThinkingSpec('OPENAI_RESPONSES', 'o4-mini');
  assert.deepEqual(o4.tiers, ['auto', 'low', 'medium', 'high']);
  assert.equal(normalizeEffortForModel('OPENAI_RESPONSES', 'o4-mini', 'off'), 'auto');

  const gpt5 = getModelThinkingSpec('OPENAI_RESPONSES', 'gpt-5');
  assert.deepEqual(gpt5.tiers, ['auto', 'off', 'low', 'medium', 'high']);

  const claude4 = getModelThinkingSpec('ANTHROPIC', 'claude-sonnet-4-20250514');
  assert.deepEqual(claude4.tiers, ['auto', 'off', 'low', 'medium', 'high']);

  const gemPro = getModelThinkingSpec('GEMINI', 'gemini-2.5-pro');
  assert.deepEqual(gemPro.tiers, ['auto', 'low', 'medium', 'high']);

  const gemFlash = getModelThinkingSpec('GEMINI', 'gemini-2.5-flash');
  assert.deepEqual(gemFlash.tiers, ['auto', 'off', 'low', 'medium', 'high']);

  assert.equal(compactModelLabel('anthropic/claude-sonnet-4', 16), 'claude-sonnet-4');
});

test('chatKeyboardLift compensates viewport shrink for bottom-locked and history-reading users', () => {
  // User near bottom when keyboard opens (viewport 640 -> 360): must scroll to end
  const atBottom = computeViewportShrinkScrollAction({
    prevViewportHeight: 640,
    nextViewportHeight: 360,
    contentHeight: 1200,
    offsetY: 560,
    nearBottom: true,
    userDragging: false,
  });
  assert.equal(atBottom.kind, 'scrollToEnd');
  assert.equal(atBottom.targetY, 840);

  // User scrolled up reading history (offsetY=200) when keyboard opens (delta=280): compensate by +280
  const readingHistory = computeViewportShrinkScrollAction({
    prevViewportHeight: 640,
    nextViewportHeight: 360,
    contentHeight: 1200,
    offsetY: 200,
    nearBottom: false,
    userDragging: false,
  });
  assert.equal(readingHistory.kind, 'compensate');
  assert.equal(readingHistory.targetY, 480);

  // Non-user layout shrink must not break nearBottom lock
  assert.equal(
    resolveNextNearBottom({
      distance: 280,
      nearBottomThreshold: 80,
      prevNearBottom: true,
      userInteracting: false,
    }),
    true,
  );
  assert.equal(
    resolveNextNearBottom({
      distance: 280,
      nearBottomThreshold: 80,
      prevNearBottom: true,
      userInteracting: true,
    }),
    false,
  );

  // Edge-to-Edge IME padding: compact when keyboard open, snug safe-bottom on dismiss (0 residual gap)
  assert.equal(computeComposerBottomPadding({ keyboardHeight: 320, safeBottom: 24 }), 4);
  assert.equal(computeComposerBottomPadding({ keyboardHeight: 0, safeBottom: 24 }), 24);
  assert.equal(computeComposerBottomPadding({ keyboardHeight: 0, safeBottom: 0 }), 4);
});

test('welcomeCardGesture implements 1:1 swipe-up expand and swipe-down collapse without scroll conflict', () => {
  // Swiping up from collapsed (negative dy) advances progress 0 -> 1
  assert.equal(welcomeSwipeProgress(false, 0, 136), 0);
  assert.ok(Math.abs(welcomeSwipeProgress(false, -68, 136) - 0.5) < 0.001);
  assert.equal(welcomeSwipeProgress(false, -200, 136), 1);

  // Swiping down from expanded (positive dy) moves progress 1 -> 0
  assert.equal(welcomeSwipeProgress(true, 0, 136), 1);
  assert.ok(Math.abs(welcomeSwipeProgress(true, 68, 136) - 0.5) < 0.001);
  assert.equal(welcomeSwipeProgress(true, 200, 136), 0);

  // Threshold & flick settlement
  assert.equal(shouldSettleWelcomeExpanded(0.4, 0, false), true);
  assert.equal(shouldSettleWelcomeExpanded(0.2, -0.6, false), true);
  assert.equal(shouldSettleWelcomeExpanded(0.5, 0, true), false);
  assert.equal(shouldSettleWelcomeExpanded(0.8, 0.5, true), false);

  // Gesture claim guards: does not steal horizontal sidebar swipe or inner scroll when scrolled down
  assert.equal(isWelcomeSwipeGesture({ dx: 2, dy: -20, expanded: false, innerScrollY: 0 }), true);
  assert.equal(isWelcomeSwipeGesture({ dx: 2, dy: 20, expanded: false, innerScrollY: 0 }), false);
  assert.equal(isWelcomeSwipeGesture({ dx: 24, dy: -12, expanded: false, innerScrollY: 0 }), false);
  assert.equal(isWelcomeSwipeGesture({ dx: 2, dy: 24, expanded: true, innerScrollY: 0 }), true);
  assert.equal(isWelcomeSwipeGesture({ dx: 2, dy: 24, expanded: true, innerScrollY: 40 }), false);
  // 8–11dp 的点按抖动不得被认领成展开/收起，否则轻点和滚动都会被吞掉
  assert.equal(isWelcomeSwipeGesture({ dx: 1, dy: -9, expanded: false, innerScrollY: 0 }), false);
  assert.equal(isWelcomeSwipeGesture({ dx: 1, dy: 9, expanded: true, innerScrollY: 0 }), false);
  assert.equal(isWelcomeSwipeGesture({ dx: 1, dy: -12, expanded: false, innerScrollY: 0 }), true);

  assert.equal(timeSlotForHour(9), 'morning');
  assert.equal(timeSlotForHour(15), 'afternoon');
  assert.equal(timeSlotForHour(20), 'evening');
  assert.equal(timeSlotForHour(2), 'night');
});

test('R27.8 UI contracts: 3-card zero-jargon speech, direct title rename, keyboard lift, and zero Alert/external names', () => {
  const speech = read('src/rurea/SpeechSettingsScreen.tsx');
  assert.ok(speech.includes('免费随开随打'));
  assert.ok(speech.includes('拟人好听音色'));
  assert.ok(speech.includes('低延迟实时通话'));
  assert.ok(speech.includes('下载离线中文语音包'));
  assert.ok(speech.includes('一键复用已配置的大模型密钥'));
  assert.ok(speech.includes('清澈女声'));
  assert.doesNotMatch(speech, /Alert\.alert|AsyncStorage|console\./);

  const butler = [
    'src/screens/AgentButlerScreen.tsx',
    'src/screens/AgentButlerTopBar.tsx',
    'src/screens/useAgentButlerScroll.ts',
    'src/screens/useAgentButlerActions.ts',
    'src/core/agentStore.ts',
  ].map(read).join('\n');
  assert.ok(butler.includes('beginTopBarRename'));
  assert.ok(butler.includes('commitTopBarRename'));
  assert.ok(butler.includes('keyboardDidShow'));
  assert.ok(butler.includes('computeViewportShrinkScrollAction'));
  assert.ok(butler.includes('behavior="padding"'));
  assert.ok(butler.includes('selectProfileModel'));

  const settings = `${read('src/screens/AgentSettingsScreen.tsx')}\n${read('src/screens/AgentSettingsModelPage.tsx')}`;
  assert.ok(settings.includes('connectAndFetchModels'));
  assert.ok(settings.includes('一键连接并拉取模型'));
  assert.equal(settings.split('<CollapsibleDrawer title="高级"').length - 1, 2);
  assert.doesNotMatch(settings, /高级 [▸▾▴]/);
  assert.ok(settings.includes('全选'));
  assert.ok(settings.includes('反选'));

  const welcome = read('src/components/AgentWelcomeCanvas.tsx');
  assert.ok(welcome.includes('welcomeSwipeProgress'));
  assert.ok(welcome.includes('展开推荐主题'));
  assert.ok(welcome.includes('收起推荐主题'));
});

test('welcome deck claims gestures only on the recommendation stage and always yields to the outer scroll', () => {
  const src = read('src/components/AgentWelcomeCanvas.tsx');
  assert.equal((src.match(/deckPan\.panHandlers/g) || []).length, 1, 'deck pan must have exactly one mount point');
  assert.ok(src.includes('styles.deckStage} {...deckPan.panHandlers}'), 'deck pan must live on the recommendation stage, not the whole welcome canvas');
  assert.equal((src.match(/onPanResponderTerminationRequest: \(\) => true/g) || []).length, 2, 'deck and card pans must both allow termination');
  assert.ok(!src.includes('onPanResponderTerminationRequest: () => false'), 'a stuck non-terminating responder freezes the whole page');
  assert.ok(src.includes('setSettlingClosed(!targetExpanded)'), 'collapse must keep the expanded region mounted until the spring finishes');
});

test('layout clamps never opt readers back into following or move the first paragraph', () => {
  const reader = {nearBottomThreshold: 80, prevNearBottom: false, userInteracting: false};
  for (const distance of [Infinity, NaN, 0, 10, 120]) {
    assert.equal(resolveNextNearBottom({...reader, distance}), false);
  }
  assert.equal(resolveNextNearBottom({...reader, distance: 2, userInteracting: true}), true);
  for (const [prevViewportHeight, nextViewportHeight] of [[640, 360], [360, 330], [330, 640]]) {
    const action = computeViewportShrinkScrollAction({prevViewportHeight, nextViewportHeight,
      contentHeight: 24000, offsetY: 500, nearBottom: false, userDragging: false, preserveFirstVisible: true});
    assert.deepEqual(action, {kind: 'none', targetY: 500});
  }
});
