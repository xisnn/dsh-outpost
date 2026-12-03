import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { action } from './acceptance/r19-stub-server.mjs';
const read = file => readFileSync(new URL('../'+file, import.meta.url),'utf8');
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
test('queued message actions and native bridge expose steer, recall, and status', () => {
  const chat = read('src/screens/AgentButlerScreen.tsx'); assert.match(chat,/agentClient.promoteQueuedToSteer/); assert.match(chat,/agentClient.withdrawThreadSteer/);
  assert.match(read('src/components/AgentThreadMessageRow.tsx'),/当前任务已结束，已排到下一件/);
  const module = read('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt'); assert.match(module,/fun steer\(/); assert.match(module,/fun withdrawSteer\(/);
});

test('run setup and cleanup faults still hand the worker to the next queued run', () => {
  const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  const body = runtime.slice(runtime.indexOf('val stopSummary ='), runtime.indexOf('fun decide('));
  assert.match(body, /try \{\s+if \(scheduled != null\) \{[\s\S]*targetSessionId =[\s\S]*thread\.priorMessagesIn[\s\S]*attachmentStore\.buildModelPayload/);
  assert.match(body, /finally \{\s+var writtenScheduleSummary:[^\n]+\s+try \{[\s\S]*BackgroundAudioController\.restoreAll[\s\S]*thread\.appendToSession[\s\S]*catch \(failure: Exception\)[\s\S]*active = false[\s\S]*steerInbox\.nextQueued/);
});
