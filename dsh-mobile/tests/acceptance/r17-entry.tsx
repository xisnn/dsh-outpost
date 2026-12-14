// Rurea R17 acceptance entry — bundled ONLY into the isolated verification app
// via -PDSH_TEST_ENTRY_FILE. Drives the real takeover loop on the built-in
// secondary display: move-to-main -> user hands -> move-back -> resume, plus
// skip/reset paths, the system-authorization display release guard, and the
// main-screen spill policy (ordinary pull-back vs system chooser leave).
import 'react-native-gesture-handler';
import { DialogProvider } from '../../src/components/RureaDialog';
import React, { useEffect, useState } from 'react';
import { AppRegistry, Text } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { agentClient, type BackgroundDisplayStatus } from '../../src/core/agent';
import { MotionProvider } from '../../src/design/motion';
import { ThemeProvider } from '../../src/design/theme';
import { NavHost } from '../../src/nav/NavHost';
import { BackgroundDisplayScreen } from '../../src/screens/BackgroundDisplayScreen';

const HOST = '127.0.0.1:8787';
const GOAL_TAKEOVER = 'R17 takeover acceptance: move to main and back';
const GOAL_SKIP = 'R17 skip acceptance: skip without deadlock';
const GOAL_RESET = 'R17 reset acceptance: reset display without deadlock';
const GOAL_SPILL = 'R17 spill acceptance: pull back vs leave for user';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function report(payload: Record<string, unknown>) {
  console.log(`RUREA_ACCEPTANCE ${JSON.stringify(payload)}`);
  try {
    // Fire-and-forget: the acceptance drive must never block on the evidence
    // channel. Consume the body so okhttp releases the per-host slot.
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 8000);
    fetch(`http://${HOST}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ac.signal,
    })
      .then((res) => res.text().catch(() => undefined))
      .catch(() => undefined);
  } catch {}
}

function displayReady(status: BackgroundDisplayStatus) {
  return status.connected && status.permissionGranted && status.displayId > 0 && status.frameAvailable;
}

async function waitDisplay(timeoutMs = 240000): Promise<BackgroundDisplayStatus> {
  await agentClient.setBackgroundAutoStart(true);
  const deadline = Date.now() + timeoutMs;
  let status = await agentClient.backgroundStart();
  while (!displayReady(status) && Date.now() < deadline) {
    await sleep(400);
    status = await agentClient.backgroundStatus();
  }
  return status;
}

type Snap = any;

async function runOnce(
  goal: string,
  opts: { drive?: (snap: Snap) => Promise<boolean>; onPoll?: (snap: Snap) => Promise<void> } = {},
): Promise<Record<string, unknown>> {
  const summary: Record<string, unknown> = { goal };
  try {
    const started = await agentClient.startCloud(goal);
    const expectedRun = started.queue?.find(item => item.goal === goal)?.id ?? started.runId;
    const deadline = Date.now() + 240000;
    let last: Snap = null;
    const decided = new Set<string>();
    while (Date.now() < deadline) {
      const snap = await agentClient.snapshot();
      if (snap.runId !== expectedRun) { await sleep(150); continue; }
      last = snap;
      const pa = snap.pendingApproval;
      if (pa && !decided.has(pa.callId)) {
        decided.add(pa.callId);
        try {
          await agentClient.decide(pa.callId, pa.digest, true);
        } catch {}
        continue;
      }
      if (snap.pendingHandoff) {
        if (opts.drive && (await opts.drive(snap))) continue;
        try {
          await agentClient.resumeHandoff();
        } catch {}
        continue;
      }
      if (opts.onPoll) await opts.onPoll(snap);
      if (['completed', 'failed', 'interrupted'].includes(snap.phase) && !(snap as Snap).active) break;
      await sleep(250);
    }
    await sleep(600);
    last = (await agentClient.snapshot()) ?? last;
    summary.phase = last?.phase ?? 'timeout';
    summary.error = last?.error ?? null;
    summary.text = last?.text ?? null;
    summary.approvals = decided.size;
    summary.events = (last?.events ?? []).map((e: any) => ({
      tool: e.toolName,
      status: e.status,
      detail: (e.detail ?? '').slice(0, 800),
      fullDetail: (e.fullDetail ?? '').slice(0, 2400),
    }));
  } catch (e: any) {
    summary.phase = 'failed';
    summary.error = String(e?.message ?? e);
  }
  return summary;
}

async function runTakeover(): Promise<Record<string, unknown>> {
  let stage = 'wait_waiting';
  let taskId = -1;
  const drive = async (snap: Snap): Promise<boolean> => {
    const h = snap.pendingHandoff;
    if (!h) return false;
    if (stage === 'wait_waiting' && (h.stage ?? 'waiting') === 'waiting') {
      taskId = h.taskId ?? -1;
      report({
        kind: 'marker',
        name: 'takeover_waiting',
        stage: 'waiting',
        background: h.background === true,
        taskId,
        moveSupported: h.moveSupported !== false,
        problem: h.problem ?? null,
      });
      // Give the host stub time to capture the real overlay waiting card
      // (it sends Rurea to the background, screenshots, then relaunches).
      await sleep(2500);
      await agentClient.handoffTakeOver();
      stage = 'wait_handed';
      return true;
    }
    if (stage === 'wait_handed' && h.stage === 'handed_over') {
      const info = await agentClient.backgroundTaskInfo(taskId);
      report({
        kind: 'marker',
        name: 'takeover_handed_over',
        stage: 'handed_over',
        taskId,
        taskDisplay: info.displayId,
        packageName: info.packageName,
      });
      // The stub captures the main-display evidence and brings Rurea back to
      // the foreground; wait for that before moving the task back.
      await sleep(1800);
      await agentClient.handoffHandBack();
      stage = 'wait_back';
      return true;
    }
    if (stage === 'wait_back' && h.stage === 'handed_over') {
      if (h.problem === 'MOVE_BACK_FAILED') {
        await agentClient.handoffHandBack();
      } else {
        await agentClient.handoffFinishedMyself();
      }
      return true;
    }
    return false;
  };
  const summary = await runOnce(GOAL_TAKEOVER, { drive });
  if (taskId > 0) {
    const info = await agentClient.backgroundTaskInfo(taskId).catch(() => null);
    report({
      kind: 'marker',
      name: 'takeover_handed_back',
      taskId,
      taskDisplay: info?.displayId ?? -1,
      resumed: summary.phase === 'completed',
    });
  }
  return summary;
}

const driveSkip = async (snap: Snap): Promise<boolean> => {
  const h = snap.pendingHandoff;
  if (!h) return false;
  if ((h.stage ?? 'waiting') === 'waiting') {
    await agentClient.handoffSkip();
  } else {
    await agentClient.handoffFinishedMyself();
  }
  return true;
};

const driveReset = async (snap: Snap): Promise<boolean> => {
  const h = snap.pendingHandoff;
  if (!h) return false;
  await agentClient.handoffResetDisplay();
  return true;
};

async function runGuardAndSpill(): Promise<Record<string, unknown>> {
  const prep = await agentClient.prepareSystemAuthorization();
  const after = await agentClient.backgroundStatus();
  report({
    kind: 'marker',
    name: 'guard_released',
    action: prep.action,
    displayIdBefore: prep.displayIdBefore,
    displayIdAfter: after.displayId,
    running: prep.running,
  });
  await agentClient.setBackgroundAutoStart(true);
  const status = await waitDisplay();
  if (!displayReady(status)) {
    return { goal: GOAL_SPILL, phase: 'failed', error: 'BACKGROUND_DISPLAY_NOT_READY' };
  }
  let pullReported = false;
  let leaveReported = false;
  let pullAt = 0;
  const onPoll = async () => {
    const st = await agentClient.backgroundSpillStatus().catch(() => null);
    // Scan the decision history: a slow poll must not miss the PULL_BACK ->
    // LEAVE_FOR_USER transition when lastDecision is already overwritten.
    const history: any[] = st?.recentDecisions ?? (st?.lastDecision ? [st.lastDecision] : []);
    const pull = history.find((d) => d?.verdict === 'PULL_BACK');
    if (!pullReported && pull) {
      pullReported = true;
      pullAt = pull.at;
      report({
        kind: 'marker',
        name: 'spill_pull_back',
        verdict: pull.verdict,
        taskId: pull.taskId,
        package: pull.package,
        moveResult: pull.moveResult ?? null,
        displayAfter: pull.displayAfter ?? -1,
      });
    }
    const leave = history.find((d) => d?.verdict === 'LEAVE_FOR_USER' && d.at >= pullAt);
    if (pullReported && !leaveReported && leave) {
      leaveReported = true;
      report({
        kind: 'marker',
        name: 'spill_leave_for_user',
        verdict: leave.verdict,
        taskId: leave.taskId,
        package: leave.package,
      });
    }
  };
  return runOnce(GOAL_SPILL, { onPoll });
}

async function runAcceptance(onDisplayReady: () => void): Promise<Record<string, unknown>[]> {
  await agentClient.saveModelSettings('OPENAI_COMPAT', `http://${HOST}/v1`, 'rurea-acceptance-stub', 'stub-key');
  const background = await waitDisplay();
  if (!displayReady(background)) {
    return [{ goal: GOAL_TAKEOVER, phase: 'failed', error: 'BACKGROUND_DISPLAY_NOT_READY', background }];
  }
  onDisplayReady();
  let connected = false;
  const a11yDeadline = Date.now() + 90000;
  while (Date.now() < a11yDeadline) {
    const cap = await agentClient.getPhoneCapabilities();
    if (cap.accessibilityConnected) {
      connected = true;
      break;
    }
    await sleep(300);
  }
  if (!connected) {
    return [{ goal: GOAL_TAKEOVER, phase: 'failed', error: 'A11Y_NOT_CONNECTED' }];
  }
  await agentClient.setApprovalMode('balanced');
  const first = await runTakeover();
  first.displayId = background.displayId;
  const second = await runOnce(GOAL_SKIP, { drive: driveSkip });
  second.displayId = background.displayId;
  const third = await runOnce(GOAL_RESET, { drive: driveReset });
  const fourth = await runGuardAndSpill();
  return [first, second, third, fourth];
}

function AcceptanceApp() {
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    let done = false;
    (async () => {
      const summaries = await runAcceptance(() => {
        if (!done) setStatus('Running R17…');
      });
      for (const summary of summaries) {
        report(summary);
      }
      if (!done) setStatus(summaries.map((s) => s.phase).join(' / '));
    })();
    return () => {
      done = true;
    };
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <MotionProvider>
            <DialogProvider>
              <NavHost initial={{ name: 'BackgroundDisplay' }} render={() => <><BackgroundDisplayScreen /><Text>{status ?? ''}</Text></>} />
            </DialogProvider>
          </MotionProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

AppRegistry.registerComponent('DshPocket', () => AcceptanceApp);
