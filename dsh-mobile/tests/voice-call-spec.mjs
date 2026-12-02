import assert from 'node:assert/strict';
import test from 'node:test';
import {callTime, callActive, callLabels, showsCallButton} from '../src/core/voiceCall.ts';

test('call action yields its place to pending text or attachments and stays scoped to supported composers', () => {
  for (const input of ['', '  ']) assert.equal(showsCallButton(true, input, 0, false), true);
  for (const args of [[true,'草稿',0,false],[true,'',1,false],[true,'',0,true],[false,'',0,false]]) {
    assert.equal(showsCallButton(...args), false);
  }
});

test('call duration uses elapsed seconds across minute boundaries', () => {
  assert.deepEqual([-1, 999, 59999, 60000, 300000, 6000000].map(callTime), ['00:00','00:00','00:59','01:00','05:00','100:00']);
});
test('only live states keep the collapsed call available', () => {
  assert.deepEqual(Object.keys(callLabels).filter(callActive), ['Connecting','Listening','Thinking','Speaking']);
});
