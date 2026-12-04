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

test('PC approval bounds proposed bytes and masks complete quoted values in old and new lines', t => {
  const {root, call} = fixture(t);
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({password: 'old example value'}));
  const args = {path: 'settings.json', content: JSON.stringify({password: 'new example value'})};
  const base = call('rurea_file_approval_base', args);
  assert.equal(base.isError, false);
  assert.doesNotMatch(base.text, /example value/);
  assert.equal(JSON.parse(base.text).added, 1);
  fs.writeFileSync(path.join(root, args.path), 'Authorization: Bearer example-value');
  assert.doesNotMatch(call('rurea_file_approval_base', args).text, /example-value/);
  fs.writeFileSync(path.join(root, args.path), Buffer.concat([Buffer.alloc(5000, 65), Buffer.from([0])]));
  assert.match(JSON.parse(call('rurea_file_approval_base', args).text).note, /非文本/);
  assert.equal(call('rurea_file_approval_base', {...args, content: 'x'.repeat(262145)}).isError, true);
});

test('PC large diffs preserve unchanged lines between separate edits', t => {
  const {root, call} = fixture(t);
  const preface = 'heading\n'.repeat(700);
  fs.writeFileSync(path.join(root, 'log.txt'), preface + 'old\nkeep\ntail\n');
  const diff = JSON.parse(call('rurea_file_approval_base', {path:'log.txt', content:preface + 'new\nkeep\nend\n'}).text);
  assert.deepEqual([diff.added, diff.removed], [2, 2]);
  assert.ok(diff.lines.some(line => line.kind === 'ctx' && line.text === 'keep'));
});

test('only ordinary directories can own a pending PC file change', t => {
  const {root, call} = fixture(t);
  fs.mkdirSync(path.join(root, 'folder'));
  fs.symlinkSync(path.join(root, 'folder'), path.join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(call('rurea_file_approval_base', {path: 'alias/note.txt', content: 'sample'}).isError, true);
  assert.equal(call('rurea_file_approval_base', {path: 'folder/note.txt', content: 'sample'}).isError, false);
});
