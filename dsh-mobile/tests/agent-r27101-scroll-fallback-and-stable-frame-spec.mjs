import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { componentHarness } from './support/component-harness.mjs';

import {
  completeStableFrame,
  createStableFrameBuffer,
  failStableFrame,
  receiveStableFrame,
  stableFrameUri,
} from '../src/core/stableFrameBuffer.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const displayedFrame = state => state.activeSlot === null ? null : state.slots[state.activeSlot];

test('stable frame buffer keeps the decoded frame visible until the newest frame loads', () => {
  let state = receiveStableFrame(createStableFrameBuffer(), 'first');
  assert.equal(displayedFrame(state), null);
  assert.equal(state.pendingSlot, 0);
  state = completeStableFrame(state, 0, 'first');
  assert.equal(displayedFrame(state), 'first');
  state = receiveStableFrame(state, 'second');
  assert.equal(displayedFrame(state), 'first');
  assert.equal(state.pendingSlot, 1);
  state = completeStableFrame(state, 1, 'second');
  assert.equal(displayedFrame(state), 'second');
  assert.equal(state.pendingSlot, null);
});

test('stable frame buffer drops stale queued frames and ignores stale load events', () => {
  let state = completeStableFrame(receiveStableFrame(createStableFrameBuffer(), 'first'), 0, 'first');
  state = receiveStableFrame(state, 'second');
  state = receiveStableFrame(state, 'third');
  state = receiveStableFrame(state, 'fourth');
  assert.equal(state.slots[state.pendingSlot], 'second');
  assert.equal(state.queuedFrame, 'fourth');
  assert.equal(displayedFrame(state), 'first');
  assert.equal(completeStableFrame(state, 0, 'fourth'), state);
  state = completeStableFrame(state, 1, 'second');
  assert.equal(displayedFrame(state), 'second');
  assert.equal(state.pendingSlot, 0);
  assert.equal(state.slots[0], 'fourth');
  assert.equal(state.queuedFrame, null);
  state = completeStableFrame(state, 0, 'fourth');
  assert.equal(displayedFrame(state), 'fourth');
});

test('failed frames and late error events never clear the stable frame', () => {
  let state = completeStableFrame(receiveStableFrame(createStableFrameBuffer(), 'first'), 0, 'first');
  state = receiveStableFrame(state, 'broken');
  state = receiveStableFrame(state, 'latest');
  assert.equal(failStableFrame(state, 0, 'latest'), state);
  state = failStableFrame(state, 1, 'broken');
  assert.equal(displayedFrame(state), 'first');
  assert.equal(state.slots[1], 'latest');
  state = failStableFrame(state, 1, 'latest');
  assert.equal(displayedFrame(state), 'first');
  assert.deepEqual(state.slots, ['first', null]);
  assert.equal(state.pendingSlot, null);
});

test('stable frame buffer accepts data URIs and detects JPEG and PNG base64', () => {
  assert.equal(stableFrameUri('/9j/2Q=='), 'data:image/jpeg;base64,/9j/2Q==');
  assert.equal(stableFrameUri('iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
  const dataUri = 'data:image/webp;base64,UklGRg==';
  assert.equal(stableFrameUri(dataUri), dataUri);
});

test('all three background previews share the double-buffered image with no fade', () => {
  const component = read('src/components/StableFrameImage.tsx');
  assert.match(component, /buffer\.slots\.map/);
  assert.match(component, /fadeDuration=\{0\}/);
  assert.match(component, /zIndex: buffer\.activeSlot === slot \? 1 : 0/);
  assert.match(component, /completeStableFrame\(bufferRef\.current, slot, value\)/);
  assert.match(component, /onLoadRef\.current\?\.\(event\)/);
  assert.match(component, /accessibilityLabel=\{buffer\.activeSlot === slot \? accessibilityLabel : undefined\}/);
  for (const file of [
    'src/components/AgentFloatingPip.tsx',
    'src/screens/BackgroundDisplayScreen.tsx',
    'src/components/BackgroundScreenFullscreenModal.tsx',
  ]) {
    const source = read(file);
    assert.match(source, /StableFrameImage/);
    assert.match(source, /<StableFrameImage\s+frame=\{frame\}/);
    assert.doesNotMatch(source, /data:image\/png;base64,\$\{frame\}/);
  }
  assert.match(read('android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayController.kt'),
    /frame\.compress\(Bitmap\.CompressFormat\.JPEG, 80, out\)/);
});

test('stable frame component promotes only decoded images and preserves dimensions callback', () => {
  const dimensions = [];
  const h = componentHarness('components/StableFrameImage.tsx', 'StableFrameImage', {
    frame: '/9j/first',
    accessibilityLabel: 'preview',
    onLoad: event => dimensions.push(event.nativeEvent.source.width),
  });
  const images = () => h.nodes().filter(node => node.type === 'Image');
  assert.equal(images().length, 1);
  assert.equal(images()[0].props.source.uri, 'data:image/jpeg;base64,/9j/first');
  assert.equal(images()[0].props.fadeDuration, 0);
  images()[0].props.onLoad({ nativeEvent: { source: { width: 1080, height: 2400 } } });
  h.render({ frame: 'second' });
  assert.equal(images().length, 2);
  assert.equal(images().filter(node => node.props.accessibilityLabel === 'preview').length, 1);
  images().find(node => node.props.source.uri.endsWith('second')).props.onLoad({
    nativeEvent: { source: { width: 1920, height: 1080 } },
  });
  h.render();
  assert.equal(images().find(node => node.props.accessibilityLabel === 'preview').props.source.uri,
    'data:image/png;base64,second');
  assert.deepEqual(dimensions, [1080, 1920]);
  images().find(node => node.props.accessibilityLabel === 'preview').props.onLoad({
    nativeEvent: { source: { width: 1, height: 1 } },
  });
  h.render();
  assert.deepEqual(dimensions, [1080, 1920]);
});

test('semantic scroll success is verified before real gesture fallback', () => {
  const source = read('android/app/src/main/java/com/dshpocket/agent/OutpostAccessibilityService.kt');
  const start = source.indexOf('    fun scroll(direction: String');
  const end = source.indexOf('    fun key(', start);
  const scroll = source.slice(start, end);
  const semantic = scroll.indexOf('scrollable.performAction(action)');
  const settle = scroll.indexOf('Thread.sleep(320L)', semantic);
  const fingerprint = scroll.indexOf('shouldFallbackAfterSemanticScroll', settle);
  const dispatch = scroll.indexOf('dispatchTouch(', fingerprint);
  const shell = scroll.indexOf('PhoneBridge.gesture(', dispatch);
  assert.ok(semantic >= 0 && settle > semantic && fingerprint > settle && dispatch > fingerprint && shell > dispatch);
  assert.match(scroll, /afterScreen\.windowId != beforeScreen\.windowId/);
  assert.match(scroll, /afterScreen\.packageName in AgentSettingsStore\(this\)\.blockedPackages\(\)/);
  assert.match(scroll, /afterScreen\.packageName == packageName/);
  assert.match(scroll, /if \(cancelRequested\) return "CANCELLED"/);
  assert.equal((scroll.match(/Thread\.sleep\(350L\)/g) || []).length, 2);
  const policy = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ScrollFallbackPolicy.kt');
  assert.match(policy, /fun shouldFallback\(result: String, sensitive: Boolean, password: Boolean, payment: Boolean\)/);
  assert.match(policy, /fun shouldFallbackAfterSemanticScroll\(beforeFingerprint: String\?, afterFingerprint: String\?, sensitive: Boolean, password: Boolean, payment: Boolean\)/);
  assert.match(read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/CollectionBudgetGuard.kt'), /UNCHANGED_SCROLL_LIMIT = 2/);
});
