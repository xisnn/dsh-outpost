/**
 * Rurea Phase R17 真·副屏人工接管（Move-to-Main / Move-Back）与窗口溢出/系统弹窗让位治理回归。
 *
 * 覆盖（跨层接线 + 纯逻辑选项；行为级断言在 agent-core JVM 测试）：
 *   1. 内置 shell 副屏宿主任务查询/跨屏搬运（AIDL 11-14、moveRootTaskToDisplay
 *      优先 + am display move-stack 参数数组兜底、UNSUPPORTED 结构化降级）；
 *   2. VirtualDisplayTakeover 状态机（NONE/WAITING/HANDED_OVER 与五种终结结果）
 *      接入 AgentRuntime/悬浮窗/应用内卡片的两段式交互；
 *   3. DisplayDialogGuard 系统安全弹窗让位（授权前释放空闲副屏、运行中提示先停止、
 *      副屏上的安全弹窗移交主屏，绝不自动点击）；
 *   4. MainScreenSpillPolicy 主屏溢出拉回 vs 系统选择器/安全弹窗/认证器/密码框保留。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const android = (file) => read(`android/app/src/main/java/com/dshpocket/agent/${file}.kt`);
const core = (file) => read(`android/agent-core/src/main/kotlin/com/dshpocket/agent/core/${file}.kt`);

test('R17 shell host exposes task queries and cross-display moves with structured degrade', () => {
  const aidl = read('android/app/src/main/aidl/com/dshpocket/agent/background/IBackgroundDisplayService.aidl');
  assert.match(aidl, /int topTaskId\(int displayId\) = 11;/);
  assert.match(aidl, /String packageOfTask\(int taskId\) = 12;/);
  assert.match(aidl, /int displayOfTask\(int taskId\) = 13;/);
  assert.match(aidl, /String moveTaskToDisplay\(int taskId, int targetDisplayId\) = 14;/);
  // Existing surface stays compatible.
  assert.match(aidl, /void injectTap\(int displayId, int x, int y\) = 10;/);
  assert.match(aidl, /void destroy\(\) = 16777114;/);

  const userService = android('background/BackgroundDisplayUserService');
  assert.match(userService, /override fun topTaskId\(displayId: Int\): Int/);
  assert.match(userService, /override fun packageOfTask\(taskId: Int\): String\?/);
  assert.match(userService, /override fun displayOfTask\(taskId: Int\): Int/);
  assert.match(userService, /override fun moveTaskToDisplay\(taskId: Int, targetDisplayId: Int\): String/);
  // System API first, parameter-array am fallback, no shell interpolation.
  assert.match(userService, /getMethod\("moveRootTaskToDisplay", Int::class\.java, Int::class\.java\)/);
  assert.match(userService, /"\/system\/bin\/am", "display", "move-stack", taskId\.toString\(\), targetDisplayId\.toString\(\)/);
  assert.match(userService, /return if \(unsupported\) "UNSUPPORTED" else "FAILED: "/);
  // Moves are confined to the main display and OUR virtual displays.
  assert.match(userService, /if \(!displays\.containsKey\(targetDisplayId\)\) return "REJECTED: unknown target display"/);
  assert.match(userService, /if \(taskId <= 0\) return "REJECTED: invalid task"/);
  assert.match(userService, /if \(taskById\(taskId\) == null\) return "TASK_GONE"/);

  const controller = android('background/BackgroundDisplayController');
  assert.match(controller, /fun topTaskId\(displayId: Int\): Int/);
  assert.match(controller, /fun packageOfTask\(taskId: Int\): String\?/);
  assert.match(controller, /fun displayOfTask\(taskId: Int\): Int/);
  assert.match(controller, /fun moveTaskToDisplay\(taskId: Int, targetDisplayId: Int\): String/);
  assert.match(controller, /"BACKGROUND_DISPLAY_UNAVAILABLE"/);
});

test('R17 takeover state machine covers every stage and terminal outcome', () => {
  const takeover = core('VirtualDisplayTakeover');
  assert.match(takeover, /enum class Stage \{ NONE, WAITING, HANDED_OVER \}/);
  assert.match(takeover, /enum class Outcome \{ HANDED_BACK, USER_FINISHED, SKIPPED, DISPLAY_RESET, CANCELLED \}/);
  assert.match(takeover, /enum class Problem \{ MOVE_TO_MAIN_UNSUPPORTED, MOVE_TO_MAIN_FAILED, MOVE_BACK_FAILED, TASK_GONE \}/);
  assert.match(takeover, /fun handOver\(\): State/);
  assert.match(takeover, /fun handBack\(\): State/);
  assert.match(takeover, /fun finishedMyself\(\): State/);
  assert.match(takeover, /fun skip\(\): State/);
  assert.match(takeover, /fun resetDisplay\(\): State/);
  assert.match(takeover, /fun cancel\(\): State/);
  // Unsupported ROMs keep WAITING with a structured degrade state.
  assert.match(takeover, /Move\.UNSUPPORTED -> state\.copy\(/);
  assert.match(takeover, /moveSupported = false, problem = Problem\.MOVE_TO_MAIN_UNSUPPORTED/);
  // A closed task is reported honestly instead of deadlocking.
  assert.match(takeover, /problem = Problem\.TASK_GONE, outcome = Outcome\.USER_FINISHED/);
  // Cancel never pulls a handed-over task off the main display.
  const cancelBody = takeover.slice(takeover.indexOf('fun cancel()'), takeover.indexOf('fun outcomeNote()'));
  assert.doesNotMatch(cancelBody, /moveTaskToDisplay/);

  const runtime = android('AgentRuntime');
  assert.match(runtime, /private var handoffTakeover: VirtualDisplayTakeover\? = null/);
  assert.match(runtime, /fun handoffTakeOver\(expectedRun: String\? = null\): JSONObject/);
  assert.match(runtime, /fun handoffHandBack\(expectedRun: String\? = null\): JSONObject/);
  assert.match(runtime, /fun handoffFinishedMyself\(expectedRun: String\? = null\): JSONObject/);
  assert.match(runtime, /fun handoffSkip\(expectedRun: String\? = null\): JSONObject/);
  assert.match(runtime, /fun handoffResetDisplay\(expectedRun: String\? = null\): JSONObject/);
  assert.match(runtime, /fun handoffPauseToMain\(expectedRun: String\? = null\): JSONObject/);
  assert.match(runtime, /handoffTakeover = VirtualDisplayTakeover\(/);
  assert.match(runtime, /PhoneBridge\.setTakeoverHandedOver\(!stopped && takeover\?\.handedOver == true\)/);
  // Stale screen fingerprints are cleared before the loop re-reads.
  assert.match(runtime, /ScreenGuard\.reset\(\)/);
  // Stop cancels the takeover without yanking the task back.
  assert.match(runtime, /handoffTakeover\?\.cancel\(\)/);
  // Snapshot carries the full pendingHandoff contract.
  for (const field of ['stage', 'taskId', 'packageName', 'inBackgroundDisplay', 'moveSupported', 'problem']) {
    assert.match(runtime, new RegExp('\\.put\\(\\s*"' + field + '"'), `snapshot field ${field}`);
  }

  const tools = android('PhoneTools');
  assert.match(tools, /fun lastOutcomeNote\(\): String\? = null/);
  assert.match(tools, /"HANDOFF_COMPLETE" \+ if \(note != null\) ": \$note" else ""/);
});

test('R17 in-app and overlay cards offer the two-stage takeover interaction', () => {
  const agentTs = read('src/core/agent.ts');
  assert.match(agentTs, /stage\?: 'waiting' \| 'handed_over'/);
  assert.match(agentTs, /moveSupported\?: boolean/);
  assert.match(agentTs, /'MOVE_TO_MAIN_UNSUPPORTED'/);
  for (const method of ['handoffTakeOver', 'handoffHandBack', 'handoffFinishedMyself', 'handoffSkip', 'handoffResetDisplay', 'handoffPauseToMain']) {
    assert.ok(agentTs.includes(`controlRun('${method}', owner)`), `client method ${method} retains the originating run`);
  }

  const butler = read('src/screens/AgentButlerScreen.tsx');
  assert.match(butler, /handoffHandedOver/);
  assert.match(butler, /HANDOFF_PROBLEM_HINTS/);
  for (const label of ['我来处理', '跳过', '重置副屏', '处理好了', '我自己做完了', '暂停副屏去主屏']) {
    assert.ok(butler.includes(label), `butler button ${label}`);
  }
  assert.match(butler, /handoffAction\('takeOver'\)/);
  assert.match(butler, /handoffAction\('handBack'\)/);
  assert.match(butler, /handoffAction\('resetDisplay'\)/);
  assert.match(butler, /handoffAction\('pauseToMain'\)/);

  const overlay = android('AgentOverlayController');
  for (const button of ['takeOverButton', 'skipButton', 'resetDisplayButton', 'pauseToMainButton', 'handBackButton', 'finishedMyselfButton']) {
    assert.ok(overlay.includes(button), `overlay button ${button}`);
  }
  assert.match(overlay, /moveHandoff \{ owner, run -> owner\.handoffTakeOver\(run\)/);
  assert.match(overlay, /moveHandoff \{ owner, run -> owner\.handoffHandBack\(run\)/);
  assert.match(overlay, /moveHandoff \{ owner, run -> owner\.handoffResetDisplay\(run\)/);
  assert.match(overlay, /ensureCard\(palette\)\s+renderedHandoff = runtime to run/);
  assert.match(overlay, /"handed_over"\) "等你处理完" else "请接管手机"/);
  assert.match(overlay, /MOVE_TO_MAIN_UNSUPPORTED/);

  const module = android('AgentModule');
  for (const method of ['handoffTakeOver', 'handoffHandBack', 'handoffFinishedMyself', 'handoffSkip', 'handoffResetDisplay', 'handoffPauseToMain']) {
    assert.ok(module.includes(`fun ${method}(promise: Promise)`), `module method ${method}`);
  }
});

test('R17 system authorization jumps release idle displays and never bypass dialogs', () => {
  const guard = core('DisplayDialogGuard');
  for (const pkg of ['com.miui.securitycenter', 'com.android.packageinstaller', 'com.google.android.packageinstaller', 'com.android.permissioncontroller', 'com.vivo.appfilter']) {
    assert.ok(guard.includes(pkg), `security package ${pkg}`);
  }
  assert.match(guard, /enum class AuthDecision \{ PROCEED, RELEASE_IDLE_DISPLAY, STOP_TASK_FIRST \}/);
  assert.match(guard, /agentTaskRunning -> AuthDecision\.STOP_TASK_FIRST/);
  assert.match(guard, /fun onVirtualDisplayWindow\(packageName: String\?, displayId: Int\): WindowVerdict/);
  assert.match(guard, /绝不会自动点击/);

  const module = android('AgentModule');
  assert.match(module, /fun prepareSystemAuthorization\(promise: Promise\)/);
  assert.match(module, /DisplayDialogGuard\.beforeSystemAuthorization\(running, before > 0\)/);
  assert.match(module, /private fun releaseIdleDisplayForSystemAuth\(\)/);
  // Defense in depth on the concrete system-setting openers.
  const wireless = module.slice(module.indexOf('fun openWirelessDebuggingSettings'), module.indexOf('fun backgroundFrame'));
  assert.match(wireless, /releaseIdleDisplayForSystemAuth\(\)/);
  const a11y = module.slice(module.indexOf('fun openAccessibilitySettings'), module.indexOf('fun openOverlaySettings'));
  assert.match(a11y, /releaseIdleDisplayForSystemAuth\(\)/);

  const screen = read('src/screens/BackgroundDisplayScreen.tsx');
  assert.match(screen, /prepareSystemAuthorization\(\)/);
  assert.match(screen, /prep\?\.action === 'blocked'/);
  assert.match(screen, /系统授权让位/);
  assert.match(screen, /绝不会自动点击或绕过任何系统确认弹窗/);

  const butler = read('src/screens/AgentButlerScreen.tsx');
  const openA11y = butler.slice(butler.indexOf('const openAccessibility'), butler.indexOf('const disableAutoStart'));
  assert.match(openA11y, /prepareSystemAuthorization\(\)/);

  const tools = android('PhoneTools');
  assert.match(tools, /DisplayDialogGuard\.isSystemSecurityPackage\(screen\.packageName\)/);
  assert.match(tools, /SYSTEM_DIALOG_ON_BACKGROUND/);
  assert.match(tools, /handoff\.await\(DisplayDialogGuard\.YIELD_HINT\)/);
});

test('R17 spill detection pulls ordinary arrivals back and leaves system windows for the user', () => {
  const policy = core('MainScreenSpillPolicy');
  assert.match(policy, /enum class Verdict \{ PULL_BACK, LEAVE_FOR_USER, IGNORE \}/);
  assert.match(policy, /if \(window\.handedOver\) return Verdict\.IGNORE/);
  assert.match(policy, /if \(kind\.leaveForUser\) return Verdict\.LEAVE_FOR_USER/);
  assert.match(policy, /systemSecurityDialog \|\| systemPicker \|\| authenticator \|\| passwordField/);
  assert.match(policy, /DEFAULT_WINDOW_MS = 3_000L/);

  const bridge = android('PhoneBridge');
  assert.match(bridge, /fun markBackgroundAction\(context: Context\)/);
  assert.match(bridge, /fun spillWindow\(/);
  assert.match(bridge, /fun setTakeoverHandedOver\(active: Boolean\)/);
  assert.match(bridge, /fun switchRunToMain\(\)/);
  assert.match(bridge, /if \(!runUsesBackground\(\) \|\| takeoverHandedOver\) return null/);

  const monitor = android('background/MainScreenSpillMonitor');
  assert.match(monitor, /MainScreenSpillPolicy\.decide\(/);
  assert.match(monitor, /controller\.moveTaskToDisplay\(top, window\.displayId\)/);
  assert.match(monitor, /DisplayDialogGuard\.isSystemSecurityPackage/);
  assert.match(monitor, /AccountManager\.get\(app\)\.authenticatorTypes/);
  assert.match(monitor, /sensitiveReason == "password field"/);
  // Only real main-screen user taps suppress a pull-back; injected virtual
  // display taps must never count as user navigation.
  assert.match(monitor, /if \(eventDisplay == 0\)/);
  assert.match(monitor, /DEBOUNCE_MS/);
  assert.match(monitor, /fun status\(\): JSONObject/);
  assert.match(monitor, /recentDecisions/);

  const service = android('OutpostAccessibilityService');
  assert.match(service, /MainScreenSpillMonitor\.onAccessibilityEvent\(this, event\)/);
  // Accessibility-mediated actions open the spill window too, not only the
  // shell injection handlers (ACTION_CLICK taps never reach the shell layer).
  const a11yMarks = service.match(/PhoneBridge\.markBackgroundAction\(this\)/g) ?? [];
  assert.ok(a11yMarks.length >= 4, `a11y action marks: ${a11yMarks.length}`);

  const controller = android('background/BackgroundDisplayController');
  // Every secondary-display action opens the short spill window.
  const marks = controller.match(/PhoneBridge\.markBackgroundAction\(react\)/g) ?? [];
  assert.ok(marks.length >= 6, `action marks: ${marks.length}`);

  const module = android('AgentModule');
  assert.match(module, /fun backgroundTaskInfo\(taskId: Double, promise: Promise\)/);
  assert.match(module, /fun backgroundSpillStatus\(promise: Promise\)/);
});

test('R17 keeps the three iron rules intact while adding takeover', () => {
  const policy = core('ActionSafetyPolicy');
  assert.match(policy, /PASSWORD_FIELD_BLOCKED/);
  assert.match(policy, /SELF_UI_WRITE_DENIED/);
  assert.match(policy, /PAYMENT_HARD_DENIED/);
  const runtime = android('AgentRuntime');
  assert.match(runtime, /re-evaluate C2 payment hard-deny right before execution/);
  // The takeover move path never auto-clicks anything: it only moves tasks.
  const userService = android('background/BackgroundDisplayUserService');
  const moveBody = userService.slice(userService.indexOf('override fun moveTaskToDisplay'));
  assert.doesNotMatch(moveBody, /input touchscreen|injectTap|ACTION_CLICK/);
});

test('handoff completion owns its slot through the move and spill rechecks the live display window', () => {
  const runtime = android('AgentRuntime');
  assert.equal(runtime.split('pendingHandoff?.takeIf { handoffResume == null && !stopped }').length - 1, 2);
  assert.match(runtime,/if \(handoffMoving\) return error\("HANDOFF_BUSY"\)/);
  assert.match(runtime,/while \(handoffMoving\) controlChanged\.await\(\)/);
  assert.match(runtime,/val ready = controller\.startAndWait[\s\S]*!ready\.optBoolean\("connected"\)\) return@completeHandoff false/);
  assert.match(android('background/MainScreenSpillMonitor'), /controller\.topTaskId\(0\) != top[\s\S]*PhoneBridge\.spillWindow\(\) != window[\s\S]*controller\.moveTaskToDisplay/);
});

test('an approved phone node keeps its identity until that call finishes', () => {
  const runtime = android('AgentRuntime');
  const approval = runtime.slice(runtime.indexOf('private fun awaitApproval'), runtime.indexOf('private fun acquirePhone'));
  assert.match(approval, /approvalBoundCall = request\.call\.takeIf \{ result == ApprovalDecision\.ALLOW_ONCE && approvalBoundElement \}/);
  assert.doesNotMatch(approval.slice(approval.indexOf('pending = null')), /approvalNodeIdentity = null|approvalBoundElement = false/);
  assert.match(runtime, /approvalBoundCall === call[\s\S]*?ApprovalNodeBinding\.decision\(approvalNodeIdentity, live\)/);
  assert.match(runtime, /override fun onToolFinished[\s\S]*?if \(approvalBoundCall\?\.id == call\.id\) \{\s*approvalBoundCall = null/);
});
