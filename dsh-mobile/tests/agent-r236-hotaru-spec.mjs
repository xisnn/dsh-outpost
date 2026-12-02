import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkspaceTools } from '../../rurea-mcp-node/src/tools.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r236-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, call: createWorkspaceTools({ workspaceRoot: root }).callTool };
}

test('PC preview is read only and commits against exactly the approved base', t => {
  const { root, call } = fixture(t);
  const file = path.join(root, '周报.md');
  const args = { path: '周报.md', content: '周五' };
  const base = () => JSON.parse(call('rurea_file_approval_base', args).text);
  assert.equal(base().exists, false);
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, '周四');
  const original = base();
  assert.equal(original.before, '周四');
  assert.equal(fs.readFileSync(file, 'utf8'), '周四');
  fs.writeFileSync(file, 'changed');
  assert.match(call('pc_write_file', {...args, expectedVersion: original.version}).text, /STALE_FILE_APPROVAL/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'changed');
  assert.equal(call('pc_write_file', {...args, expectedVersion: base().version}).isError, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '周五');
});

test('PC approval preserves path guards and binary fallback', t => {
  const { root, call } = fixture(t);
  for (const path of ['../escape', 'SOUL.md', '.git/config']) {
    assert.equal(call('rurea_file_approval_base', {path}).isError, true);
    assert.equal(call('pc_write_file', {path, content:'x'}).isError, true);
  }
  fs.writeFileSync(path.join(root, 'binary'), Buffer.from([0, 1]));
  assert.match(JSON.parse(call('rurea_file_approval_base', {path:'binary'}).text).note, /非文本/);
});
