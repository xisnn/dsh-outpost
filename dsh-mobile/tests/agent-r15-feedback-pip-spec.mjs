import assert from 'node:assert/strict';
import test from 'node:test';
import { clampPipRect, defaultPipRect, dragPip, resizePip } from '../src/core/agentPip.ts';
import { mergeTouchFeedbackEvents, normalizeTouchFeedbackEvent, touchFeedbackForDisplay, TOUCH_FEEDBACK_TTL_MS } from '../src/core/touchFeedback.ts';
import { shouldPerformHaptic, HAPTIC_STORAGE_KEY } from '../src/design/hapticPolicy.ts';

const viewport = { width: 390, height: 844, top: 48, bottom: 120 };
const initial = { x: 240, y: 70, width: 118, height: 252.52 };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < .001, actual + ' != ' + expected);

test('bottom-left resize pins top-right and preserves display ratio', () => {
  const result = resizePip(initial, 'bottomLeft', -42, 0, 2.14, viewport);
  near(result.rect.x + result.rect.width, initial.x + initial.width);
  near(result.rect.y, initial.y);
  near(result.rect.height / result.rect.width, 2.14);
  const smaller = resizePip(result.rect, 'bottomLeft', 42, 0, 2.14, viewport);
  near(smaller.rect.width, initial.width);
});

test('top-right resize pins bottom-left and reports width clamp', () => {
  const start = { ...initial, y: 160 };
  const result = resizePip(start, 'topRight', 30, -30, 2.14, viewport);
  near(result.rect.x, start.x);
  near(result.rect.y + result.rect.height, start.y + start.height);
  near(result.rect.height / result.rect.width, 2.14);
  const limited = resizePip(initial, 'topRight', 900, 0, 2.14, viewport);
  assert.equal(limited.limited, true);
  assert.ok(limited.rect.width <= viewport.width * .76 + .001);
  const clamped = resizePip(initial, 'topRight', 80, -30, 2.14, viewport);
  assert.equal(clamped.rect.y, viewport.top);
});

test('minimum width and viewport clamp prevent off-screen rectangles', () => {
  const small = resizePip(initial, 'bottomLeft', 500, 0, 2.14, viewport);
  assert.equal(small.rect.width, 96);
  const moved = dragPip(initial, -900, 900, viewport);
  assert.equal(moved.x, 0);
  assert.equal(moved.y + moved.height, viewport.height - viewport.bottom);
  const fallback = defaultPipRect({ cardWidth: 118, viewportWidth: 118, viewportHeight: 252.52 }, viewport);
  assert.equal(fallback.x + fallback.width, viewport.width - 12);
  assert.deepEqual(clampPipRect({ ...initial, y: -200 }, viewport).y, viewport.top);
});

test('telemetry normalizes, deduplicates, isolates displays and expires', () => {
  const event = normalizeTouchFeedbackEvent({ id: '1', kind: 'drag', displayId: 4, x: .5, y: .25, toX: .6, toY: .8, timestamp: 100, label: 'drag' });
  assert.ok(event);
  assert.equal(normalizeTouchFeedbackEvent({ ...event, x: 4 }), null);
  const merged = mergeTouchFeedbackEvents([], [event, event], 150);
  assert.equal(merged.length, 1);
  assert.equal(touchFeedbackForDisplay(merged, 5, 150).length, 0);
  assert.equal(mergeTouchFeedbackEvents(merged, [], 100 + TOUCH_FEEDBACK_TTL_MS).length, 0);
});

test('haptic switch defaults enabled and is independent from reduced motion', () => {
  assert.equal(HAPTIC_STORAGE_KEY, 'rurea.interactionHaptics.v1');
  assert.equal(shouldPerformHaptic(true, 'confirm', 'android'), true);
  assert.equal(shouldPerformHaptic(false, 'confirm', 'android'), false);
  assert.equal(shouldPerformHaptic(true, false, 'android'), false);
  assert.equal(shouldPerformHaptic(true, 'tap', 'ios'), false);
});
