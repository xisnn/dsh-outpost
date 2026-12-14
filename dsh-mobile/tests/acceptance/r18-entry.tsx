// Isolated R18 end-to-end entry. Production code drives the tools and audio transitions.
import 'react-native-gesture-handler';
import { DialogProvider } from '../../src/components/RureaDialog';
import React, { useEffect, useState } from 'react';
import { AppRegistry, NativeModules, Text } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { agentClient, type BackgroundDisplayStatus } from '../../src/core/agent';
import { subscribeAgentTouchFeedback } from '../../src/core/agentTouchFeedback';
import type { AgentTouchFeedbackEvent } from '../../src/core/touchFeedback';
import { MotionProvider } from '../../src/design/motion';
import { ThemeProvider } from '../../src/design/theme';
import { NavHost } from '../../src/nav/NavHost';
import { BackgroundDisplayScreen } from '../../src/screens/BackgroundDisplayScreen';

const HOST = '127.0.0.1:8787';
const FIXTURE = 'com.example.rurea.r18fixture';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function report(payload: Record<string, unknown>) {
  const response = await fetch(`http://${HOST}/report`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!response.ok) throw new Error(await response.text());
  await response.text();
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
    await agentClient.startCloud(goal);
    const deadline = Date.now() + 240000;
    let last: Snap = null;
    const decided = new Set<string>();
    while (Date.now() < deadline) {
      const snap = await agentClient.snapshot();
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
      if (['completed', 'failed', 'interrupted'].includes(snap.phase)) break;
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

async function runAcceptance(): Promise<Record<string, unknown>[]> {
  await agentClient.saveModelSettings('OPENAI_COMPAT', `http://${HOST}/v1`, 'rurea-acceptance-stub', 'stub-key');
  await report({ kind: 'marker', name: 'entry_mounted' });
  const access = JSON.parse(await NativeModules.OutpostAgent.getAppAccess());
  await report({ kind: 'marker', name: 'access_read', blocked: access.apps?.some((app: any) => app.packageName === FIXTURE && app.blocked) });
  if (access.apps?.some((app: any) => app.packageName === FIXTURE && app.blocked)) {
    const native = NativeModules.OutpostAgent;
    let ledger = JSON.parse(await native.r18Acceptance('ledger')).result;
    for (let i = 0; i < 100 && ledger !== '{}'; i++) {
      await sleep(250);
      ledger = JSON.parse(await native.r18Acceptance('ledger')).result;
    }
    await report({ kind: 'marker', name: 'cold_start', ledger });
    await native.setAppAccess(FIXTURE, false);
    await report({ kind: 'evidence', name: 'access_persisted', persisted: true });
    return [];
  }
  const background = await waitDisplay();
  if (!displayReady(background)) {
    return [{ goal: "R18 setup", phase: 'failed', error: 'BACKGROUND_DISPLAY_NOT_READY', background }];
  }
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
    return [{ goal: "R18 setup", phase: 'failed', error: 'A11Y_NOT_CONNECTED' }];
  }
  await agentClient.setApprovalMode('balanced');
  console.log('R18 phase configured');
  const native = NativeModules.OutpostAgent;
  const probe = async (action: string) => JSON.parse(await native.r18Acceptance(action));
  const marker = (name: string, fields = {}) => report({ kind: 'marker', name, ...fields });
  await native.setAccessibilityRepair(false);
  const health = async () => {
    const state = await agentClient.backgroundStatus();
    return { attempts: state.accessibilityRepairAttempts, status: state.accessibilityRepairStatus,
      connected: (await agentClient.getPhoneCapabilities()).accessibilityConnected, backend: state.backend };
  };
  await marker('repair_off_ready', await health());
  const detached = (await probe('disconnect_client')).result;
  await sleep(5500);
  await marker('repair_off_checked', { ...(await health()), detached });
  await native.setAccessibilityRepair(true);
  for (let i = 0; i < 48 && !(await agentClient.getPhoneCapabilities()).accessibilityConnected; i++) await sleep(250);
  await marker('repair_on', await health());
  await marker('interrupt_binding');
  let sawDisconnect = false;
  let exhausted = false;
  for (let i = 0; i < 100; i++) {
    const sample = await health();
    sawDisconnect ||= !sample.connected;
    exhausted ||= sample.status === 'GAVE_UP';
    if (sawDisconnect && sample.connected) break;
    await sleep(300);
  }
  await marker('framework_rebound', { ...(await health()), sawDisconnect, exhausted });
  await marker('revoke_grant');
  await sleep(6500);
  await marker('revoked_checked', await health());
  await marker('resume_fixture_authorization');
  await native.setAccessibilityRepair(false);
  for (let i = 0; i < 40 && !(await agentClient.getPhoneCapabilities()).accessibilityConnected; i++) await sleep(250);
  await agentClient.backgroundLaunch(FIXTURE);
  await sleep(700);
  await native.setAppAccess(FIXTURE, true);
  const blocked = await runOnce('R18 blocked app access');
  await native.setAppAccess(FIXTURE, false);
  await agentClient.backgroundStop();
  const audioDisplay = await waitDisplay();
  const swipes: AgentTouchFeedbackEvent[] = [];
  const unsubscribe = subscribeAgentTouchFeedback(event => {
    if (event.kind === 'scroll' && event.displayId === audioDisplay.displayId) swipes.push(event);
  });
  const audio = await runOnce('R18 audio handover', {
    drive: async snap => {
      const handoff = snap.pendingHandoff;
      if (!handoff || handoff.stage === 'handed_over') return false;
      const taskId = handoff.taskId;
      await marker('audio_muted', { ...(await agentClient.backgroundTaskInfo(taskId)), secondary: audioDisplay.displayId });
      await agentClient.handoffTakeOver();
      await marker('takeover_handed_over', { ...(await agentClient.backgroundTaskInfo(taskId)), taskId });
      await agentClient.handoffHandBack();
      await marker('takeover_handed_back', { ...(await agentClient.backgroundTaskInfo(taskId)), taskId, secondary: audioDisplay.displayId });
      return true;
    },
  }).finally(unsubscribe);
  await report({kind: 'evidence', name: 'scroll_feedback', displayId: audioDisplay.displayId, swipe: swipes.at(-1)});
  await marker('audio_finished', { ledger: await probe('ledger') });
  await agentClient.backgroundStop();
  await marker('rotate_main');
  await sleep(1000);
  await waitDisplay();
  await agentClient.backgroundLaunch(FIXTURE);
  let frame = await agentClient.backgroundFrame();
  for (let i = 0; i < 40 && (frame?.length ?? 0) < 5000; i++) {
    await sleep(250);
    frame = await agentClient.backgroundFrame();
  }
  await marker('landscape_preview', { frame });
  // Rotation and launcher transitions can legitimately restore audio. Establish
  // the cold-start precondition on the settled display using the normal launch path.
  await agentClient.backgroundLaunch(FIXTURE);
  await marker('before_cold_start', { ledger: await probe('ledger') });
  await native.setAppAccess(FIXTURE, true);
  return [blocked, audio];
}

// Returning from a system dialog can remount the RN surface in the same process.
// A real cold start recreates this module and runs the persisted-ledger phase.
let acceptanceResult: Promise<string> | undefined;
async function runAndReport() {
  try {
    const summaries = await runAcceptance();
    for (const summary of summaries) await report(summary);
    return summaries.map(s => s.phase).join(' / ');
  } catch (error) {
    await report({goal: 'R18 error', phase: 'failed', error: String(error)});
    return 'failed';
  }
}
function AcceptanceApp() {
  const [status, setStatus] = useState('Running R18…');
  useEffect(() => {
    let mounted = true;
    acceptanceResult ??= runAndReport();
    acceptanceResult.then(result => { if (mounted) setStatus(result); });
    return () => { mounted = false; };
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <MotionProvider>
            <DialogProvider>
              <NavHost initial={{ name: 'BackgroundDisplay' }} render={() => <><BackgroundDisplayScreen /><Text>{status}</Text></>} />
            </DialogProvider>
          </MotionProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

AppRegistry.registerComponent('DshPocket', () => AcceptanceApp);
