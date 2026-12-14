import assert from 'node:assert/strict';
import test from 'node:test';
import { APPROVAL_MODE_OPTIONS } from '../src/core/agentR4.ts';

test('approval settings describe browsing autonomy, restricted actions, and strict confirmation', () => {
  const strict = APPROVAL_MODE_OPTIONS.find(({ value }) => value === 'strict');
  const balanced = APPROVAL_MODE_OPTIONS.find(({ value }) => value === 'balanced');
  assert.match(strict.summary, /屏幕点击.*文字输入.*逐次确认/);
  assert.match(balanced.summary, /自动执行本地可逆操作、第三方 App 内常规浏览\/导航\/详情点击和搜索框短查询输入/);
  assert.match(balanced.summary, /外发、发布、删除、账号安全设置、外链、聊天\/评论\/表单输入和坐标点击仍需确认/);
  assert.match(balanced.summary, /系统敏感页需人工接管，支付类操作一律禁止/);
});
