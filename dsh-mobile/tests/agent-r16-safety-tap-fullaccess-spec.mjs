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
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { APPROVAL_MODE_OPTIONS } from '../src/core/agentR4.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const android = (file) => read(`android/app/src/main/java/com/dshpocket/agent/${file}.kt`);
const core = (file) => read(`android/agent-core/src/main/kotlin/com/dshpocket/agent/core/${file}.kt`);

test('R16 exposes three approval modes with balanced default and full-access risk copy', () => {
  assert.deepEqual(Array.from(APPROVAL_MODE_OPTIONS, (o) => o.value), ['strict', 'balanced', 'full_access']);
  const balanced = APPROVAL_MODE_OPTIONS.find((o) => o.value === 'balanced');
  const full = APPROVAL_MODE_OPTIONS.find((o) => o.value === 'full_access');
  assert.match(balanced.label, /默认/);
  assert.match(full.label, /完全访问/);
  assert.match(full.summary, /支付/);
  assert.match(full.summary, /密码框/);
  assert.match(full.summary, /Rurea 自身界面/);

  const agentTs = read('src/core/agent.ts');
  assert.match(agentTs, /export type AgentApprovalMode = 'strict' \| 'balanced' \| 'full_access'/);

  const store = android('AgentSettingsStore');
  assert.match(store, /KEY_APPROVAL_MODE, "balanced"/);
  const screen = read('src/screens/AgentSettingsScreen.tsx');
  assert.match(screen, /useState<AgentApprovalMode>\('balanced'\)/);
  assert.match(screen, /approvalMode === 'full_access'/);
  assert.match(screen, /完全访问已开启/);
});

test('R16 policy keeps the three iron rules hard-denied in every mode', () => {
  const policy = core('ActionSafetyPolicy');
  assert.match(policy, /FULL_ACCESS,/);
  assert.match(policy, /"full_access" -> FULL_ACCESS/);
  assert.match(policy, /PASSWORD_FIELD_BLOCKED", "password fields can never be filled or tapped"/);
  assert.match(policy, /SELF_UI_WRITE_DENIED", "Rurea never writes to its own UI"/);
  assert.match(policy, /val selfScreen: Boolean = false/);
  assert.match(policy, /FULL_ACCESS_AUTONOMOUS/);
  // Payment hard-deny covers share/export tools and every interaction tool.
  assert.match(policy, /OUTBOUND_SHARE_TOOLS/);
  assert.match(policy, /payment content cannot be shared or exported/);
  // The iron rules run before any mode-based autonomy branch.
  const iron = policy.indexOf('PASSWORD_FIELD_BLOCKED');
  const fullBranch = policy.indexOf('FULL_ACCESS_AUTONOMOUS_TOOLS &&');
  assert.ok(iron > 0 && fullBranch > iron, 'iron rules must precede full-access autonomy');

  const runtime = android('AgentRuntime');
  assert.match(runtime, /selfScreen = snap\?\.packageName == app\.packageName/);
  // preExecute still re-evaluates the hard-deny tier right before execution.
  assert.match(runtime, /re-evaluate C2 payment hard-deny right before execution/);
});

test('R16 sensitive screens refuse reads with recovery guidance and allow verified escapes', () => {
  const escape = core('SensitiveEscapePolicy');
  assert.match(escape, /phone_key\(back\/home\)/);
  assert.match(escape, /"phone_open", "app_shortcut_open"/);

  const tools = android('PhoneTools');
  assert.match(tools, /SensitiveEscapePolicy\.sensitiveDenial\(reason, "the action was not executed"\)/);
  assert.match(tools, /SensitiveEscapePolicy\.sensitiveDenial\(reason, "screen content is not sent to the model"\)/);
  assert.match(tools, /SensitiveEscapePolicy\.sensitiveDenial\(reason, "screen image is not sent to the model"\)/);
  // phone_open / app_shortcut_open only refuse the SAME blocked page; a safe
  // different target escapes and is still fully validated before launch.
  assert.match(tools, /val sameTarget = packageName == before\.packageName/);
  assert.match(tools, /openScreenSensitive\(context, before\) && sameTarget/);
  assert.match(tools, /openScreenSensitive\(context, before\) && packageName == before\.packageName/);
  // phone_key back/home escape passes the escape flag into the service.
  assert.match(tools, /SensitiveEscapePolicy\.allowsEscape\(spec\.name, call\.arguments\)/);
  assert.match(tools, /key\(key, displayId, escape = escape\)/);

  const service = android('OutpostAccessibilityService');
  assert.match(service, /fun key\(key: String, displayId: Int = Display\.DEFAULT_DISPLAY, escape: Boolean = false\)/);
  assert.match(service, /if \(!escape && isStaleScreen\(displayId\)\) return "STALE_SCREEN"/);
});

test('R16 masks ordinary sensitive wording per node instead of locking the feed', () => {
  const sensitivity = core('ScreenSensitivity');
  assert.match(sensitivity, /const val MASK = "\[敏感文本已隐藏\]"/);
  assert.match(sensitivity, /"password field"/);
  assert.match(sensitivity, /"authentication input"/);
  assert.match(sensitivity, /"payment confirmation"/);
  assert.match(sensitivity, /maskedIndexes/);

  const service = android('OutpostAccessibilityService');
  assert.match(service, /ScreenSensitivity\.classify\(/);
  assert.match(service, /ScreenSensitivity\.mask\(element\.text\)/);
  assert.match(service, /sensitive = sensitivity\.sensitiveReason != null/);
  // The old whole-screen keyword scan is gone.
  assert.doesNotMatch(service, /SENSITIVE_KEYWORDS/);
  assert.doesNotMatch(service, /private fun sensitiveReason/);
});

test('R16 relocates lightly refreshed browsing targets and falls back through three tap layers', () => {
  const relocator = core('ElementRelocator');
  assert.match(relocator, /MAX_SHIFT_PX = 320/);
  assert.match(relocator, /singleOrNull/);
  const fallback = core('TapFallbackDecision');
  assert.match(fallback, /displayId > 0 -> Next\.SHELL/);

  const service = android('OutpostAccessibilityService');
  assert.match(service, /relocateBrowsingTarget\(root, displayId, elementId\)/);
  assert.match(service, /ElementRelocator\.relocate\(/);
  assert.match(service, /tapWithFallback\(node, displayId\)/);
  assert.match(service, /TapFallbackDecision\.afterGesture/);
  assert.match(service, /PhoneBridge\.backgroundTap\(displayId/);
  assert.match(service, /TAP_NEEDS_FALLBACK/);
  assert.match(service, /"OK_SHELL"/);

  const bridge = android('PhoneBridge');
  assert.match(bridge, /internal fun backgroundTap\(displayId: Int, x: Int, y: Int\)/);
  assert.match(bridge, /displayId <= Display\.DEFAULT_DISPLAY \|\| displayId != activeDisplayId/);
  assert.match(bridge, /fun publishedSnapshot\(\): PhoneSnapshot\?/);

  const tools = android('PhoneTools');
  assert.match(tools, /result != "OK" && result != "OK_GESTURE" && result != "OK_SHELL"/);
  // Firefly touch feedback still records after any successful tap layer.
  assert.match(tools, /recordElementTouch\(element, displayId = PhoneBridge\.currentDisplayId\(\)\)/);

  const aidl = read('android/app/src/main/aidl/com/dshpocket/agent/background/IBackgroundDisplayService.aidl');
  assert.match(aidl, /void injectTap\(int displayId, int x, int y\) = 10;/);
  const userService = android('background/BackgroundDisplayUserService');
  assert.match(userService, /override fun injectTap\(displayId: Int, x: Int, y: Int\)/);
  assert.match(userService, /"touchscreen", "-d", displayId\.toString\(\), "tap"/);
  const controller = android('background/BackgroundDisplayController');
  assert.match(controller, /injectTapForTool\(expectedId, x, y\)/);
  assert.match(controller, /tapHandler = \{ expectedId, x, y -> injectTapForTool\(expectedId, x, y\) \}/);
});

test('R16 runtime downgrades only capability gaps, never risk findings, for autonomous taps', () => {
  const runtime = android('AgentRuntime');
  assert.match(runtime, /restriction\.code != "TAP_NEEDS_FALLBACK"/);
  const service = android('OutpostAccessibilityService');
  assert.match(service, /clickableAncestor\(it\) \?: it/);
  // Relocation re-runs the full policy on the live node before acting.
  assert.match(service, /liveContext\(root, displayId, "phone_tap"\)/);
  assert.match(service, /autonomousVeto\(ctx, node\)/);
});
