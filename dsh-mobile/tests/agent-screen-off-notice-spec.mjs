import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { componentHarness } from './support/component-harness.mjs';

const SEMANTICS = '息屏后，对话和文档任务可继续。操作主屏时息屏会安全停止，亮屏后可重新发起。';

test('AgentScreenOffNotice renders the screen-off semantics verbatim', () => {
  const h = componentHarness('components/AgentScreenOffNotice.tsx', 'AgentScreenOffNotice', {});
  const texts = h.nodes().filter((n) => n.type === 'Text').map((n) => (n.children ?? []).flat(Infinity).join(''));
  assert.ok(texts.includes(SEMANTICS), `missing semantics text; got: ${JSON.stringify(texts)}`);
});

test('R26.3: screen-off notice lives in settings, not pinned under the chat composer', () => {
  const chat = [
    '../src/screens/AgentButlerScreen.tsx',
    '../src/screens/AgentButlerComposer.tsx',
  ].map((rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
  assert.doesNotMatch(chat, /<AgentScreenOffNotice\s*\/>/);

  const settings = fs.readFileSync(new URL('../src/screens/AgentSettingsSubpages.tsx', import.meta.url), 'utf8');
  assert.match(settings, /import \{ AgentScreenOffNotice \} from '\.\.\/components\/AgentScreenOffNotice';/);
  assert.match(settings, /<AgentScreenOffNotice \/>/);
});
