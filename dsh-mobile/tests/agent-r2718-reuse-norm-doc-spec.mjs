/**
 * 轻量文档契约：CONTRIBUTING.md 必须保留「优先复用现有能力」一节及其关键约束，
 * 位置在「代码结构」之后、「提 PR 前」之前。只守文档结构与关键约束，不为文档大造测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('CONTRIBUTING.md keeps the reuse-first norm between 代码结构 and 提 PR 前', () => {
  const doc = read('../CONTRIBUTING.md');
  const heading = '## 优先复用现有能力';

  assert.ok(doc.includes(heading), 'CONTRIBUTING.md must keep the 优先复用现有能力 section');

  const structureIdx = doc.indexOf('## 代码结构');
  const sectionIdx = doc.indexOf(heading);
  const prIdx = doc.indexOf('## 提 PR 前');
  assert.ok(structureIdx >= 0, '代码结构 section must stay');
  assert.ok(prIdx > structureIdx, '提 PR 前 section must stay');
  assert.ok(
    sectionIdx > structureIdx && sectionIdx < prIdx,
    '优先复用现有能力 must sit between 代码结构 and 提 PR 前',
  );

  const section = doc.slice(sectionIdx, prIdx);
  for (const key of [
    '先查本仓库已有的原生通道',
    '优先复用已授权的现有通道',
    'Shizuku',
    '常驻守护进程',
    '设计 token',
    '现有 store',
    '共享根因',
    '安全边界',
  ]) {
    assert.ok(section.includes(key), 'reuse section must keep the constraint: ' + key);
  }
});