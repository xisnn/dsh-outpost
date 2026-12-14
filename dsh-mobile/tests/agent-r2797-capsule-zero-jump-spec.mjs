import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { componentHarness } from './support/component-harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function extractBlock(source, marker, nextMarker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `expected to find ${marker}`);
  const end = nextMarker ? source.indexOf(nextMarker, start) : source.length;
  assert.ok(end > start, `expected to find end marker ${nextMarker}`);
  return source.slice(start, end);
}

test('1. FloatingCapsuleController decouples pillWindow and panelWindow with zero shared-window resize or topMargin', () => {
  const controller = read('android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt');

  // Must maintain two completely independent WindowManager windows and LayoutParams
  assert.match(controller, /private var pillWindow: FrameLayout\? = null/);
  assert.match(controller, /private var pillLayout: WindowManager\.LayoutParams\? = null/);
  assert.match(controller, /private var panelWindow: FrameLayout\? = null/);
  assert.match(controller, /private var panelLayout: WindowManager\.LayoutParams\? = null/);

  // Must never regress to shifting pill topMargin inside a shared resizing window
  assert.doesNotMatch(controller, /topMargin\s*=\s*pillTop\s*-\s*top/);
  assert.doesNotMatch(controller, /val width = if \(hasPanel\)[\s\S]*else size/);

  // Pill window must stay locked to fixed size x size and never call removeAllViews()
  const syncPill = extractBlock(controller, 'private fun syncPillWindow(', 'private fun syncPillTouchability(');
  assert.match(syncPill, /ui\.params\(size,\s*Gravity\.TOP or side\)/);
  assert.match(syncPill, /height = size/);
  assert.match(syncPill, /y = pillTop/);
  assert.match(syncPill, /FLAG_NOT_TOUCHABLE/);
  assert.match(syncPill, /updatePillAppearance\(signal\)/);
  assert.doesNotMatch(syncPill, /removeAllViews\(/);
  assert.doesNotMatch(syncPill, /topMargin/);
  assert.doesNotMatch(syncPill, /ui\.dp\(244\)/);
});

test('2. Panel window mounts independently with outside-touch collapse, anchored pivot, and quiet teardown on collapse', () => {
  const controller = read('android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt');

  const syncPanel = extractBlock(controller, 'private fun syncPanelWindow(', 'private fun applyPanelFrame(');
  assert.match(syncPanel, /MotionEvent\.ACTION_OUTSIDE && expanded/);
  assert.match(syncPanel, /FLAG_WATCH_OUTSIDE_TOUCH/);
  assert.match(syncPanel, /CapsuleTransition\.pivotX\(width, dock\)/);
  assert.match(syncPanel, /CapsuleTransition\.pivotY\(pillTop, top, size\)/);
  assert.match(syncPanel, /val width = ui\.dp\(244\)\.coerceAtMost\(screenWidth\)/);
  assert.match(syncPanel, /ui\.windows\.addView\(host, params\)/);

  const updateFn = extractBlock(controller, 'private fun update()', 'private fun syncPillWindow(');
  assert.match(updateFn, /if \(!syncPillWindow\(side, pillTop, signal\)\) return/);
  assert.match(updateFn, /if \(!hasPanel\) \{[\s\S]*?if \(panelWindow != null\) removePanelWindow\(\)/);

  // Reduce Motion instant settlement (0ms) and smooth animator both settle cleanly
  const setExpandedFn = extractBlock(controller, 'private fun setExpanded(', 'private fun dismissArc(');
  assert.match(setExpandedFn, /if \(durationMs == 0L\) \{[\s\S]*?progress = target[\s\S]*?update\(\)/);
  assert.match(setExpandedFn, /override fun onAnimationEnd\(animation: Animator\) \{ animator = null; update\(\) \}/);
});

test('3. Dragging operates only on pillWindow and teardown cleans up both windows without leaks', () => {
  const controller = read('android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt');

  // Dragging moves pillLayout/pillWindow and snaps on release
  assert.match(controller, /val lp = this@FloatingCapsuleController\.pillLayout \?: return false/);
  assert.match(controller, /pillWindow\?\.let \{ host -> runCatching \{ ui\.windows\.updateViewLayout\(host, lp\) \} \}/);
  assert.match(controller, /dock = FloatingCapsulePolicy\.dock\(lp\.x \+ size \/ 2f, screenWidth\)[\s\S]*?offsetY = lp\.y[\s\S]*?pillPositionSignature = emptyList\(\)/);

  // Floating reply overlay & hide/close must tear down both windows
  assert.match(controller, /private fun openFloatingReply\(\)[\s\S]*?expanded = false[\s\S]*?removeWindows\(\)/);
  const teardown = extractBlock(controller, 'private fun hide(', null);
  assert.match(teardown, /removeWindows\(\)/);
  assert.match(teardown, /private fun removePanelWindow\(\)[\s\S]*?panelWindow\?\.let \{ runCatching \{ ui\.windows\.removeViewImmediate\(it\) \} \}/);
  assert.match(teardown, /private fun removeWindows\(\)[\s\S]*?removePanelWindow\(\)[\s\S]*?pillWindow\?\.let \{ runCatching \{ ui\.windows\.removeViewImmediate\(it\) \} \}/);

  // AccessibilityOverlayUi keeps RureaOverlayNoAnimation so window add/remove never plays system fade/slide jump
  const overlayUi = read('android/app/src/main/java/com/dshpocket/agent/AccessibilityOverlayUi.kt');
  assert.match(overlayUi, /windowAnimations = com\.dshpocket\.R\.style\.RureaOverlayNoAnimation/);

  // Zero external reference identifiers
  const forbidden = new RegExp(['open' + 'claw', 'claw' + 'dbot', 'auto' + 'glm'].join('|'), 'i');
  assert.doesNotMatch(controller, forbidden);
});

test('4. Buddy streaming and settling bubbles forward buddy avatarValue and settledLabel consistently with AgentThreadMessageRow', () => {
  // 4.1 AgentStreamingBubble forwards buddy avatarValue in both streaming and settling states
  const bubbleHarness = componentHarness(
    'components/AgentStreamingBubble.tsx',
    'AgentStreamingBubble',
    {
      mode: 'streaming',
      statusLabel: '正在生成 · 第 1 步',
      text: '伙伴正在输出…',
      showCursor: true,
      canStop: true,
      reduceMotion: true,
      avatarValue: 'buddy-portrait-luna',
    },
    {
      './RureaLiveAvatar': { RureaLiveAvatar: 'RureaLiveAvatar' },
    },
  );
  const streamingAvatar = bubbleHarness.nodes().find((n) => n.type === 'RureaLiveAvatar');
  assert.ok(streamingAvatar, 'streaming bubble must render RureaLiveAvatar');
  assert.equal(streamingAvatar.props.variant, 'compact');
  assert.equal(streamingAvatar.props.size, 18);
  assert.equal(streamingAvatar.props.active, true);
  assert.equal(streamingAvatar.props.avatarValue, 'buddy-portrait-luna');

  bubbleHarness.render({
    mode: 'settling',
    statusLabel: '露娜',
    text: '伙伴回复完成',
    showCursor: false,
    canStop: false,
    reduceMotion: true,
    avatarValue: 'buddy-portrait-luna',
  });
  const settlingAvatar = bubbleHarness.nodes().find((n) => n.type === 'RureaLiveAvatar');
  assert.ok(settlingAvatar, 'settling bubble must render RureaLiveAvatar');
  assert.equal(settlingAvatar.props.variant, 'compact');
  assert.equal(settlingAvatar.props.size, 18);
  assert.equal(settlingAvatar.props.avatarValue, 'buddy-portrait-luna');
  assert.match(bubbleHarness.text(), /露娜/);

  // Ordinary chat (no buddy) keeps avatarValue undefined to fall back to brand avatar
  bubbleHarness.render({
    mode: 'streaming',
    statusLabel: '正在生成',
    text: '普通对话输出',
    showCursor: true,
    canStop: true,
    reduceMotion: true,
    avatarValue: undefined,
  });
  const defaultAvatar = bubbleHarness.nodes().find((n) => n.type === 'RureaLiveAvatar');
  assert.ok(defaultAvatar);
  assert.equal(defaultAvatar.props.avatarValue, undefined);

  // 4.2 AgentStreamingReply forwards avatarValue and applies settledLabel in settling mode
  const replyHarness = componentHarness(
    'components/AgentStreamingReply.tsx',
    'AgentStreamingReply',
    {
      bubble: {
        visible: true,
        mode: 'streaming',
        statusLabel: '正在生成 · 第 2 步',
        targetText: '流式正文',
        showCursor: true,
        canStop: true,
      },
      latestEventSummary: null,
      active: true,
      stopDisabled: false,
      reduceMotion: true,
      avatarValue: 'file:///storage/buddy-custom.jpg',
      settledLabel: '露娜',
      onStop: () => {},
      onAdvance: () => {},
    },
    {
      './AgentStreamingBubble': { AgentStreamingBubble: 'AgentStreamingBubble' },
    },
  );
  const streamingNode = replyHarness.nodes().find((n) => n.type === 'AgentStreamingBubble');
  assert.ok(streamingNode);
  assert.equal(streamingNode.props.mode, 'streaming');
  assert.equal(streamingNode.props.statusLabel, '正在生成 · 第 2 步');
  assert.equal(streamingNode.props.avatarValue, 'file:///storage/buddy-custom.jpg');

  replyHarness.render({
    bubble: {
      visible: true,
      mode: 'settling',
      statusLabel: 'Rurea',
      targetText: '最终正文',
      showCursor: false,
      canStop: false,
    },
    latestEventSummary: null,
    active: true,
    stopDisabled: false,
    reduceMotion: true,
    avatarValue: 'file:///storage/buddy-custom.jpg',
    settledLabel: '露娜',
    onStop: () => {},
    onAdvance: () => {},
  });
  const settlingNode = replyHarness.nodes().find((n) => n.type === 'AgentStreamingBubble');
  assert.ok(settlingNode);
  assert.equal(settlingNode.props.mode, 'settling');
  assert.equal(settlingNode.props.statusLabel, '露娜');
  assert.equal(settlingNode.props.avatarValue, 'file:///storage/buddy-custom.jpg');

  // 4.3 AgentButlerScreen wires activeBuddySession avatar & title into AgentStreamingReply
  const butlerSrc = read('src/screens/AgentButlerScreen.tsx');
  assert.match(
    butlerSrc,
    /<AgentStreamingReply[\s\S]*?avatarValue=\{activeSession\?\.buddyId \? activeBuddySession\?\.avatar : undefined\}[\s\S]*?settledLabel=\{activeSession\?\.buddyId \? activeBuddySession\?\.title \?\? displayName : displayName\}/,
  );
});
