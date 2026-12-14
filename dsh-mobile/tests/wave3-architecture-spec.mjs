import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSource } from './support/component-harness.mjs';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(testsDir, '..');
const readSrc = (rel) => fs.readFileSync(path.join(mobileDir, rel), 'utf8');

function walkTsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTsFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    async getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    async setItem(k, v) {
      map.set(k, String(v));
    },
    async removeItem(k) {
      map.delete(k);
    },
  };
}

test('createPersistedAtom coalesces hydration, protects in-flight set, and notifies subscribers only on change', async () => {
  let resolveLoad;
  let loadCalls = 0;
  const saved = [];
  const storage = makeMemoryStorage();
  const { createPersistedAtom, createSingleKeyAtom } = loadSource('core/persistedAtom.ts', {
    '@react-native-async-storage/async-storage': { default: storage },
  });

  const atom = createPersistedAtom({
    initial: 'init',
    load: () => {
      loadCalls += 1;
      return new Promise((resolve) => {
        resolveLoad = resolve;
      });
    },
    save: async (val) => {
      saved.push(val);
    },
  });

  let notifications = 0;
  const unsub = atom.subscribe(() => {
    notifications += 1;
  });

  assert.equal(atom.getSnapshot(), 'init');
  assert.equal(atom.isHydrated(), false);

  const p1 = atom.hydrate();
  const p2 = atom.hydrate();
  assert.equal(p1, p2, 'concurrent hydrate calls must coalesce');
  assert.equal(loadCalls, 1);

  // User writes before slow disk read resolves: stale disk read must not clobber user mutation
  await atom.set('user-choice');
  assert.equal(atom.getSnapshot(), 'user-choice');
  assert.equal(notifications, 1);
  assert.deepEqual(saved, ['user-choice']);

  resolveLoad('stale-disk');
  await p1;
  assert.equal(atom.getSnapshot(), 'user-choice', 'stale hydration must not overwrite dirty state');
  assert.equal(atom.isHydrated(), true);

  // Redundant set with identical value should not notify subscribers
  await atom.set('user-choice');
  assert.equal(notifications, 1);
  unsub();

  // Single-key atom persists and removes on null serialization
  const flagAtom = createSingleKeyAtom({
    key: 'test.flag',
    initial: false,
    parse: (raw) => raw === '1',
    serialize: (val) => (val ? '1' : null),
  });
  await flagAtom.set(true);
  assert.equal(storage.map.get('test.flag'), '1');
  await flagAtom.set(false);
  assert.equal(storage.map.has('test.flag'), false);
});

test('agentStore single-source sync keeps modelSettings, profiles, and MODEL_CONNECTION_KEY aligned on switchQuickProfile', async () => {
  const storage = makeMemoryStorage();
  const onboarding = loadSource('core/onboarding.ts');
  const screenRefresh = loadSource('core/agentScreenRefresh.ts');

  let activeProfileId = 'p1';
  const profileMap = {
    p1: {
      id: 'p1',
      name: '主力方案',
      protocol: 'openai_responses',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-5',
      hasKey: true,
    },
    p2: {
      id: 'p2',
      name: '备用方案',
      protocol: 'anthropic_messages',
      baseUrl: 'https://api.backup.example/v1',
      model: 'claude-4',
      hasKey: true,
    },
  };
  const probeCalls = [];

  const mockAgentClient = {
    async getModelSettings() {
      const p = profileMap[activeProfileId];
      return {
        activeProfileId: p.id,
        protocol: p.protocol,
        baseUrl: p.baseUrl,
        model: p.model,
        hasKey: p.hasKey,
        thinkingEffort: 'auto',
        webSearchMode: 'auto',
        approvalMode: 'balanced',
      };
    },
    async listModelProfiles() {
      return {
        activeProfileId,
        profiles: Object.values(profileMap),
        thinkingEffort: 'auto',
        webSearchMode: 'auto',
        approvalMode: 'balanced',
      };
    },
    async selectModelProfile(id) {
      activeProfileId = id;
      return this.listModelProfiles();
    },
    async selectProfileModel(id, modelId) {
      activeProfileId = id;
      profileMap[id] = { ...profileMap[id], model: modelId };
      return this.listModelProfiles();
    },
    async testModelConnection(protocol, baseUrl, model) {
      probeCalls.push({ protocol, baseUrl, model });
      return { ok: true, latencyMs: 42 };
    },
  };

  const store = loadSource('core/agentStore.ts', {
    react: {
      useEffect: () => {},
      useSyncExternalStore: (_sub, get) => get(),
    },
    'react-native': {
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    },
    '@react-native-async-storage/async-storage': { default: storage },
    './agent': { agentClient: mockAgentClient },
    './onboarding': onboarding,
    './agentScreenRefresh': screenRefresh,
  });

  store.__resetAgentStoreForTests();
  let updates = 0;
  const unsub = store.subscribeAgentStore(() => {
    updates += 1;
  });

  // Switch profile -> synchronously refreshes settings, profiles, and MODEL_CONNECTION_KEY
  const res = await store.selectAgentProfile('p2');
  assert.equal(res.profiles.activeProfileId, 'p2');
  assert.equal(res.modelSettings.model, 'claude-4');
  assert.equal(store.getAgentStoreSnapshot().modelSettings.activeProfileId, 'p2');
  assert.equal(store.getAgentStoreSnapshot().connectionRecord.ok, true);
  assert.equal(store.getAgentStoreSnapshot().connectionRecord.model, 'claude-4');
  assert.equal(probeCalls.length, 1);
  assert.equal(probeCalls[0].model, 'claude-4');

  // Verify MODEL_CONNECTION_KEY was persisted to AsyncStorage
  const persisted = JSON.parse(storage.map.get(onboarding.MODEL_CONNECTION_KEY));
  assert.equal(persisted.profileId, 'p2');
  assert.equal(persisted.model, 'claude-4');
  assert.equal(persisted.ok, true);

  // Subsequent non-forced probe for same verified config should reuse cached connection
  const cached = await store.probeModelConnection();
  assert.equal(cached.probe, null);
  assert.equal(probeCalls.length, 1);

  // Switching model within profile triggers fresh probe & syncs MODEL_CONNECTION_KEY
  await store.selectAgentProfileModel('p2', 'claude-4-fast');
  assert.equal(probeCalls.length, 2);
  assert.equal(store.getAgentStoreSnapshot().modelSettings.model, 'claude-4-fast');
  assert.equal(store.getAgentStoreSnapshot().connectionRecord.model, 'claude-4-fast');
  assert.ok(updates >= 2);
  unsub();
});

test('draftStore persists per-thread drafts and attachments across simulated process kill and restart', async () => {
  const storage = makeMemoryStorage();
  const persistedAtom = loadSource('core/persistedAtom.ts', {
    '@react-native-async-storage/async-storage': { default: storage },
  });
  const drafts = loadSource('core/draftStore.ts', {
    react: { useSyncExternalStore: (_sub, get) => get() },
    '@react-native-async-storage/async-storage': { default: storage },
    './persistedAtom': persistedAtom,
  });

  drafts.__resetDraftStoreForTests();
  await drafts.hydrateDrafts();

  const file = { id: 'att-1', name: 'report.pdf', localPath: '/tmp/report.pdf', mime: 'application/pdf', size: 1024, kind: 'document' };
  await drafts.saveThreadDraft('session-alpha', '帮我整理下这份 PDF', [file]);
  await drafts.saveThreadDraft('session-beta', '第二条草稿', []);

  assert.equal(drafts.getThreadDraft('session-alpha').text, '帮我整理下这份 PDF');
  assert.equal(drafts.getThreadDraft('session-alpha').files.length, 1);

  // Simulate process kill: wipe in-memory state while keeping AsyncStorage intact
  drafts.__resetDraftStoreForTests();
  assert.equal(drafts.getThreadDraft('session-alpha').text, '');

  // Cold restart: hydrateDrafts restores exact saved drafts
  await drafts.hydrateDrafts();
  assert.equal(drafts.getThreadDraft('session-alpha').text, '帮我整理下这份 PDF');
  assert.equal(drafts.getThreadDraft('session-alpha').files[0].id, 'att-1');
  assert.equal(drafts.getThreadDraft('session-beta').text, '第二条草稿');

  // Clearing a thread draft removes it persistently
  await drafts.clearThreadDraft('session-alpha');
  drafts.__resetDraftStoreForTests();
  await drafts.hydrateDrafts();
  assert.equal(drafts.getThreadDraft('session-alpha').text, '');
  assert.equal(drafts.getThreadDraft('session-beta').text, '第二条草稿');
});

test('Wave 3 architectural invariants: OutpostAgent single-entry, MODEL_CONNECTION_KEY single-owner, slimmed settings home, zero jargon', () => {
  const srcRoot = path.join(mobileDir, 'src');
  const allFiles = walkTsFiles(srcRoot);

  // 1. NativeModules.OutpostAgent only referenced in src/core/outpostBridge.ts
  const outpostCallers = [];
  for (const full of allFiles) {
    const content = fs.readFileSync(full, 'utf8');
    if (/NativeModules\??\.OutpostAgent\b/.test(content)) {
      outpostCallers.push(path.relative(mobileDir, full).replace(/\\/g, '/'));
    }
  }
  assert.deepEqual(outpostCallers, ['src/core/outpostBridge.ts']);

  // 2. MODEL_CONNECTION_KEY storage reads/writes live exclusively in src/core/agentStore.ts
  const connOwners = [];
  for (const full of allFiles) {
    const rel = path.relative(mobileDir, full).replace(/\\/g, '/');
    if (rel === 'src/core/onboarding.ts') continue;
    const content = fs.readFileSync(full, 'utf8');
    if (/\bMODEL_CONNECTION_KEY\b/.test(content)) {
      connOwners.push(rel);
    }
  }
  assert.deepEqual(connOwners, ['src/core/agentStore.ts']);

  // 3. Settings home has 10..12 high-frequency entries with zero duplicate targets
  const settingsHome = loadSource('core/settingsHome.ts');
  assert.ok(
    settingsHome.ALL_HOME_ROWS.length >= 10 && settingsHome.ALL_HOME_ROWS.length <= 12,
    `expected 10..12 home rows, got ${settingsHome.ALL_HOME_ROWS.length}`,
  );
  const targetKeys = new Set();
  for (const row of settingsHome.HOME_ROWS) {
    const key = row.target.kind === 'page' ? `page:${row.target.page}` : `screen:${row.target.screen}`;
    assert.ok(!targetKeys.has(key), `duplicate home target: ${key}`);
    targetKeys.add(key);
  }

  // 4. Zero internal engineering jargon in user-facing src/
  const jargonRe = /手机座位|等待座位|重置副屏|线协议/;
  for (const full of allFiles) {
    const rel = path.relative(mobileDir, full).replace(/\\/g, '/');
    const content = fs.readFileSync(full, 'utf8');
    assert.doesNotMatch(content, jargonRe, `engineering jargon leaked in ${rel}`);
  }

  // 5. Engineer-facing details collapsed into single-layer 「高级」 sections
  assert.match(readSrc('src/screens/AgentSettingsModelPage.tsx'), /webAdvancedOpen/);
  assert.match(readSrc('src/screens/AgentSettingsModelPage.tsx'), /advancedOpen/);
  assert.match(readSrc('src/components/ToolPackPanel.tsx'), /advancedOpen/);
  assert.match(readSrc('src/components/AppAccessPanel.tsx'), /advancedOpen/);
});
