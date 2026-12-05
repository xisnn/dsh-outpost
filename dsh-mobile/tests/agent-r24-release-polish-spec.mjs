import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  HAPTIC_INTENSITY_STORAGE_KEY,
  HAPTIC_STORAGE_KEY,
  normalizeHapticIntensity,
  shouldPerformHaptic,
} from '../src/design/hapticPolicy.ts';
import { parsePowerShellFile } from './support/powershell.mjs';
import { componentHarness } from './support/component-harness.mjs';

const mobileDir = path.resolve(import.meta.dirname, '..');
const repoDir = path.resolve(mobileDir, '..');
const readRepo = (rel) => fs.readFileSync(path.join(repoDir, rel), 'utf8');

test('haptic intensity policy normalizes valid levels and falls back to standard', () => {
  assert.equal(HAPTIC_STORAGE_KEY, 'rurea.interactionHaptics.v1');
  assert.equal(HAPTIC_INTENSITY_STORAGE_KEY, 'rurea.interactionHapticsIntensity.v1');
  assert.equal(normalizeHapticIntensity('gentle'), 'gentle');
  assert.equal(normalizeHapticIntensity('STANDARD'), 'standard');
  assert.equal(normalizeHapticIntensity(' crisp '), 'crisp');
  assert.equal(normalizeHapticIntensity(''), 'standard');
  assert.equal(normalizeHapticIntensity('invalid'), 'standard');
  assert.equal(normalizeHapticIntensity(null), 'standard');
  assert.equal(shouldPerformHaptic(true, 'confirm', 'android'), true);
  assert.equal(shouldPerformHaptic(false, 'confirm', 'android'), false);
});

test('single-message deletion button renders on user and assistant rows and passes exact index/message', () => {
  const deleted = [];
  const thread = [
    { role: 'user', text: '测试第一条', at: 1001 },
    { role: 'assistant', text: '测试回复', at: 1002 },
    {
      role: 'assistant',
      text: '',
      at: 1003,
      deliverables: [{ kind: 'docx', name: 'report.docx', relativePath: 'report.docx', sizeBytes: 128 }],
    },
  ];
  const styles = new Proxy({}, { get: () => ({}) });
  const stubs = {
    './AgentDeliverableCard': { AgentDeliverableList: () => null },
    './AgentMessageAttachments': { AgentMessageAttachments: () => null },
    './MarkdownView': { MarkdownView: () => null },
    './clipboard': { copyTextToClipboard: () => true },
    '../rurea/assets/rurea-avatar.jpg': 1,
  };
  const h = componentHarness(
    'components/AgentThreadMessageRow.tsx',
    'AgentThreadHistory',
    {
      thread,
      styles,
      onSaveToMemory: () => {},
      onDeleteMessage: (index, message) => deleted.push({ index, role: message.role, at: message.at }),
    },
    stubs,
  );
  const deleteButtons = h.nodes().filter((node) => node.props?.accessibilityLabel === '删除这条消息');
  assert.equal(deleteButtons.length, 3);
  deleteButtons[0].props.onPress();
  deleteButtons[1].props.onPress();
  deleteButtons[2].props.onPress();
  assert.deepEqual(deleted, [
    { index: 0, role: 'user', at: 1001 },
    { index: 1, role: 'assistant', at: 1002 },
    { index: 2, role: 'assistant', at: 1003 },
  ]);

  const readOnly = componentHarness(
    'components/AgentThreadMessageRow.tsx',
    'AgentThreadHistory',
    { thread, styles },
    stubs,
  );
  assert.equal(
    readOnly.nodes().filter((node) => node.props?.accessibilityLabel === '删除这条消息').length,
    0,
  );
});

test('native and UI wiring enforces active-run/downgrade guards and haptic intensity controls', () => {
  const runtime = readRepo('dsh-mobile/android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  const threadStore = readRepo('dsh-mobile/android/app/src/main/java/com/dshpocket/agent/AgentThreadStore.kt');
  const moduleKt = readRepo('dsh-mobile/android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  const hapticKt = readRepo('dsh-mobile/android/app/src/main/java/com/dshpocket/agent/HapticFeedbackModule.kt');
  const butler = readRepo('dsh-mobile/src/screens/AgentButlerScreen.tsx');
  const settings = readRepo('dsh-mobile/src/screens/AgentSettingsScreen.tsx');

  assert.match(threadStore, /fun deleteMessage\(index: Int, role: String, at: Long\)/);
  assert.match(threadStore, /ThreadMessageDeletionPolicy\.plan\(/);
  assert.match(runtime, /fun deleteThreadMessage\(index: Int, role: String, at: Long\)[\s\S]{0,160}ensureSessionMutable\(\)/);
  assert.match(runtime, /fun deleteThreadMessage[\s\S]{0,900}finalText = null[\s\S]{0,120}resetVisualTelemetryLocked\(\)/);
  assert.match(moduleKt, /fun deleteThreadMessage\(index: Int, role: String, at: Double, sessionId: String, promise: Promise\)/);
  assert.match(butler, /onDeleteMessage=\{searchWindow \|\| downgradeBlocked \|\| running \? undefined : confirmDeleteMessage\}/);
  assert.match(butler, /deleteThreadMessage\(index, message\.role, message\.at, origin\)[\s\S]{0,160}Promise\.all\(\[refresh\(\), refreshSessions\(\)\]\)/);
  assert.match(hapticKt, /fun performWithIntensity\(rawKind: String, rawIntensity: String\?\)/);
  assert.match(settings, /accessibilityLabel="选择触感反馈强度"/);
  assert.match(settings, /accessibilityLabel="试震当前触感强度"/);
});

test('A4 release script, signing workflow, and dual-device docs stay aligned and valid', () => {
  const buildPs1Path = path.join(repoDir, 'build-signed-apk.ps1');
  const buildPs1 = readRepo('build-signed-apk.ps1');
  const parsed = parsePowerShellFile(buildPs1Path);
  if (parsed.status === 'missing') {
    assert.equal(Boolean(process.env.CI), false, 'CI must have PowerShell to validate build-signed-apk.ps1');
  } else {
    assert.equal(parsed.status, 'ok', parsed.detail ?? 'build-signed-apk.ps1 syntax invalid');
  }
  assert.match(buildPs1, /rurea-verify-/);
  assert.match(buildPs1, /com\.dshpocket/);
  assert.match(buildPs1, /Verified using v2 scheme \.\*: true/);
  assert.match(buildPs1, /ORG_GRADLE_PROJECT_DSH_STORE_PASSWORD/);

  const signingWf = readRepo('.github/workflows/signing-verify.yml');
  assert.match(signingWf, /actions\/checkout@v5/);
  assert.match(signingWf, /actions\/upload-artifact@v5/);
  assert.match(signingWf, /rurea-verify\.apk/);
  assert.match(signingWf, /NOT-FOR-RELEASE-rurea-verify-/);

  const releaseDoc = readRepo('docs/release-verification.md');
  assert.match(releaseDoc, /com\.dshpocket/);
  assert.match(releaseDoc, /com\.dshoutpost\.p1\.rurea/);
  assert.match(releaseDoc, /com\.dshoutpost\.p1\.p6next/);
  assert.match(releaseDoc, /rurea-dual-device-acceptance\.md/);

  const dualDoc = readRepo('docs/rurea-dual-device-acceptance.md');
  assert.match(dualDoc, /vivo/);
  assert.match(dualDoc, /小米/);
  assert.match(dualDoc, /单条消息清理/);
  assert.match(dualDoc, /触感反馈三档调节/);

  const knownIssues = readRepo('docs/known-issues.md');
  assert.match(knownIssues, /Rurea 当前平台边界与已知阻塞/);
});

test('notification and picker session changes use the same draft and attachment transfer', () => {
  const ui = readRepo('dsh-mobile/src/screens/AgentButlerScreen.tsx');
  const shared = ui.slice(ui.indexOf('const showSession ='), ui.indexOf('const refreshSessions ='));
  assert.match(shared, /composers\.current\.set\(selectedThread\.current, liveComposer\.current\)/);
  assert.match(shared, /liveComposer\.current = saved;\s*setDraft\(saved\.text/);
  assert.match(shared, /setStagedAttachments\(saved\.files/);
  assert.match(ui, /request !== sessionsReadId\.current\) return;[\s\S]{1,200}showSession\(next\)/);
});

test('manual compaction commits the originating snapshot before dropping messages', () => {
  const native = 'dsh-mobile/android/app/src/main/java/com/dshpocket/agent/';
  const runtime = readRepo(native + 'AgentRuntime.kt');
  const store = readRepo(native + 'AgentThreadStore.kt');
  assert.match(runtime, /val input = thread\.compactionContext\(threadId\)[\s\S]*?thread\.applyCompactionSummary\(\s*input = input,/);
  const commit = store.slice(store.indexOf('fun applyCompactionSummary'), store.indexOf('fun setPreferredProfile'));
  assert.match(commit, /it\.id == input\.sessionId[\s\S]*?target\.compactedSummary == input\.summary && target\.messages\.size == input\.messages\.size[\s\S]*?messageJson\(target\.messages\[i\]\)\.toString\(\) == messageJson\(input\.messages\[i\]\)\.toString\(\)[\s\S]*?"THREAD_CHANGED"[\s\S]*?target\.messages\.removeAt/);
});
