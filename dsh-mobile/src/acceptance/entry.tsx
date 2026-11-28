// Rurea B1 acceptance entry — bundled ONLY into the isolated verification app
// via -PDSH_TEST_ENTRY_FILE (compile-time isolation; never the production entry).
// Drives a real agent run against a loopback model on the built-in or Shizuku
// secondary display, auto-approves non-blocked phone actions, and reports the
// per-tool execution results so gesture EXECUTION (not just decision logic) is
// verified in a normal process where the accessibility service is bound.
import 'react-native-gesture-handler';
import React, { useEffect, useState } from 'react';
import { AppRegistry, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { agentClient, isApprovalAllowBlocked, type BackgroundDisplayStatus } from '../core/agent';
import { MotionProvider } from '../design/motion';
import { ThemeProvider } from '../design/theme';
import { NavHost } from '../nav/NavHost';
import { BackgroundDisplayScreen } from '../screens/BackgroundDisplayScreen';

const HOST = '127.0.0.1:8787'; // loopback (agent allows HTTP only here); use `adb reverse tcp:8787 tcp:8787` to forward to the host stub
const GOAL = 'Rurea acceptance: open contacts, read screen, type, tap, scroll, home';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

function displayReady(status: BackgroundDisplayStatus) {
  return status.connected && status.permissionGranted && status.displayId > 0 && status.frameAvailable;
}

async function runAcceptance(onDisplayReady: () => void): Promise<Record<string, unknown>> {
  const summary: Record<string, unknown> = { goal: GOAL };
  try {
    await agentClient.saveModelSettings(
      'OPENAI_COMPAT',
      `http://${HOST}/v1`,
      'rurea-acceptance-stub',
      'stub-key',
    );
    const background = await waitDisplay();
    summary.displayId = background.displayId;
    summary.background = background;
    if (!displayReady(background)) {
      summary.phase = 'failed';
      summary.error = 'BACKGROUND_DISPLAY_NOT_READY';
      return summary;
    }
    onDisplayReady();
    // Phone tools register only when PhoneBridge.isConnected() (a11y service
    // instance bound). Wait for the async bind before starting the Run, else
    // the registry omits phone_* and every call returns "unknown tool".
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
    summary.accessibilityConnected = connected;
    if (!connected) {
      summary.phase = 'failed';
      summary.error = 'A11Y_NOT_CONNECTED';
      return summary;
    }
    await agentClient.startCloud(GOAL);
    const deadline = Date.now() + 90000;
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
        } catch {
          // NO_PENDING_APPROVAL / digest race: already decided or moved on; keep polling.
        }
        continue;
      }
      if (snap.pendingHandoff) {
        // Non-sensitive acceptance targets; resume to keep the run moving.
        try {
          await agentClient.resumeHandoff();
        } catch {}
        continue;
      }
      if (['completed', 'failed', 'interrupted'].includes(snap.phase)) break;
      await sleep(300);
    }
    summary.phase = last?.phase ?? 'timeout';
    summary.error = last?.error ?? null;
    summary.text = last?.text ?? null;
    summary.displayIdLive = last?.backgroundDisplayId ?? null;
    summary.events = (last?.events ?? []).map((e: any) => ({
      tool: e.toolName,
      status: e.status,
      detail: (e.detail ?? '').slice(0, 200),
    }));
  } catch (e: any) {
    summary.phase = 'failed';
    summary.error = String(e?.message ?? e);
  }
  return summary;
}

function AcceptanceApp() {
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    let done = false;
    (async () => {
      const summary = await runAcceptance(() => { if (!done) setStatus('Running B2…'); });
      const line = `RUREA_ACCEPTANCE ${JSON.stringify(summary)}`;
      console.log(line);
      try {
        await fetch(`http://${HOST}/report`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(summary),
        });
      } catch {}
      if (!done) setStatus(`${summary.phase} · display ${summary.displayId}`);
    })();
    return () => {
      done = true;
    };
  }, []);
  if (status === null) {
    return (
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <ThemeProvider>
            <MotionProvider>
              <NavHost initial={{ name: 'BackgroundDisplay' }} render={() => <BackgroundDisplayScreen />} />
            </MotionProvider>
          </ThemeProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    );
  }
  return (
    <View style={{ flex: 1, padding: 24, backgroundColor: '#0b1f3a' }}>
      <Text style={{ color: '#d4af37', fontSize: 18 }}>Rurea acceptance</Text>
      <Text style={{ color: '#fff', marginTop: 12 }}>{status}</Text>
    </View>
  );
}

AppRegistry.registerComponent('DshPocket', () => AcceptanceApp);
