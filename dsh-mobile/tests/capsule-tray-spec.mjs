import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {mergeCapsuleAttachments} from '../src/core/capsuleDraft.ts';
import {receipt} from './acceptance/r239-model.mjs';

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
  assert.match(controller, /launchCloud\(service, text, attachments.toString\(\), steerId, threadId = runtime\.threadId\)/);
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
