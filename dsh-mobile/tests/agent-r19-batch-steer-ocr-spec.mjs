import assert from 'node:assert/strict';
import test from 'node:test';
import { action } from './acceptance/r19-stub-server.mjs';
const screen = {role:'tool',content:JSON.stringify({elements:[{id:'n9',text:'Next'},{id:'n2',text:'Pay'}]})};
test('fixture batches use observed IDs, conditions and a distinct final step', () => {
  const plan = goal => action([{role:'user',content:goal},screen]).args.steps;
  assert.deepEqual(plan('R19 payment').map(s => s.arguments?.element),[undefined,'n2','n9']);
  assert.equal(plan('R19 batch')[0].expect,'Loaded'); assert.equal(plan('R19 batch')[1].wait_stable,true);
});
test('latest user direction supersedes prior tool results and queued history', () => {
  assert.equal(action([{role:'user',content:'R19 steer'},screen,{role:'user',content:'R19 adjust'}]),'Adjusted task finished');
  assert.equal(action([{role:'user',content:'R19 queued'}]),'Queued task finished');
});
