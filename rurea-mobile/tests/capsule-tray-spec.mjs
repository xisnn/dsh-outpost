import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {mergeCapsuleAttachments} from '../src/core/capsuleDraft.ts';
import {receipt} from './acceptance/r239-model.mjs';
import {componentHarness} from './support/component-harness.mjs';

test('phone access panel preserves floating capsule toggle and drops deprecated arc quick dial', async () => {
  let capsuleEnabled = false;
  const bridge = {getAppAccess: async () => JSON.stringify({apps: [], floatingCapsule: false, capsuleArc: {enabled: true, slots: ['CAPTURE', 'VOICE', 'MINI_APPS', 'TASK']}}),
    setFloatingCapsule: async value => { capsuleEnabled = value; return true; }};
  const nativeUi = {NativeModules: {OutpostAgent: bridge}, Pressable: 'Pressable', Switch: 'Switch', Text: 'Text', View: 'View',
    StyleSheet: {create: styles => styles, hairlineWidth: 1}, Platform: {OS: 'android', select: values => values.android},
    Animated: {
      Value: class { constructor(value = 0) { this._value = value; } setValue(value) { this._value = value; } interpolate() { return 0; } },
      View: 'Animated.View',
      timing: () => ({start: cb => cb?.({finished: true}), stop: () => undefined}),
      sequence: () => ({start: cb => cb?.({finished: true}), stop: () => undefined}),
      delay: () => 0,
    }};
  const panel = componentHarness('components/AppAccessPanel.tsx', 'AppAccessPanel', {section: 'phone'}, {'react-native': nativeUi});
  panel.effects.forEach(effect => effect());
  await new Promise(resolve => setImmediate(resolve));
  panel.render();
  assert.equal(panel.button('弧形快捷盘'), undefined);
  assert.doesNotMatch(panel.text(), /弧形快捷盘/);
  panel.button('全局悬浮胶囊').props.onValueChange(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(capsuleEnabled, true);
});

const native = name => readFileSync(new URL('../android/app/src/main/java/com/dshpocket/agent/'+name+'.kt', import.meta.url), 'utf8');
test('draft intake keeps each image, originating app and summary in order through deletion and retry', () => {
  const items = ['garden', 'moon'].map((page, i) => ({id: page, kind:'image', uri:'file:///'+i, screenSourcePackage:'app.'+i, screenSummary:page}));
  const initial = [{id:'existing'}];
  const merged = mergeCapsuleAttachments(initial, items);
  assert.deepEqual(mergeCapsuleAttachments(merged, items), [initial[0], ...items]);
  assert.deepEqual(merged.filter(item => item.id !== 'garden'), [initial[0], items[1]]);
});
test('background action uses the same attachment batch as the draft and waits for runtime acceptance', () => {
  const controller = native('FloatingCapsuleController');
  assert.match(controller, /stageAttachments\(items.toString\(\), batch\)/);
  assert.match(controller, /"tray_draft", text, attachments, runtime\.threadId, ::complete/);
  assert.match(controller, /launchCloud\(service, text, attachments.toString\(\), threadId = runtime\.threadId\)/);
  assert.match(controller, /if \(accepted\) batch.forEach\(tray::remove\)/);
  assert.match(native('AgentAttachmentStore'), /screenSummary = screen\?\.summary/);
});
test('loopback receipt distinguishes two ordered JPEG payloads and retains their summaries and instruction', () => {
  const image = n => ({type:'image_url', image_url:{url:'data:image/jpeg;base64,'+Buffer.from([255,216,n,255,217]).toString('base64')}});
  const result = receipt([{role:'user',content:[{type:'text',text:'总结要点\nGarden journal\nMoon atlas'}, image(1), image(2)]}]);
  assert.equal(result.text, '总结要点\nGarden journal\nMoon atlas');
  assert.equal(result.jpegHashes.length, 2);
  assert.notEqual(...result.jpegHashes);
});
