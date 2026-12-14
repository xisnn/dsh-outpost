import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const native = name => read('android/app/src/main/java/com/dshpocket/agent/' + name + '.kt');
const screen = read('src/rurea/SpeechSettingsScreen.tsx');
test('cloud selection requires the themed data notice and credentials use secure controls', () => {
  assert.ok(screen.includes("dialog('语音数据说明'")); assert.ok(screen.includes("text: '同意并启用', onPress: () => { void perform(() => api.select(id, true)"));
  assert.ok(screen.includes("field('key', 'API Key', true)")); assert.ok(screen.includes('secureTextEntry={secret}'));
  assert.doesNotMatch(screen, /AsyncStorage|Alert[.]alert|console[.]/); assert.ok(native('VoiceProfileStore').includes('cipher.encrypt(secret.toString())'));
});
test('all three entry points use the same recognition policy and private package', () => {
  assert.ok(native('VoiceInputModule').includes('VoiceRecognitionRouter(context)')); assert.ok(native('FloatingCapsuleController').includes('VoiceRecognition(service)'));
  assert.ok(native('VoiceCallController').includes('VoiceRecognitionRouter(app)')); assert.ok(native('SpeechPacks').includes('context.noBackupFilesDir'));
  const files = readdirSync(new URL('../android/app/src/main/assets/', import.meta.url), {recursive:true});
  assert.ok(files.every(path => !/(?:final[.]mdl|[.]onnx|[.]gguf|[.]tflite|libvosk[.]so|speech-pack.*[.]zip)$/i.test(path)));
});
test('system speech is reachable after a transport or playback failure', () => {
  assert.ok(native('ProfileCallVoice').includes('if (file == null) { failed()')); assert.ok(native('ProfileCallVoice').includes('system.speak(text)'));
  assert.ok(native('CloudSpeech').includes('followRedirects(false)')); assert.ok(native('CloudSpeech').includes('callTimeout(9'));
  assert.ok(read('src/rurea/RureaApp.tsx').includes("case 'DshClient'"));
});

test('remote pack manifests require TLS and expired speech installation requests release their reservation', () => {
  for (const name of ['SpeechPacks', 'AndroidLinuxSandbox']) {
    assert.match(native(name), /require\(uri\.scheme == "https" && [^\n]*uri\.userInfo == null\)/, name);
    assert.match(native(name), /instanceFollowRedirects = false/, name);
  }
  const settings = native('SpeechSettingsModule');
  assert.match(settings, /if \(closed\) \{ packs\.finishInstall\(\); p\.resolve\(false\)/);
  assert.match(settings, /RejectedExecutionException\) \{\s*packs\.finishInstall\(\); p\.resolve\(false\)/);
  assert.match(settings, /if \(closed \|\| picker != null\) \{ packs\.finishInstall\(\); p\.reject/);
  assert.match(settings, /invalidate\(\) \{ closed = true;[\s\S]*?worker\.shutdown\(\)/);
});
