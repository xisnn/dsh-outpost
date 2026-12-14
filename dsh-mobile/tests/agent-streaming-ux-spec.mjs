/**
 * Rurea C1 流式 UX 回归测试（归入 test:agentChain）：
 *
 * 覆盖：
 *   1. 纯逻辑（src/core/agentStream.ts）：自适应轮询节拍、平滑打字机推进（含 emoji 代理对安全与
 *      reduceMotion 零动效直出）、native agentStream 事件合并防回退/防串 run、零闪烁收尾视图模型；
 *   2. UI 组件（src/components/AgentStreamingBubble.tsx）：增量文本 + 光标渲染、可中断「停止」按钮、
 *      stopping / settling 状态边界；
 *   3. 跨层接线校验：CloudModel 4/4 协议全走 transport.stream、AgentRuntime 按步重置 liveText 与
 *      在途中断归因、AgentModule 节流推送与 invalidate 清理、AgentButlerScreen 完整接入流式 UX。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const agentStream = loadSource('core/agentStream.ts');
const {
  STREAM_POLL_ACTIVE_MS,
  STREAM_POLL_IDLE_MS,
  advanceRevealedLength,
  applyStreamEvent,
  resolveStreamingBubble,
  safeSlice,
  snapshotPollIntervalMs,
} = agentStream;

function makeSnapshot(overrides = {}) {
  return {
    supported: true,
    ok: true,
    runId: 'run-1',
    phase: 'running',
    step: 1,
    paused: false,
    backgroundLost: false,
    streamText: null,
    backgroundDisplayId: null,
    events: [],
    text: null,
    error: null,
    output: null,
    pendingApproval: null,
    pendingHandoff: null,
    queue: [],
    recovery: null,
    ...overrides,
  };
}

const {
  agentScreenPollIntervals,
  nextReminderTickMs,
  reconcileAgentThread,
  sameBackgroundStatus,
  startAgentScreenPoll,
} = loadSource('core/agentScreenRefresh.ts');

test('foreground polling chooses slower idle cadences and never overlaps its reads', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const idle = agentScreenPollIntervals('idle', false, null, false);
  const active = agentScreenPollIntervals('running', false, null, false);
  assert.ok(idle.snapshotMs >= 5 * active.snapshotMs);
  assert.ok(idle.backgroundMs >= 5 * active.backgroundMs);
  assert.equal(agentScreenPollIntervals('completed', true, null, false).backgroundMs, active.backgroundMs);
  for (const state of ['binding', 'retrying']) {
    assert.equal(agentScreenPollIntervals('idle', false, { state }, false).backgroundMs, active.backgroundMs);
  }
  assert.equal(agentScreenPollIntervals('idle', false, null, true).backgroundMs, active.backgroundMs);

  let foreground = true;
  let reads = 0;
  let finishRead;
  const stop = startAgentScreenPoll(() => new Promise((resolve) => {
    reads += 1;
    finishRead = resolve;
  }), active.snapshotMs, () => foreground);
  t.mock.timers.tick(active.snapshotMs);
  t.mock.timers.tick(active.snapshotMs * 3);
  assert.equal(reads, 1);
  finishRead();
  await new Promise(setImmediate);
  t.mock.timers.tick(active.snapshotMs);
  assert.equal(reads, 2);
  foreground = false;
  finishRead();
  await new Promise(setImmediate);
  t.mock.timers.tick(idle.snapshotMs);
  assert.equal(reads, 2);
  stop();

  foreground = true;
  const stopOnLeave = startAgentScreenPoll(async () => { reads += 1; }, idle.snapshotMs, () => foreground);
  stopOnLeave();
  t.mock.timers.tick(idle.snapshotMs);
  assert.equal(reads, 2);

  const stopOnBackground = startAgentScreenPoll(async () => { reads += 1; }, idle.snapshotMs, () => foreground);
  foreground = false;
  t.mock.timers.tick(idle.snapshotMs);
  assert.equal(reads, 2);
  stopOnBackground();
});

test('thread refresh retains identical rows and detects same-length edits and attachment changes', () => {
  const attachment = { id: 'att-1', uri: 'file:///a', workspacePath: 'uploads/a' };
  const previous = [
    { role: 'user', text: 'question', at: 1, attachments: [attachment] },
    { role: 'assistant', text: 'answer', at: 2 },
  ];
  const cloneThreadFixture = (messages) => JSON.parse(JSON.stringify(messages));
  const next = cloneThreadFixture(previous);
  next[1].attachments = [];
  assert.equal(reconcileAgentThread(previous, next), previous);

  next[0].attachments[0].workspacePath = 'uploads/b';
  const changed = reconcileAgentThread(previous, next);
  assert.notEqual(changed, previous);
  assert.equal(changed[0], next[0]);
  assert.equal(changed[1], previous[1]);

  const appended = reconcileAgentThread(changed, [...cloneThreadFixture(next), { role: 'user', text: 'next', at: 3 }]);
  assert.equal(appended.length, 3);
  assert.equal(appended[0], next[0]);
  assert.equal(appended[1], previous[1]);
  const edited = reconcileAgentThread(changed, [next[0], { ...next[1], text: 'edited' }]);
  assert.equal(edited[1].text, 'edited');
  assert.deepEqual(Array.from(reconcileAgentThread(changed, [])), []);

  assert.equal(sameBackgroundStatus(null, { state: 'idle' }), false);
  const status = { state: 'running', connected: true, frameAvailable: false, displayId: 2 };
  assert.equal(sameBackgroundStatus(status, { ...status }), true);
  assert.equal(sameBackgroundStatus(status, { ...status, frameAvailable: true }), false);
  assert.equal(sameBackgroundStatus(status, { ...status, discovering: false }), false);
});

test('reminder clock only wakes at the next displayed countdown change', () => {
  const now = 100_000;
  const reminder = (remaining, status = 'scheduled') => ({ triggerAt: now + remaining, status });
  assert.equal(nextReminderTickMs([], now), null);
  assert.equal(nextReminderTickMs([reminder(0), reminder(500, 'fired'), reminder(900, 'cancelled')], now), null);
  assert.equal(nextReminderTickMs([reminder(7_200_000)], now), 1_000);
  assert.equal(nextReminderTickMs([reminder(7_199_000)], now), 60_000);
  assert.equal(nextReminderTickMs([reminder(3_600_100)], now), 1_100);
  assert.equal(nextReminderTickMs([reminder(3_600_100), reminder(2_025)], now), 25);
  assert.equal(nextReminderTickMs([reminder(250)], now), 250);
});

test('chat refresh follows native thread commits and live state is scoped outside memoized history', () => {
  const screen = [
    '../src/screens/AgentButlerScreen.tsx',
    '../src/screens/useAgentButlerIntake.ts',
    '../src/screens/useAgentButlerScroll.ts',
    '../src/core/agentStore.ts',
  ].map((rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
  const streaming = fs.readFileSync(new URL('../src/components/AgentStreamingReply.tsx', import.meta.url), 'utf8');
  const approval = fs.readFileSync(new URL('../src/components/AgentApprovalPrompt.tsx', import.meta.url), 'utf8');
  const history = fs.readFileSync(new URL('../src/components/AgentThreadMessageRow.tsx', import.meta.url), 'utf8');
  assert.match(screen, /if \(!visible\) return;[\s\S]*subscribeStream/);
  assert.match(screen, /if \(event\.threadChanged\) \{\s*void refreshThread\(\)/);
  assert.match(screen, /useButlerPolling\(/);
  assert.match(screen, /startAgentScreenPoll\(/);
  assert.doesNotMatch(screen, /setInterval|setRevealedLen|setApprovalNow/);
  assert.doesNotMatch(screen, /onSaveToMemory=/);
  assert.match(screen, /onContentSizeChange[\s\S]{0,160}nearBottomRef\.current[\s\S]{0,60}scrollToEnd/);
  for (const component of ['AgentThreadHistory', 'AgentUserBubble', 'AgentAssistantBubble']) {
    assert.match(history, new RegExp(`export const ${component} = React\\.memo\\(function ${component}\\(`));
  }
  // The history row renders a plain static <Image> (brand-aware source), never the animated avatar.
  assert.match(history, /<Image source=\{avatar\.source\}/);
  assert.match(history, /const avatar = useBrandAvatar\(\)/);
  assert.doesNotMatch(history, /<RureaLiveAvatar/);
  assert.match(streaming, /setRevealedLen[\s\S]*onAdvance\(\)/);
  assert.match(approval, /setApprovalNow[\s\S]*approvalRemainingMs\(pending, now\)/);

  const runtime = fs.readFileSync(new URL('../android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt', import.meta.url), 'utf8');
  for (const role of ['user', 'assistant']) {
    assert.match(runtime, new RegExp(`thread\\.appendToSession\\(targetSessionId, "${role}"[^\\n]*\\)\\s*emitThreadChanged\\(\\)`));
  }
  const module = fs.readFileSync(new URL('../android/app/src/main/java/com/dshpocket/agent/AgentModule.kt', import.meta.url), 'utf8');
  assert.match(module, /if \(update\.threadChanged\) put\("threadChanged", true\)/);
  const workspace = [
    '../src/screens/AgentWorkspaceScreen.tsx',
    '../src/screens/AgentWorkspaceRemindersTab.tsx',
  ].map((rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
  assert.match(workspace, /remindersVisible = active && foreground && tab === 'reminders'/);
  assert.match(workspace, /<AgentScheduledTasksPanel visible=\{visible\}/);
  const schedules = fs.readFileSync(new URL('../src/components/AgentScheduledTasksPanel.tsx', import.meta.url), 'utf8');
  assert.match(schedules, /if \(!visible\) return;[\s\S]*clearTimeout\(timer\)/);
});

test('snapshotPollIntervalMs speeds up during active/stopping phases and relaxes when idle', () => {
  assert.equal(snapshotPollIntervalMs('queued'), STREAM_POLL_ACTIVE_MS);
  assert.equal(snapshotPollIntervalMs('preparing'), STREAM_POLL_ACTIVE_MS);
  assert.equal(snapshotPollIntervalMs('running'), STREAM_POLL_ACTIVE_MS);
  assert.equal(snapshotPollIntervalMs('stopping'), STREAM_POLL_ACTIVE_MS);
  assert.ok(STREAM_POLL_ACTIVE_MS < STREAM_POLL_IDLE_MS);

  assert.equal(snapshotPollIntervalMs('idle'), STREAM_POLL_IDLE_MS);
  assert.equal(snapshotPollIntervalMs('waiting_user'), STREAM_POLL_IDLE_MS);
  assert.equal(snapshotPollIntervalMs('completed'), STREAM_POLL_IDLE_MS);
  assert.equal(snapshotPollIntervalMs('failed'), STREAM_POLL_IDLE_MS);
  assert.equal(snapshotPollIntervalMs('interrupted'), STREAM_POLL_IDLE_MS);
});

test('advanceRevealedLength paces typewriter smoothly, catches up on bursts, and honors reduceMotion', () => {
  assert.equal(advanceRevealedLength(0, 0, false), 0);
  assert.equal(advanceRevealedLength(5, 0, false), 0);
  assert.equal(advanceRevealedLength(0, 5, false), 2);
  assert.equal(advanceRevealedLength(2, 5, false), 4);
  assert.equal(advanceRevealedLength(4, 5, false), 5);

  // Medium buffer advances steadily (4 chars/tick).
  assert.equal(advanceRevealedLength(0, 20, false), 4);
  // Large burst catches up smoothly (~1/6 backlog).
  assert.equal(advanceRevealedLength(0, 120, false), 20);
  // Clamps immediately if text shrinks on step switch.
  assert.equal(advanceRevealedLength(30, 8, false), 8);
  // Accessibility: reduceMotion jumps straight to full text.
  assert.equal(advanceRevealedLength(0, 120, true), 120);
});

test('safeSlice never splits UTF-16 surrogate pairs (emoji safety)', () => {
  const text = 'A🎉B🚀';
  // 'A' is index 0; '🎉' occupies UTF-16 indices 1 and 2.
  assert.equal(safeSlice(text, 0), '');
  assert.equal(safeSlice(text, 1), 'A');
  assert.equal(safeSlice(text, 2), 'A🎉');
  assert.equal(safeSlice(text, 3), 'A🎉');
  assert.equal(safeSlice(text, 4), 'A🎉B');
  assert.equal(safeSlice(text, 5), 'A🎉B🚀');
  assert.equal(safeSlice(text, 99), text);
});

test('applyStreamEvent updates streamText immediately and blocks stale/regressing events', () => {
  assert.equal(
    applyStreamEvent(null, { runId: 'run-1', phase: 'running', step: 1, streamText: 'hi' }),
    null,
  );

  const running = makeSnapshot({ runId: 'run-1', phase: 'running', step: 1, streamText: 'Hel' });
  const updated = applyStreamEvent(running, {
    runId: 'run-1',
    phase: 'running',
    step: 1,
    streamText: 'Hello world',
  });
  assert.equal(updated.streamText, 'Hello world');
  assert.equal(updated.phase, 'running');

  // Stale event from another run is ignored while current run is still active.
  const ignoredOther = applyStreamEvent(updated, {
    runId: 'run-old',
    phase: 'running',
    step: 1,
    streamText: 'stale',
  });
  assert.equal(ignoredOther, updated);

  // Terminal phase for the same run must never regress back to running.
  const completed = makeSnapshot({ runId: 'run-1', phase: 'completed', step: 2, text: 'Done' });
  const noRegress = applyStreamEvent(completed, {
    runId: 'run-1',
    phase: 'running',
    step: 2,
    streamText: 'late delta',
  });
  assert.equal(noRegress, completed);

  // A new run can replace a terminal snapshot.
  const nextRun = applyStreamEvent(completed, {
    runId: 'run-2',
    phase: 'running',
    step: 1,
    streamText: 'New',
  });
  assert.equal(nextRun.runId, 'run-2');
  assert.equal(nextRun.streamText, 'New');
  assert.equal(nextRun.step, 1);

  // Waiting for approval keeps waiting_user while non-terminal events arrive.
  const waiting = makeSnapshot({
    runId: 'run-1',
    phase: 'waiting_user',
    pendingApproval: {
      callId: 'c1',
      toolName: 'workspace_write',
      digest: 'abc',
      reason: 'write',
      arguments: {},
      risk: 'write',
      backgroundLost: false,
    },
  });
  const stillWaiting = applyStreamEvent(waiting, {
    runId: 'run-1',
    phase: 'running',
    step: 1,
    streamText: null,
  });
  assert.equal(stillWaiting.phase, 'waiting_user');
});

test('resolveStreamingBubble models working, streaming, stopping, settling, and hidden states', () => {
  // Working before first token arrives.
  const working = resolveStreamingBubble({
    snapshot: makeSnapshot({ phase: 'running', step: 1, streamText: null }),
    thread: [],
    backgroundPermissionMissing: false,
  });
  assert.equal(working.visible, true);
  assert.equal(working.mode, 'working');
  assert.equal(working.showCursor, false);
  assert.equal(working.canStop, true);

  // Actively streaming tokens.
  const streaming = resolveStreamingBubble({
    snapshot: makeSnapshot({ phase: 'running', step: 2, streamText: '正在输出', backgroundDisplayId: 7 }),
    thread: [],
    backgroundPermissionMissing: false,
  });
  assert.equal(streaming.visible, true);
  assert.equal(streaming.mode, 'streaming');
  assert.equal(streaming.targetText, '正在输出');
  assert.equal(streaming.showCursor, true);
  assert.equal(streaming.canStop, true);
  assert.match(streaming.statusLabel, /正在生成/);
  assert.match(streaming.statusLabel, /第 2 步/);
  assert.match(streaming.statusLabel, /后台屏/);

  // Stopping preserves partial text without cursor or stop button.
  const stopping = resolveStreamingBubble({
    snapshot: makeSnapshot({ phase: 'stopping', step: 2, streamText: '半截回答' }),
    thread: [],
    backgroundPermissionMissing: false,
  });
  assert.equal(stopping.visible, true);
  assert.equal(stopping.mode, 'stopping');
  assert.equal(stopping.targetText, '半截回答');
  assert.equal(stopping.showCursor, false);
  assert.equal(stopping.canStop, false);

  // Completed before thread refresh: settling holds text to prevent flicker.
  const settling = resolveStreamingBubble({
    snapshot: makeSnapshot({ phase: 'completed', text: '最终答复' }),
    thread: [{ role: 'user', text: '你好', at: 1 }],
    backgroundPermissionMissing: false,
  });
  assert.equal(settling.visible, true);
  assert.equal(settling.mode, 'settling');
  assert.equal(settling.targetText, '最终答复');
  assert.equal(settling.showCursor, false);
  assert.equal(settling.canStop, false);

  // Once thread catches up, bubble hides to avoid duplicate text.
  const synced = resolveStreamingBubble({
    snapshot: makeSnapshot({ phase: 'completed', text: '最终答复' }),
    thread: [
      { role: 'user', text: '你好', at: 1 },
      { role: 'assistant', text: '最终答复', at: 2 },
    ],
    backgroundPermissionMissing: false,
  });
  assert.equal(synced.visible, false);
  assert.equal(synced.mode, 'hidden');

  // Hidden when approval card is active.
  const withApproval = resolveStreamingBubble({
    snapshot: makeSnapshot({
      phase: 'waiting_user',
      streamText: '准备写入',
      pendingApproval: {
        callId: 'c1',
        toolName: 'workspace_write',
        digest: 'abc',
        reason: 'write',
        arguments: {},
        risk: 'write',
        backgroundLost: false,
      },
    }),
    thread: [],
    backgroundPermissionMissing: false,
  });
  assert.equal(withApproval.visible, false);
});

test('AgentStreamingBubble renders incremental text, cursor, and interruptible stop action', () => {
  let stopCalls = 0;
  const h = componentHarness('components/AgentStreamingBubble.tsx', 'AgentStreamingBubble', {
    mode: 'streaming',
    statusLabel: '正在生成 · 第 1 步',
    text: '你好，世界',
    showCursor: true,
    canStop: true,
    stopDisabled: false,
    reduceMotion: true,
    onStop: () => { stopCalls += 1; },
  });

  const text = h.text();
  assert.match(text, /正在生成 · 第 1 步/);
  assert.match(text, /你好，世界/);
  assert.match(text, /▍/);

  const stopBtn = h.button('停止当前回答');
  assert.ok(stopBtn, 'expected interruptible stop button');
  assert.equal(stopBtn.props.disabled, false);
  stopBtn.props.onPress();
  assert.equal(stopCalls, 1);

  // Stopping mode hides stop button and cursor while preserving partial text.
  h.render({
    mode: 'stopping',
    statusLabel: '正在中断…',
    text: '半截文本',
    showCursor: false,
    canStop: false,
  });
  assert.equal(h.button('停止当前回答'), undefined);
  assert.match(h.text(), /正在中断…/);
  assert.match(h.text(), /半截文本/);
  assert.doesNotMatch(h.text(), /▍/);

  // Settling mode renders clean assistant bubble without spinner or cursor.
  h.render({
    mode: 'settling',
    statusLabel: 'Rurea',
    text: '最终结果',
    showCursor: false,
    canStop: false,
  });
  assert.equal(h.nodes().some((n) => n.type === 'ActivityIndicator'), false);
  assert.match(h.text(), /Rurea/);
  assert.match(h.text(), /最终结果/);
});

test('end-to-end streaming wiring spans CloudModel (4/4 protocols), AgentRuntime, AgentModule, and AgentButlerScreen', () => {
  const cloudModel = fs.readFileSync(
    new URL('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/CloudModel.kt', import.meta.url),
    'utf8',
  );
  for (const [method, next, stream] of [
    ['openAiCompatible', 'openAiResponses', 'streamCompatible("/chat/completions"'],
    ['openAiResponses', 'anthropic', 'streamCompatible("/responses"'],
    ['anthropic', 'gemini', 'val response = stream('],
    ['gemini', 'streamCompatible', 'val response = stream('],
    ['streamCompatible', 'bearerHeaders', 'val response = stream(request)'],
  ]) {
    const start = cloudModel.indexOf('private fun WireCall.' + method + '(');
    const end = cloudModel.indexOf('private fun ' + (next === 'bearerHeaders' ? '' : 'WireCall.') + next + '(');
    assert.ok(start >= 0 && end > start);
    const adapter = cloudModel.slice(start, end);
    assert.ok(adapter.includes(stream), method + ' streams through ' + stream);
  }
  assert.match(cloudModel, /fun stream\(request: HttpRequest[\s\S]*?return transport\.stream\(request, onEvent\)/);
  assert.match(cloudModel, /responsesTextDelta\(event\)/);

  const runtime = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt', import.meta.url),
    'utf8',
  );
  assert.match(runtime, /override fun onStepStarted\(step: Int\)/);
  assert.match(runtime, /fun setStreamListener\(/);
  assert.match(runtime, /abortedInFlight/);

  const moduleSrc = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentModule.kt', import.meta.url),
    'utf8',
  );
  assert.match(moduleSrc, /STREAM_EVENT_NAME = "agentStream"/);
  assert.match(moduleSrc, /detachStreamListener\(\)/);

  const screenSrc = [
    '../src/screens/AgentButlerScreen.tsx',
    '../src/screens/useAgentButlerIntake.ts',
    '../src/screens/useAgentButlerScroll.ts',
  ].map((rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
  const streamingSrc = fs.readFileSync(new URL('../src/components/AgentStreamingReply.tsx', import.meta.url), 'utf8');
  assert.match(screenSrc, /agentClient\.subscribeStream\(/);
  assert.match(streamingSrc, /<AgentStreamingBubble\b/);
  assert.match(screenSrc, /resolveStreamingBubble\(/);
  assert.match(screenSrc, /distanceFromBottom\(/);
});


test('background streams cannot replace an idle, waiting, or completed conversation', () => {
  for (const phase of ['idle', 'waiting_user', 'completed', 'waiting_phone_seat']) {
    const visible = makeSnapshot({threadId: 'B', phase, text: 'B only'});
    assert.equal(applyStreamEvent(visible, {threadId: 'A', phase: 'running', runId: 'a', streamText: 'A only'}), visible);
  }
});


test('phone seat notice opens the holder thread and cancels only through the waiting conversation', () => {
  const actions = [];
  const h = componentHarness('components/PhoneSeatNotice.tsx', 'PhoneSeatNotice', {
    styles: {}, snapshot: {phase: 'waiting_phone_seat', threadId: 'C', holderThreadId: 'A', holderThreadTitle: '对话 A'},
    onView: id => actions.push(id), onCancel: () => actions.push('cancel C'),
  }, {'./MotionModal': {}});
  assert.match(h.text(), /正在等待「对话 A」用完手机/);
  h.button('去查看').props.onPress(); h.button('取消等待').props.onPress();
  assert.deepEqual(actions, ['A', 'cancel C']);
  h.render({snapshot: {phase: 'running', threadId: 'C'}});
  assert.equal(h.text(), '');
});

test('R23.15 queued bubble expands, dispatches the selected action and collapses', () => {
  const actions = [];
  const task = {id: 'q1', goal: '改过的消息'};
  const h = componentHarness('components/AgentThreadMessageRow.tsx', 'QueuedMessageRow', {
    task, styles: {}, onAction: action => actions.push(action),
  }, {'./MarkdownView': {}, './AgentDeliverableCard': {}, './AgentMessageAttachments': {}, './clipboard': {}});
  assert.match(h.text(), /改过的消息/);
  assert.equal(h.button('修改排队消息'), undefined);
  for (const label of ['修改排队消息', '将排队消息插话到当前轮']) {
    h.button('排队消息操作').props.onPress(); h.render();
    assert.equal(h.button('排队消息操作').props.accessibilityState.expanded, true);
    h.button(label).props.onPress(); h.render();
    assert.equal(h.button('排队消息操作').props.accessibilityState.expanded, false);
  }
  assert.deepEqual(actions, ['edit', 'steer']);
  h.render({task: {...task, scheduled: true}});
  assert.equal(h.button('排队消息操作'), undefined);
});

test('retained rows survive trim, duplicate timestamps and same-sized archive windows', () => {
  const history = Array.from({length: 40}, (_, index) => ({role: 'assistant', at: 1, text: '相同', anchor: String(index)}));
  const next = history.slice(9).map(message => ({...message}));
  next.push({...history[0], anchor: '40'});
  const trimmed = reconcileAgentThread(history, next);
  assert.equal(trimmed[0], history[9]);
  assert.equal(trimmed[31], next[31]);
  const window = reconcileAgentThread(trimmed, [...trimmed].reverse());
  assert.equal(window[0], trimmed[31]);
  const growing = window.map(row => ({...row}));
  growing[0].text += '续写';
  const streamed = reconcileAgentThread(window, growing);
  assert.equal(streamed[0], growing[0]);
  assert.equal(streamed[1], window[1]);
  assert.equal(reconcileAgentThread(streamed, [{...streamed[0], anchor: 'other'}])[0].anchor, 'other');
});
