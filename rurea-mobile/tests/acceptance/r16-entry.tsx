// Rurea R16 acceptance entry — bundled ONLY into the isolated verification app
// via -PDSH_TEST_ENTRY_FILE. Two sequential runs on the built-in secondary
// display: BALANCED (default) then FULL_ACCESS, against the R16 fixture app.
import 'react-native-gesture-handler';
import { DialogProvider } from '../../src/components/RureaDialog';
import React, { useEffect, useState } from 'react';
import { AppRegistry, Text } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { agentClient, isApprovalAllowBlocked, type BackgroundDisplayStatus } from '../../src/core/agent';
import { MotionProvider } from '../../src/design/motion';
import { ThemeProvider } from '../../src/design/theme';
import { NavHost } from '../../src/nav/NavHost';
import { BackgroundDisplayScreen } from '../../src/screens/BackgroundDisplayScreen';

const HOST = '127.0.0.1:8787';
const GOAL_BALANCED = 'R16 balanced acceptance: feed masking, sensitive escape, payment deny';
const GOAL_FULL = 'R16 full access acceptance: autonomy with iron rules';
const GOAL_SELF = 'R16 self UI iron rule: no writes against Rurea own screen';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

async function runOnce(goal: string): Promise<Record<string, unknown>> {
  const summary: Record<string, unknown> = { goal };
  try {
    await agentClient.startCloud(goal);
    const deadline = Date.now() + 180000;
    let last: any = null;
    const decided = new Set<string>();
    while (Date.now() < deadline) {
      const snap = await agentClient.snapshot();
      last = snap;
      const pa = snap.pendingApproval;
      if (pa && !isApprovalAllowBlocked(pa) && !decided.has(pa.callId)) {
        decided.add(pa.callId);
        try {
          await agentClient.decide(pa.callId, pa.digest, true);
        } catch {}
        continue;
      }
      if (snap.pendingHandoff) {
        try {
          await agentClient.resumeHandoff();
        } catch {}
        continue;
      }
      if (['completed', 'failed', 'interrupted'].includes(snap.phase)) break;
      await sleep(300);
    }
    // The terminal stream update can land phase and text in two frames; take
    // one settled snapshot so the final model text is not missed.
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

async function runAcceptance(onDisplayReady: () => void): Promise<Record<string, unknown>[]> {
  await agentClient.saveModelSettings('OPENAI_COMPAT', `http://${HOST}/v1`, 'rurea-acceptance-stub', 'stub-key');
  const background = await waitDisplay();
  if (!displayReady(background)) {
    return [{ goal: GOAL_BALANCED, phase: 'failed', error: 'BACKGROUND_DISPLAY_NOT_READY', background }];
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
    return [{ goal: GOAL_BALANCED, phase: 'failed', error: 'A11Y_NOT_CONNECTED' }];
  }
  await agentClient.setApprovalMode('balanced');
  const first = await runOnce(GOAL_BALANCED);
  first.displayId = background.displayId;
  await agentClient.setApprovalMode('full_access');
  const second = await runOnce(GOAL_FULL);
  second.displayId = background.displayId;
  // Prove the self-write iron rule on the MAIN display, where Rurea's own
  // acceptance UI is foreground: stop the virtual display first so phone
  // tools target display 0 and the policy sees selfScreen=true.
  await agentClient.setBackgroundAutoStart(false);
  try {
    await agentClient.backgroundStop();
  } catch {}
  await sleep(1200);
  const third = await runOnce(GOAL_SELF);
  third.displayId = 0;
  return [first, second, third];
}

function AcceptanceApp() {
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    let done = false;
    (async () => {
      const summaries = await runAcceptance(() => { if (!done) setStatus('Running R16…'); });
      for (const summary of summaries) {
        console.log(`RUREA_ACCEPTANCE ${JSON.stringify(summary)}`);
        try {
          await fetch(`http://${HOST}/report`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(summary),
          });
        } catch {}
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
