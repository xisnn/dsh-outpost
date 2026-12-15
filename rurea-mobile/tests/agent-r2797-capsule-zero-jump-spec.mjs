import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { componentHarness } from './support/component-harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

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

  // 4.3 AgentButlerFeed wires activeBuddySession avatar & title into AgentStreamingReply
  const butlerSrc = read('src/screens/AgentButlerFeed.tsx');
  assert.match(
    butlerSrc,
    /<AgentStreamingReply[\s\S]*?avatarValue=\{\s*activeSession\?\.buddyId \? activeBuddySession\?\.avatar : undefined\s*\}[\s\S]*?settledLabel=\{\s*activeSession\?\.buddyId \? activeBuddySession\?\.title \?\? displayName : displayName\s*\}/,
  );
});
