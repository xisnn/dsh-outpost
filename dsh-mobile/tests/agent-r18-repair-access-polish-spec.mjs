import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { framePipAspectRatio, resizePip } from '../src/core/agentPip.ts';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const android = file => read(`android/app/src/main/java/com/dshpocket/agent/${file}.kt`);
const core = file => read(`android/agent-core/src/main/kotlin/com/dshpocket/agent/core/${file}.kt`);

test('R18 AIDL stays compatible and shell host is package constrained', () => {
  const aidl = read('android/app/src/main/aidl/com/dshpocket/agent/background/IBackgroundDisplayService.aidl');
  assert.match(aidl, /String moveTaskToDisplay\(int taskId, int targetDisplayId\) = 14;/);
  assert.match(aidl, /String ensureAccessibilityEnabled\(String componentName\) = 15;/);
  assert.match(aidl, /String restartAccessibility\(String componentName, long gapMs\) = 16;/);
  const service = android('background/BackgroundDisplayUserService');
  assert.match(service, /component must belong to Rurea/);
  assert.match(service, /ENABLED_ACCESSIBILITY_SERVICES/);
  assert.match(service, /BuildConfig.APPLICATION_ID/);
  assert.match(service, /ComponentName.unflattenFromString\(componentName\) != expected/);
  assert.doesNotMatch(service, /Settings\.Secure\.put|"settings", "put"|"pm", "grant"/);
  assert.doesNotMatch(read('android/app/src/main/AndroidManifest.xml'), /WRITE_SECURE_SETTINGS/);
});

test('R18 consent, application block and escape paths are wired', () => {
  const repair = core('AccessibilityRepairPolicy');
  assert.match(repair, /!consent \|\| !helperOnline/);
  const access = core('AppAccessPolicy');
  assert.match(access, /toolName == "phone_key" && key in setOf\("back", "home"\)/);
  assert.match(core('ActionSafetyPolicy'), /PAYMENT_HARD_DENIED[\s\S]*APP_BLOCKED/);
  assert.match(android('AgentRuntime'), /AgentSettingsStore\(app\)\.accessibilityRepairEnabled\(\)/);
  assert.match(android('PhoneTools'), /AppAccessPolicy\.blockedMessage/);
  assert.match(android('AgentModule'), /getInstalledApplications/);
  assert.match(read('src/components/AppAccessPanel.tsx'), /已禁用/);
});

test('R18 mute ledger, scroll fallback and landscape preview are wired', () => {
  assert.match(core('AudioMuteLedger'), /if \(pkg in modes\) return false/);
  assert.match(android('AgentRuntime'), /BackgroundAudioController\.restoreAll\(app\)/);
  assert.match(android('AgentRuntime'), /BackgroundAudioController\.restore\(app, it\)/);
  assert.match(android('OutpostAccessibilityService'), /ScrollFallbackPolicy\.shouldFallback/);
  assert.equal(framePipAspectRatio(1200, 800), 2 / 3);
  assert.equal(framePipAspectRatio(800, 1200), 1.5);
  for (const corner of ['bottomLeft', 'topRight']) {
    const resized = resizePip({ x: 70, y: 80, width: 200, height: 100 }, corner, 12, 0, 0.5,
      { width: 400, height: 800, top: 0, bottom: 12 });
    assert.equal(resized.rect.height / resized.rect.width, 0.5);
  }
  assert.match(read('src/screens/BackgroundDisplayScreen.tsx'), /setFrameAspect\(source.width \/ source.height\)/);
});
