import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { appendVoiceTranscript, releaseVoiceHold, voiceHoldZone } from '../src/core/voiceHold.ts';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const native = name => source('android/app/src/main/java/com/dshpocket/agent/' + name + '.kt');
const core = name => source('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/' + name + '.kt');

test('voice zones transition in either direction and release selects exactly one action', () => {
  const zones = [700, 645, 644, 565, 564, 650, 715].map(y => voiceHoldZone(700, y));
  assert.deepEqual(zones, ['listening', 'listening', 'release_to_send', 'release_to_send', 'release_to_cancel', 'listening', 'listening']);
  assert.deepEqual(zones.map(releaseVoiceHold), ['fill_draft', 'fill_draft', 'send', 'send', 'cancel', 'fill_draft', 'fill_draft']);
  assert.equal(releaseVoiceHold('idle'), 'cancel');
});

test('transcripts append to the current draft, preserve blank transcription, and respect Unicode boundaries', () => {
  assert.equal(appendVoiceTranscript('keep', '  going  ', 100), 'keep going');
  assert.equal(appendVoiceTranscript('keep\n', 'going', 100), 'keep\ngoing');
  assert.equal(appendVoiceTranscript('keep', '  ', 100), 'keep');
  assert.equal(appendVoiceTranscript('', '试读', 1), '试');
  assert.equal(appendVoiceTranscript('A', '🌱B', 3), 'A ');
});

test('capsule uses accessibility overlay visibility, tap discrimination and fail-closed capture', () => {
  assert.match(native('AccessibilityOverlayUi'), /TYPE_ACCESSIBILITY_OVERLAY/);
  assert.match(core('FloatingCapsulePolicy'), /state\.enabled && !state\.locked/);
  assert.match(core('FloatingCapsulePolicy'), /MIN_DOUBLE_TAP_MS\.\.DOUBLE_TAP_MS -> CapsuleTap\.CAPTURE/);
  const capsule = native('FloatingCapsuleController');
  assert.match(capsule, /PhoneBridge\.isSensitivePackage\(pkg\).*AppCatalog\.isPaymentRestricted/);
  assert.match(capsule, /blockedPackages\(\).*protectedPackage\(pkg\)/);
  assert.match(capsule, /screen\.sensitive \|\| screen\.locked/);
  assert.match(capsule, /screen\.forbidsPixels\(\)[\s\S]*captureCapsuleWindow\(screen\.windowId\)/);
  assert.match(core('CaptureTray'), /allowsDynamicPixels/);
  assert.match(capsule, /after\.packageName == pkg && after\.windowId == screen\.windowId/);
  assert.doesNotMatch(capsule, /fingerprintOf\(after\) == OutpostAccessibilityService\.fingerprintOf\(screen\)/);
  assert.match(capsule, /summary\.ifBlank/);
  assert.match(capsule, /tray\.add\(pkg, label, capture\.summary, capture\.jpeg, capture\.origin\)/);
});

test('capsule attachment stays private while staged and is rechecked before model use', () => {
  assert.match(native('AgentAttachmentStore'), /screenSourcePackage = screen\?\.source/);
  assert.match(native('AgentAttachmentStore'), /if \(publishToWorkspace && screenSourcePackage == null\) workspaceCopies\.upload/);
  assert.match(native('AgentAttachmentStore'), /require\(att\.screenSourcePackage !in AgentSettingsStore\(app\)\.blockedPackages\(\)\)/);
  assert.match(source('src/screens/useAgentButlerIntake.ts'), /mergeCapsuleAttachments\(liveComposerRef\.current\.files, next\.attachments\)/);
});

test('voice uses partial Android recognition and the foreground queue', () => {
  assert.match(native('CallRecognizer'), /EXTRA_PARTIAL_RESULTS, true/);
  assert.match(native('VoiceInputModule'), /onHostPause\(\) = reset\(\)/);
  const ui = source('src/components/VoiceHoldButton.tsx');
  assert.match(ui, /PermissionsAndroid\.request/);
  assert.match(ui, /if \(!feedbackVisible \|\| reduceMotion\)/);
  assert.match(ui, /releaseVoiceHold\(current\.zone\)/);
  assert.match(source('src/screens/useAgentButlerActions.ts'), /if \(sendNow\) submitGoal\(merged, true, stagedAttachments\)/);
});

test('demonstration attaches a visible bar first, records filtered semantics and fences task execution', () => {
  const recorder = native('TeachRureaSession');
  assert.match(recorder, /windows\.addView\(bar[\s\S]*recording = Recording/);
  assert.match(recorder, /!active\.bar\.isAttachedToWindow/);
  assert.match(recorder, /event\.isPassword[\s\S]*blockedPackages\(\)/);
  assert.match(recorder, /source\?\.isPassword/);
  assert.doesNotMatch(recorder, /event\.(text|beforeText)|captureScreenshot|takeScreenshot/);
  assert.match(core('DemonstrationRecorder'), /sameTarget[\s\S]*mergeWindow/);
  assert.match(native('AgentRuntime'), /if \(demonstrationActive\) null else steerInbox\.nextQueued\(\)/);
});

test('only review saves a demonstrated skill and save or discard clears transient state', () => {
  const recorder = native('TeachRureaSession');
  assert.match(recorder, /DemonstrationDraftBuilder\.edit[\s\S]*saveDemonstratedSkill\(draft\)[\s\S]*review = null/);
  assert.match(recorder, /fun discard\(\) \{\s*review = null[\s\S]*recorder\.clear\(\)/);
  assert.match(native('AgentRuntime'), /source = draft\.source/);
  const store = native('AgentSkillStore');
  assert.match(store, /put\("source", row\.optString\("source"\)\.takeIf \{ it in ALLOWED_SOURCES \}\)/);
  assert.match(store, /ALLOWED_SOURCES = setOf\([^)]*"demonstrated"/);
  const sheet = source('src/components/TeachRureaSheet.tsx');
  assert.match(sheet, /删除步骤/);
  assert.match(sheet, /确认收下/);
  assert.match(sheet, /放弃草稿/);
});
