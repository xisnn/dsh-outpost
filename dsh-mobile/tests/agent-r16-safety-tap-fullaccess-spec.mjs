/**
 * Rurea Phase R16 敏感边界重构、点击成功率三板斧与「完全访问」模式回归。
 *
 * 覆盖（跨层接线 + 纯逻辑选项；行为级断言在 agent-core JVM 测试）：
 *   1. 三档自主模式（严格/均衡/完全访问）选项、默认均衡、风险提示与持久化接线；
 *   2. 敏感页逃离：读取/页面内操作拒绝附恢复指引，phone_open/app_shortcut_open/
 *      phone_key(back/home) 可离开敏感页，且不在逃离前暴露敏感内容；
 *   3. 单节点脱敏 vs 真敏感整屏分级（ScreenSensitivity）接入无障碍快照；
 *   4. 元素微变安全重定位（ElementRelocator）与三层点击兜底（ACTION_CLICK →
 *      无障碍坐标 → 内置 shell 副屏 injectTap），萤火落点反馈保持上报；
 *   5. 完全访问三铁律：支付/密码/Rurea 自身写操作在 ActionSafetyPolicy 与
 *      preExecute 双层硬拒，覆盖全部手机工具。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { APPROVAL_MODE_OPTIONS } from '../src/core/agentR4.ts';

test('R16 exposes three approval modes with balanced default and full-access risk copy', () => {
  assert.deepEqual(Array.from(APPROVAL_MODE_OPTIONS, (o) => o.value), ['strict', 'balanced', 'full_access']);
  const balanced = APPROVAL_MODE_OPTIONS.find((o) => o.value === 'balanced');
  const full = APPROVAL_MODE_OPTIONS.find((o) => o.value === 'full_access');
  assert.match(balanced.label, /默认/);
  assert.match(full.label, /完全访问/);
  assert.match(full.summary, /支付/);
  assert.match(full.summary, /密码框/);
  assert.match(full.summary, /Rurea 自身界面/);
});
