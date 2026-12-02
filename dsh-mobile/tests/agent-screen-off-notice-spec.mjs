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

test('AgentButlerScreen wires AgentScreenOffNotice', () => {
  const src = fs.readFileSync(new URL('../src/screens/AgentButlerScreen.tsx', import.meta.url), 'utf8');
  assert.match(src, /import \{ AgentScreenOffNotice \} from '\.\.\/components\/AgentScreenOffNotice';/);
  assert.match(src, /<AgentScreenOffNotice\s*\/>/);
});
