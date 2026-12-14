import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settingsPage, settingsHealth } from '../src/core/settingsHealth.ts';

const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const native = 'android/app/src/main/java/com/dshpocket/agent/';
test('personality and battery settings are reachable from the settings home', () => {
  assert.equal(settingsPage('persona'), 'persona');
  assert.equal(settingsHealth(true, true, true, false).ready, false);
  assert.equal(settingsHealth(true, true, true, true).ready, true);
  assert.match(read('src/screens/AgentSettingsSubpages.tsx'), /<SoulPersonaEditor/);
});
test('editor has the same Unicode budget as the native store and an explicit save', () => {
  const editor = read('src/components/SoulPersonaEditor.tsx');
  assert.match(editor, /Array\.from\(text\)\.length/);
  assert.match(editor, /saveSoulPersona\(draft\.enabled, text\)/);
  assert.match(editor, /chooseSoulDocument\(null\)/);
  assert.match(editor, /chooseSoulDocument\(text\)/);
});
test('foreground service binds the stop button and power lease to a specific run', () => {
  const service = read(native + 'AgentService.kt');
  // 前台通知标题取当前显示名（自定义名或品牌默认名），默认回落 Rurea。
  // R26.3 起该读取器是 internal：系统顶部悬浮状态胶囊与前台通知共用同一个名字。
  assert.match(service, /setContentTitle\(displayName\(this\)\)/);
  assert.match(service, /internal fun displayName\(context: Context\): String/);
  assert.match(service, /\?: "Rurea"/);
  assert.match(service, /stopById\(intended\)/);
  assert.match(service, /acquire\(BackgroundKeepAlivePolicy.WAKE_TIMEOUT_MS\)/);
  assert.match(service, /IMPORTANCE_HIGH/);
  assert.match(read(native + 'AgentRuntime.kt'), /if \(id != null\) it\.stopNotificationRun\(id\)/);
});

test('picker teardown retires the activity listener and handles a late worker submission', () => {
  const documents = read(native + 'PersonaDocuments.kt');
  assert.match(documents, /removeActivityEventListener\(this\)/);
  assert.match(documents, /RejectedExecutionException[\s\S]*promise.reject/);
  assert.match(read(native + 'AgentModule.kt'), /personaDocuments\.close\(\)/i);
});

test('native service registration, lease renewal and approvals use the active run set', () => {
  const runtime = read(native + 'AgentRuntime.kt');
  const service = read(native + 'AgentService.kt');
  assert.match(runtime, /hasServiceRuns\(\).*lanes\.values\.any \{ it\.active \}/);
  assert.match(service, /manager\.notify\(id, ATTENTION_ID/);
  assert.match(service, /BackgroundKeepAlivePolicy\.renewLease\(ids == powerRuns, ids\.isNotEmpty\(\), wakeLock\?\.isHeld == true, now - renewedAt\)/);
  assert.match(runtime, /modelForThread\(\)\.second[\s\S]*buildManualCompactionRequest/);
  assert.match(service, /stopSelfResult\(latestStart\)/);
  assert.match(service, /override fun run\(\) \{\s*if \(!runtime\.hasServiceRuns\(\)\) \{[\s\S]*?return\s*\}\s*setPowerRuns/);
  assert.match(service, /stopForeground\(STOP_FOREGROUND_REMOVE\)\s*manager\.cancel\(NOTIFICATION_ID\)/);
});
