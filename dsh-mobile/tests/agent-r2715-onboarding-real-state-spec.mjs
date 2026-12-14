import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  MODEL_CONNECTION_KEY, ONBOARDING_STATE_KEY,
  completeOnboardingStep, connectionRecordFor, deferOnboardingStep, dismissResumeCard,
  initialOnboardingState, migrateOnboarding, modelConnectionMatches, modelConnectionReady,
  parseModelConnectionRecord, parseOnboardingState, phoneOperationReady, recomputeOnboarding,
  resumeCardStep, wizardResume, wizardStepAfter,
} from '../src/core/onboarding.ts';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const source = name => fs.readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const turn = () => new Promise((resolve) => setImmediate(resolve));
const agentRecovery = loadSource('core/agentRecovery.ts');

const SETTINGS = { hasKey: true, model: 'gpt-x', baseUrl: 'https://api.example.com/v1', activeProfileId: 'p1', protocol: 'OPENAI_COMPAT' };
const okRecord = () => connectionRecordFor({ ok: true }, { profileId: 'p1', model: 'gpt-x', baseUrl: 'https://api.example.com/v1' }, 1000);

test('A1 defer on any step never marks done; restart still surfaces the resume card', () => {
  for (const step of ['welcome', 'model', 'phone']) {
    let base = initialOnboardingState();
    for (const prior of ['welcome', 'model', 'phone']) {
      if (prior === step) break;
      base = completeOnboardingStep(base, prior);
    }
    const deferred = deferOnboardingStep(base, step);
    assert.equal(deferred[step], 'deferred');
    assert.notEqual(deferred[step], 'done');
    assert.equal(wizardResume(deferred), 'done', 'defer must not force the full-screen wizard');
    assert.equal(resumeCardStep(deferred), step, 'resume card points at the deferred step');
    const restarted = recomputeOnboarding(parseOnboardingState(JSON.stringify(deferred)), { consent: base.welcome === 'done', modelVerified: false, phoneReady: false });
    assert.equal(restarted[step], 'deferred');
    assert.ok(resumeCardStep(restarted), 'card survives a restart');
  }
  const chatted = deferOnboardingStep(initialOnboardingState(), 'phone', true);
  assert.equal(chatted.chatOnly, true);
  assert.equal(chatted.phone, 'deferred');
  assert.notEqual(chatted.phone, 'done');
});

test('A1 resume card renders the next step, chat-only wording, and can be dismissed without completing', () => {
  const state = deferOnboardingStep(completeOnboardingStep(initialOnboardingState(), 'welcome'), 'model');
  let continued = null; let dismissed = 0;
  const h = componentHarness('components/OnboardingResumeCard.tsx', 'OnboardingResumeCard', {
    state, onContinue: (step) => { continued = step; }, onDismiss: () => { dismissed++; },
  });
  assert.match(h.text(), /继续配置/);
  assert.match(h.text(), /配置并验证模型连接/);
  h.button('继续配置').props.onPress();
  assert.equal(continued, 'model');
  h.button('收起配置卡').props.onPress();
  assert.equal(dismissed, 1);
  const hidden = componentHarness('components/OnboardingResumeCard.tsx', 'OnboardingResumeCard', {
    state: dismissResumeCard(state), onContinue: () => {}, onDismiss: () => {},
  });
  assert.equal(hidden.find(node => node.type === 'View' && node.props.accessibilityLiveRegion === 'polite'), undefined);
  const chatOnly = componentHarness('components/OnboardingResumeCard.tsx', 'OnboardingResumeCard', {
    state: deferOnboardingStep(initialOnboardingState(), 'phone', true), onContinue: () => {}, onDismiss: () => {},
  });
  assert.match(chatOnly.text(), /当前只聊天/);
  assert.doesNotMatch(chatOnly.text(), /手机操作已就绪/);
  const allDone = recomputeOnboarding(initialOnboardingState(), { consent: true, modelVerified: true, phoneReady: true });
  assert.equal(resumeCardStep(allDone), null);
});

test('A2 model readiness requires a passing connection record bound to the active profile', () => {
  assert.equal(modelConnectionReady(okRecord(), SETTINGS), true);
  assert.equal(modelConnectionReady(null, SETTINGS), false, 'saved key alone is not enough');
  assert.equal(modelConnectionReady(connectionRecordFor({ ok: false, errorCode: 'unauthorized', message: '无效 Key' }, { profileId: 'p1', model: 'gpt-x', baseUrl: 'https://api.example.com/v1' }, 1), SETTINGS), false);
  assert.equal(modelConnectionReady(okRecord(), { ...SETTINGS, hasKey: false }), false);
  assert.equal(modelConnectionReady(okRecord(), { ...SETTINGS, model: 'other' }), false, 'stale record for another model does not count');
  assert.equal(modelConnectionReady(okRecord(), { ...SETTINGS, activeProfileId: 'p2' }), false);
  assert.equal(modelConnectionMatches(okRecord(), SETTINGS), true);
  const parsed = parseModelConnectionRecord(JSON.stringify(okRecord()));
  assert.equal(parsed.ok, true);
  assert.equal(parseModelConnectionRecord('not-json'), null);
  assert.equal(parseModelConnectionRecord(null), null);
});

test('A3 phone guide cannot be walked through empty; recheck only re-reads real state', async () => {
  const status = {
    supported: true, installed: false, shizukuRunning: false, permissionGranted: false,
    connected: false, displayId: -1, frameAvailable: false, state: 'idle', error: null,
    backend: 'none', wifiConnected: true, builtinPaired: false, wirelessDebugging: false,
  };
  let rechecks = 0;
  const agentClient = {
    getBackgroundAutoStart: async () => ({ enabled: false }),
    backgroundStartDiscovery: async () => undefined,
    backgroundStopDiscovery: async () => undefined,
    backgroundStatus: async () => status,
  };
  const h = componentHarness('screens/BackgroundDisplayScreen.tsx', 'BackgroundDisplayScreen', {
    guideOnly: true, phoneReady: false, onFinish: () => {}, onChatOnly: () => {}, onRecheck: () => { rechecks++; },
  }, {
    '../components/Header': { Header: 'Header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/ui': { SectionLabel: 'SectionLabel' },
    '../core/agent': { agentClient },
    '../core/agentCapabilities': {},
    '../core/agentRecovery': agentRecovery,
  });
  const cleanup = h.effects[1]();
  await turn();
  cleanup();
  h.render();
  for (let i = 0; i < 4; i++) {
    const btn = h.button('我已打开，重新检查');
    if (btn) { btn.props.onPress(); await turn(); h.render(); }
  }
  assert.equal(h.button('进入对话（手机已就绪）'), undefined, 'not ready => no enter-chat button');
  assert.doesNotMatch(h.text(), /手机已就绪/);
  assert.ok(h.button('暂时只聊天'), 'chat-only exit is offered');
  assert.ok(rechecks > 0, 'recheck triggers a real re-read');
  assert.equal(source('screens/BackgroundDisplayScreen.tsx').includes('setManualStep'), false, 'manual step counter removed');
});

test('A3 phone guide shows enter-chat only when the unified readiness is true', async () => {
  const status = {
    supported: true, installed: false, shizukuRunning: false, permissionGranted: false,
    connected: true, displayId: 2, frameAvailable: false, state: 'running', error: null,
    backend: 'builtin', wifiConnected: true, builtinPaired: true, wirelessDebugging: true,
  };
  let finished = 0; let chatOnly = 0;
  const agentClient = {
    getBackgroundAutoStart: async () => ({ enabled: false }),
    backgroundStartDiscovery: async () => undefined,
    backgroundStopDiscovery: async () => undefined,
    backgroundStatus: async () => status,
  };
  const h = componentHarness('screens/BackgroundDisplayScreen.tsx', 'BackgroundDisplayScreen', {
    guideOnly: true, phoneReady: true, onFinish: () => { finished++; }, onChatOnly: () => { chatOnly++; }, onRecheck: () => {},
  }, {
    '../components/Header': { Header: 'Header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/ui': { SectionLabel: 'SectionLabel' },
    '../core/agent': { agentClient },
    '../core/agentCapabilities': {},
    '../core/agentRecovery': agentRecovery,
  });
  const cleanup = h.effects[1]();
  await turn();
  cleanup();
  h.render();
  const enter = h.button('进入对话（手机已就绪）');
  assert.ok(enter, 'ready => enter-chat button appears');
  enter.props.onPress();
  assert.equal(finished, 1);
  assert.equal(h.button('暂时只聊天'), undefined, 'no chat-only exit once truly ready');
});

test('A4 wizard and startup share one phone readiness function', () => {
  assert.equal(phoneOperationReady({ accessibilityConnected: true }, { builtinPaired: true }), true);
  assert.equal(phoneOperationReady({ accessibilityConnected: true }, { connected: true }), true);
  assert.equal(phoneOperationReady({ accessibilityConnected: true }, {}), false);
  assert.equal(phoneOperationReady({ accessibilityConnected: false }, { builtinPaired: true }), false);
  assert.equal(phoneOperationReady(null, null), false);
  const butler = `${source('screens/AgentButlerScreen.tsx')}\n${source('screens/useAgentButlerIntake.ts')}`;
  assert.match(butler, /phoneReady=\{phoneOperationReady\(phone, background\)\}/, 'wizard uses the shared function');
  assert.match(butler, /phoneReady: phoneOperationReady\(caps, bg\)/, 'startup uses the shared function');
  assert.doesNotMatch(butler, /phoneReady=\{Boolean\(phone\?\.accessibilityConnected\)\}/, 'old accessibility-only criterion removed');
});

test('A5 legacy done archive migrates by real state without forcing the wizard', () => {
  const ready = migrateOnboarding('done', { consent: true, modelVerified: true, phoneReady: true, modelConfigured: true });
  assert.equal(wizardResume(ready), 'done');
  assert.equal(resumeCardStep(ready), null, 'truly ready old user is not disturbed');
  const unready = migrateOnboarding('done', { consent: true, modelVerified: false, phoneReady: false, modelConfigured: true });
  assert.equal(wizardResume(unready), 'done', 'never force the full-screen wizard on old users');
  assert.ok(resumeCardStep(unready), 'unready old user only gets the resume card');
  assert.equal(unready.phone, 'deferred');
  const fresh = migrateOnboarding(null, { consent: false, modelVerified: false, phoneReady: false, modelConfigured: false });
  assert.equal(wizardResume(fresh), 'welcome');
  const midModel = migrateOnboarding('model', { consent: true, modelVerified: false, phoneReady: false, modelConfigured: false });
  assert.equal(wizardResume(midModel), 'model');
});

test('wizard advances only through real completion and closes on defer', () => {
  let state = initialOnboardingState();
  assert.equal(wizardResume(state), 'welcome');
  state = completeOnboardingStep(state, 'welcome');
  assert.equal(wizardStepAfter(state, 'welcome'), 'model');
  state = completeOnboardingStep(state, 'model');
  assert.equal(wizardStepAfter(state, 'model'), 'phone');
  state = completeOnboardingStep(state, 'phone');
  assert.equal(wizardStepAfter(state, 'phone'), 'done');
  assert.equal(resumeCardStep(state), null);
  assert.equal(state.chatOnly, false);
});


test('A2 guided save stays on the model step until the connection probe passes', async () => {
  let probeOk = false;
  let verified = 0;
  const profilesState = {
    profiles: [{ id: 'p1', name: 'Example', protocol: 'OPENAI_COMPAT', baseUrl: 'https://api.example.com/v1', model: 'gpt-x', hasKey: true, enabledModels: ['gpt-x'], availableModels: ['gpt-x'] }],
    activeProfileId: 'p1', approvalMode: 'strict', thinkingEffort: 'auto',
  };
  const bridge = {
    getModelSettings: async () => JSON.stringify({ supported: true, protocol: 'OPENAI_COMPAT', baseUrl: 'https://api.example.com/v1', model: 'gpt-x', hasKey: true, activeProfileId: 'p1' }),
    listModelProfiles: async () => JSON.stringify(profilesState),
    getWebSearchSettings: async () => JSON.stringify({ mode: 'off', provider: 'free_auto' }),
    getAgentStepSettings: async () => JSON.stringify({ maxSteps: 80 }),
    saveModelProfileV2: async () => JSON.stringify(profilesState),
    testModelConnection: async () => JSON.stringify(probeOk ? { ok: true, latencyMs: 12 } : { ok: false, latencyMs: 0, errorCode: 'unauthorized', message: '无效 Key' }),
    getPhoneCapabilities: async () => JSON.stringify({ supported: true, accessibilityEnabled: false, accessibilityConnected: false, overlayAllowed: false, screenLocked: false }),
  };
  const components = {
    '../components/LocalConfigurationPanel': { LocalConfigurationPanel: 'LocalConfigurationPanel' },
    '../components/AgentHealthChecklistCard': { AgentHealthChecklistCard: 'AgentHealthChecklistCard' },
    '../components/AgentRecoveryCard': { AgentRecoveryCard: 'AgentRecoveryCard' },
    '../components/Header': { Header: 'Header' },
    '../components/MotionPressable': { MotionPressable: 'Pressable' },
    '../components/SlideSegmented': { SlideSegmented: 'SlideSegmented' },
    '../components/ui': { SectionLabel: 'SectionLabel' },
    '../nav/NavHost': { useNav: () => ({ push() {} }) },
    '../core/agentCapabilities': { subscribeLivePhoneCapabilities: () => () => {}, requestOrOpenNotificationPermission: async () => {} },
    './BackgroundDisplayScreen': { BackgroundDisplayScreen: 'BackgroundDisplayScreen' },
  };
  const open = () => componentHarness('screens/AgentSettingsScreen.tsx', 'AgentSettingsScreen', { page: 'model', onModelVerified: () => { verified++; } }, {
    ...components,
    'react-native': {
      NativeModules: { OutpostAgent: bridge }, Platform: { OS: 'android' },
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      BackHandler: { addEventListener: () => ({ remove() {} }) },
      StyleSheet: { create: (s) => s, hairlineWidth: 1, absoluteFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } },
      Animated: {
        Value: class { constructor(v = 0) { this._value = v; } setValue(v) { this._value = v; } interpolate() { return 0; } },
        View: 'Animated.View',
        timing: () => ({ start: (cb) => cb?.({ finished: true }), stop: () => undefined }),
        sequence: () => ({ start: (cb) => cb?.({ finished: true }), stop: () => undefined }),
        delay: () => 0,
      },
      ...Object.fromEntries(['ScrollView', 'Switch', 'Text', 'TextInput', 'View'].map((name) => [name, name])),
    },
  });
  const h = open();
  h.effects.forEach((effect) => effect());
  await turn(); await turn();
  h.render();
  const urlInput = h.nodes().find((node) => node.type === 'TextInput' && node.props.keyboardType === 'url');
  assert.ok(urlInput, 'base url input is present');
  urlInput.props.onChangeText('https://api.example.com/v1');
  h.render();
  const saveButton = h.button('保存模型设置');
  assert.ok(saveButton, 'guided save button is present');
  saveButton.props.onPress();
  await turn(); await turn(); await turn();
  h.render();
  assert.equal(verified, 0, 'invalid key must not advance the wizard');
  assert.match(h.text(), /连接失败|无效 Key|连接未通过/);
  const storedRaw = (globalThis.__dshTestAsyncStorage__ ?? new Map()).get(MODEL_CONNECTION_KEY) ?? null;
  const stored = parseModelConnectionRecord(storedRaw);
  assert.ok(stored && stored.ok === false, 'failing probe is persisted as not-ok');
  probeOk = true;
  h.button('保存模型设置').props.onPress();
  await turn(); await turn(); await turn();
  h.render();
  assert.equal(verified, 1, 'passing probe advances exactly once');
});

test('source locks: connection-gated advance, persisted record, unified startup restore', () => {
  const settings = `${source('screens/AgentSettingsScreen.tsx')}\n${source('screens/AgentSettingsModelPage.tsx')}`;
  const store = source('core/agentStore.ts');
  assert.match(settings, /if \(probe\.ok\) onModelVerified\(\)/, 'advance only after a passing probe');
  assert.match(store, /MODEL_CONNECTION_KEY/, 'connection result is persisted via single-source agentStore');
  assert.doesNotMatch(settings, /if \(savedHasKey\) onModelSaved\?\.\(\)/, 'old save-then-advance removed');
  const butler = `${source('screens/AgentButlerScreen.tsx')}\n${source('screens/AgentButlerFeed.tsx')}\n${source('screens/useAgentButlerIntake.ts')}`;
  assert.match(butler, /modelConnectionReady\(record, cfg\)/, 'startup restore uses the persisted connection result');
  assert.match(butler, /migrateOnboarding\(saved/, 'legacy archive is migrated');
  assert.match(butler, /OnboardingResumeCard/, 'resume card is wired into chat home');
  assert.match(butler, /state === 'active'[\s\S]*?verifyModelConnection\(\)/, 'foreground return re-verifies');
});

