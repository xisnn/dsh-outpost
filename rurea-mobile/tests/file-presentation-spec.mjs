import test from 'node:test';
import assert from 'node:assert/strict';
import { componentHarness, loadSource } from './support/component-harness.mjs';
const { fileTypeLabel } = loadSource('core/filePresentation.ts');
const longName = '交付验收报告最终修订版'.repeat(12) + '.docx';

test('file type labels handle paths, hidden files and unknown extensions', () => {
  for (const [name, label] of [['report.DOCX','DOCX'],['E:\\reports\\预算.xlsx','XLSX'],['a/b/export.csv','CSV'],['archive.tar.gz','GZ'],['notes.md','MD'],['README','文件'],['.env','文件'],['report.','文件'],['file.unknownextension','文件'],['file.文档','文件'],[undefined,'文件']]) {
    assert.equal(fileTypeLabel(name), label, String(name));
  }
});

test('shared badge renders the original extension at either card size', () => {
  const h = componentHarness('components/FileTypeBadge.tsx', 'FileTypeBadge', { name: longName });
  assert.match(h.text(), /DOCX/);
  assert.equal(h.find(n => n.type === 'View').props.style.width, 40);
  h.render({ compact: true });assert.equal(h.find(n => n.type === 'View').props.style.width, 32);
  assert.match(h.text(), /DOCX/);
});
