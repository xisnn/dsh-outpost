import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { completeOnboardingStep, deferOnboardingStep, greeting, initialOnboardingState, migrateOnboarding, phoneOperationReady, recomputeOnboarding, steps, wizardResume, wizardStepAfter } from '../src/core/onboarding.ts';
import { settingsHealth, settingsPage } from '../src/core/settingsHealth.ts';
import { pipLight, softenEdge, springProgress, springRect } from '../src/core/pipPhysics.ts';
import { componentHarness } from './support/component-harness.mjs';

const source = name => fs.readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
test('first launch resumes saved steps, defer enters chat, returning users bypass model setup', () => {
  const fresh = initialOnboardingState();
  assert.equal(wizardResume(fresh), 'welcome');
  assert.deepEqual(steps.map(step => wizardStepAfter(completeOnboardingStep(fresh, step), step)), ['model', 'phone', 'done']);
  for (const step of steps) {
    const deferred = deferOnboardingStep(fresh, step);
    assert.equal(deferred[step], 'deferred');
    assert.equal(wizardResume(deferred), 'done');
  }
  const ready = recomputeOnboarding(fresh, { consent: true, modelVerified: true, phoneReady: true });
  assert.equal(wizardResume(ready), 'done');
  assert.equal(phoneOperationReady({ accessibilityConnected: true }, { builtinPaired: true }), true);
  assert.equal(phoneOperationReady({ accessibilityConnected: true }, {}), false);
  const legacy = migrateOnboarding('done', { consent: true, modelVerified: true, phoneReady: true, modelConfigured: true });
  assert.equal(wizardResume(legacy), 'done');
});
test('empty chat offers time-specific greetings and fills the draft', () => {
  assert.deepEqual([0,5,11,12,17,18,23].map(greeting), ['晚上好','早上好','早上好','下午好','下午好','晚上好','晚上好']);
  assert.ok(source('screens/AgentButlerScreen.tsx').includes('onSelectPrompt={setDraft}'));
});
test('health preserves missing and unknown states and gives the corresponding repair route', () => {
  for (const a of [true, false, null]) for (const b of [true, false, null]) for (const c of [true, false, null]) {
    for (const d of [true, false, null]) {
      const result = settingsHealth(a,b,c,d);
      assert.equal(result.ready, a === true && b === true && c === true && d === true);
      assert.deepEqual(result.items.map(i => i.ready), [a,b,c,d]);
      assert.deepEqual(result.items.map(i => i.page), ['model','phone','phone','phone']);
    }
  }
  assert.equal(settingsPage('__proto__'), undefined);
});
test('critical spring approaches each target monotonically and can restart from any frame', () => {
  assert.equal(springProgress(-1), 0);
  assert.equal(springProgress(0), 0);
  assert.equal(springProgress(Infinity), 1);
  const a = { x: 144, y: 80, width: 96, height: 48 };
  const b = { x: 0, y: 210, width: 232, height: 116 };
  let previous = a;
  for (const t of [.008,.016,.032,.1,.2,.4,.8,10]) {
    const rect = springRect(a,b,t);
    assert.ok(rect.x <= previous.x && rect.x >= b.x);
    assert.ok(rect.y >= previous.y && rect.y <= b.y);
    assert.equal(rect.height / rect.width, .5);
    assert.deepEqual(springRect(rect,a,0), rect);
    previous = rect;
  }
  assert.deepEqual(previous, b);
  assert.equal(softenEdge(100,100), 100);
  assert.ok(softenEdge(2000,100) <= 116 && softenEdge(-2000,0) >= -16);
});
test('approval and handoff both take priority over the running light', () => {
  assert.equal(pipLight(false,false,false), 'idle');
  assert.equal(pipLight(true,false,false), 'running');
  for (const running of [true,false]) {
    assert.equal(pipLight(running,true,false), 'attention');
    assert.equal(pipLight(running,false,true), 'attention');
  }
});
test('composer expands tools, invokes a selected tool once and preserves draft text', () => {
  let invoked = 0;
  const h = componentHarness('components/ChatComposer.tsx','ChatComposer', {
    value: '明天的安排', attachments: [], maxLength: 4000, attachmentsEnabled: false,
    tools: [{ title: '工作台', label: '打开手机工作台', run: () => { invoked++; } }],
  }, { '../core/picker': { formatBytes: String } });
  assert.equal(h.button('打开手机工作台'), undefined);
  h.button('展开工具').props.onPress(); h.render();
  assert.equal(h.button('收起工具').props.accessibilityState.expanded, true);
  h.button('打开手机工作台').props.onPress(); h.render();
  assert.equal(invoked, 1);
  assert.ok(h.button('展开工具'));
  assert.equal(h.button('消息输入框').props.value, '明天的安排');
});
test('tool drawer keeps conditional and overflow actions reachable and resets after a choice', () => {
  for (const count of [6, 7, 8]) {
    const used = [];
    const tools = Array.from({ length: count }, (_, i) => ({ title: String(i), label: 'tool ' + i, run: () => used.push(i) }));
    const h = componentHarness('components/ChatComposer.tsx', 'ChatComposer', {
      value: 'draft', attachments: [], maxLength: 4000, attachmentsEnabled: false, tools,
    }, { '../core/picker': { formatBytes: String } });
    const tap = label => { h.button(label).props.onPress(); h.render(); };
    tap('展开工具');
    if (count > 6) {
      assert.equal(h.button('tool 5'), undefined);
      tap('更多工具');
      tap('返回常用工具');
      assert.ok(h.button('tool 0'));
      tap('更多工具');
    }
    tap('tool ' + (count - 1));
    assert.deepEqual(used, [count - 1]);
    tap('展开工具');
    assert.ok(h.button('tool 0'));
    assert.equal(h.button('消息输入框').props.value, 'draft');
  }
});
test('phone guide uses Android terms and detailed connection parameters remain under diagnostics', () => {
  const bg = source('screens/BackgroundDisplayScreen.tsx');
  const guide = bg.slice(bg.indexOf('const guideItems'), bg.indexOf('const renderError'));
  assert.match(guide, /开发者选项/); assert.match(guide, /6 位配对码/);
  assert.doesNotMatch(guide + source('components/OnboardingFlow.tsx'), /adb|5555|shell|BUILTIN|dsh/i);
  assert.match(bg.slice(bg.indexOf('底层诊断')), /5555/);
});
