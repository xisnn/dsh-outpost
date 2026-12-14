/**
 * R27.13 副屏资料搜索验收门禁。
 *
 * 守七件事：
 *   1. 增量读屏回执：动作结果自带 treeChanges（updated 给路径与新属性或整棵子树，removed 给消失的路径），
 *      只有显式 observe 才给按窗口分组的全量 tree；
 *   2. 树质量驱动的读字：够用或受保护不读字、判不准先读字、补出 3 行以上判 partial，
 *      读字只补树里没有的字并剔除认错行与密码框区域；
 *   3. 视觉双角色：describe 四段固定且只描述不建议，locate 回 0-1000 bbox 加 seen 文字或 null，
 *      两者只给看图模型且不带工具，受保护页与付款页不传；
 *   4. 只在树不够用时附图，截图按工具调用产生，超上限把最早的换成占位；
 *   5. 证据账本与答案核查：助手自己打的字、自己写过的文件读回来、接管后读到的输入框内容不作证据，
 *      核查器与预测核对共用同一套账本与筛选规则；
 *   6. 不可逆动作硬拒扩展、付款永不放行、数字键盘单独拦截、同意一次只放行紧接着匹配的一步；
 *   7. 资料研究写入独立 system-quick-inbox 且强制 excludeFromMemory，不污染人工会话与记忆索引。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const core = (name) => read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/' + name);
const app = (name) => read('android/app/src/main/java/com/dshpocket/agent/' + name);

const treeDiff = core('ScreenTreeDiff.kt');
const treeQuality = core('TreeQuality.kt');
const visionRoles = core('VisionRoles.kt');
const evidence = core('EvidenceLedger.kt');
const grounding = core('AnswerGrounding.kt');
const irreversible = core('IrreversibleActionPolicy.kt');
const pageBudget = core('PageBudget.kt');
const fallback = core('ScreenReadFallback.kt');
const diagnosis = core('ScreenDiagnosis.kt');
const stall = core('StallBreaker.kt');
const execution = core('ExecutionOrder.kt');
const audit = core('RunAuditTrail.kt');
const taskCard = core('TaskCard.kt');
const research = core('ResearchCollector.kt');
const shots = core('ScreenshotHistory.kt');
const safetyPolicy = core('ActionSafetyPolicy.kt');

const phoneTools = app('PhoneTools.kt');
const receipts = app('PhoneTreeReceipts.kt');
const visionTools = app('PhoneVisionTools.kt');
const collectTool = app('ResearchCollectTool.kt');
const a11y = app('OutpostAccessibilityService.kt');
const runtime = app('AgentRuntime.kt');
const threadStore = app('AgentThreadStore.kt');

test('1. 增量读屏回执：treeChanges 给路径与新属性或整棵子树，removed 给消失的路径', () => {
  assert.match(treeDiff, /fun pathOf\(windowId: Int, childIndexes: List<Int>\): String/);
  assert.match(treeDiff, /listOf\("w" \+ windowId\) \+ childIndexes\.map \{ it\.toString\(\) \}\)\.joinToString\("\/"\)/);
  assert.match(treeDiff, /val subtree: List<Node>\? = null,/);
  assert.match(treeDiff, /data class Updated\(/);
  assert.match(treeDiff, /val changed = now\.filter \{ \(key, value\) -> then\[key\] != value \}/);
  assert.match(treeDiff, /val removedRoots = before\.map \{ it\.path \}/);
  assert.match(treeDiff, /fun fullTreeJson\(nodes: List<Node>\): JsonObject/);
  assert.match(treeDiff, /put\("w" \+ windowId, buildJsonArray/);

  assert.match(receipts, /fun observe\(snapshot: PhoneSnapshot\): String/);
  assert.match(receipts, /ScreenTreeDiff\.fullTreeJson\(nodes\)\.toString\(\)/);
  assert.match(phoneTools, /result\.put\("tree", org\.json\.JSONObject\(PhoneTreeReceipts\.observe\(fresh\)\)\)/);
  assert.match(phoneTools, /json\.put\("treeChanges", org\.json\.JSONObject\(PhoneTreeReceipts\.changes\(screen\)\.toJson\(\)\.toString\(\)\)\)/);

  assert.match(a11y, /val rootPath = "w" \+ root\.windowId/);
  assert.match(a11y, /path \+ "\/" \+ index\)/);

  assert.match(runtime, /you do not need to observe after every action/);
  assert.match(runtime, /Observe only when the target is missing or ambiguous/);
});

test('2. 树质量驱动的读字：够用或受保护不读字，判不准先读字，补出 3 行以上判 partial', () => {
  assert.match(treeQuality, /val readsText: Boolean get\(\) = decision == Decision\.UNCERTAIN/);
  assert.match(treeQuality, /Decision\.PROTECTED/);
  assert.match(treeQuality, /enum class Decision \{/);
  assert.match(treeQuality, /if \(input\.hasPasswordNode\) return Assessment\(Decision\.PROTECTED/);
  assert.match(treeQuality, /if \(input\.paymentPackage\) return Assessment\(Decision\.PROTECTED/);
  assert.match(treeQuality, /if \(input\.protectedScreen\) return Assessment\(Decision\.PROTECTED/);
  assert.match(treeQuality, /if \(!input\.complete\) return Assessment\(Decision\.UNCERTAIN/);
  assert.match(treeQuality, /if \(input\.pixelOnlySurface\) return Assessment\(Decision\.UNCERTAIN/);
  assert.match(treeQuality, /if \(input\.nodeCount == 0\) return Assessment\(Decision\.UNCERTAIN/);
  assert.match(treeQuality, /if \(distinct >= SUFFICIENT_LABELS\) return Assessment\(Decision\.SUFFICIENT/);
  assert.match(treeQuality, /const val PARTIAL_LINE_THRESHOLD = 3/);
  assert.match(treeQuality, /val status = if \(kept\.size >= PARTIAL_LINE_THRESHOLD\) Status\.PARTIAL else Status\.OK/);
  assert.match(treeQuality, /fun misrecognized\(text: String\): Boolean/);
  assert.match(treeQuality, /if \(passwordRegions\.any\(region::overlaps\)\) continue/);

  assert.match(phoneTools, /result\.put\("visibleText", org\.json\.JSONArray\(supplement\.visibleText\)\)/);
  assert.match(phoneTools, /result\.put\("textStatus", supplement\.status\.name\.lowercase\(\)\)/);
  assert.match(phoneTools, /val lines = if \(assessment\.readsText\) PhoneOcr\.supplement\(context, screen, true\) else null/);
  assert.match(treeQuality, /enum class Status \{ OK, PARTIAL, EMPTY, ILLEGIBLE, TIMEOUT, UNAVAILABLE, FAILED \}/);
});

test('3. 视觉双角色：describe 四段只描述不建议，locate 回 bbox 加 seen 或 null，只给看图模型且不带工具', () => {
  assert.match(visionRoles, /const val DESCRIBE_SECTIONS = "SCREEN \/ INTERACTIVE \/ NOTABLE \/ CLUES"/);
  assert.match(visionRoles, /Describe only\. Do not advise, do not propose actions, do not judge what to tap\./);
  assert.match(visionRoles, /const val MAX_INTERACTIVE_LINES = 15/);
  assert.match(visionRoles, /const val MAX_CLUE_LINES = 2/);
  assert.match(visionRoles, /const val COORDINATE_SPACE = 1000/);
  assert.match(visionRoles, /bbox_2d/);
  assert.match(visionRoles, /answer exactly null/);
  assert.match(visionRoles, /fun parseConfirm\(raw: String\): Boolean\?/);
  assert.match(visionRoles, /fun request\(role: Role, image: ModelImagePart, target: String\? = null\): ModelRequest/);
  assert.match(visionRoles, /tools = emptyList\(\),/);
  assert.match(visionRoles, /ActionSafetyPolicy\.isPaymentPackage\(packageName\) -> "PAYMENT_HARD_DENIED"/);
  assert.match(visionRoles, /hasPasswordNode -> "PROTECTED_SCREEN"/);
  assert.match(visionTools, /this screen is never shown to the vision model/);
});

test('4. 只在树不够用时附图：截图按工具调用产生，超上限把最早的换成占位', () => {
  assert.match(shots, /fun shouldAttach\(treeGoodEnough: Boolean, protectedScreen: Boolean, paymentPackage: Boolean\): Boolean =/);
  assert.match(shots, /!treeGoodEnough && !protectedScreen && !paymentPackage/);
  assert.match(shots, /const val CAPTURE_TRIGGER = "tool_call"/);
  assert.match(shots, /while \(live > maxImages\) \{/);
  assert.match(shots, /placeholder = true/);
  assert.match(shots, /const val RECALLABLE = 20/);
  assert.match(shots, /fun recall\(id: String\): ModelImagePart\?/);
  assert.match(visionTools, /PhoneBridge\.captureScreenshot\(context, recordCoordinates = false\)/);
  assert.doesNotMatch(visionTools, /Handler|postDelayed|Timer|scheduleAtFixedRate/);
});

test('5. 证据账本：三类内容不作证据，核查器与预测核对共用同一套账本与筛选规则', () => {
  assert.match(evidence, /enum class Source \{ SCREEN, WEB, COMMAND, FILE, TOOL \}/);
  assert.match(evidence, /fun redact\(text: String\): String/);
  assert.match(evidence, /fun limitFor\(source: Source\): Int/);
  assert.match(evidence, /entries\.removeAll \{ normalize\(it\.text\) == key \}/);
  assert.match(evidence, /while \(entries\.size > maxEntries\) entries\.removeFirst\(\)/);
  assert.match(evidence, /while \(entries\.size > 1 && totalChars\(\) > maxChars\) entries\.removeFirst\(\)/);
  assert.match(evidence, /fun noteTyped\(text: String\)/);
  assert.match(evidence, /"assistant_typed"/);
  assert.match(evidence, /fun noteWrittenPath\(path: String\)/);
  assert.match(evidence, /"assistant_written_file"/);
  assert.match(evidence, /fun noteTakeover\(active: Boolean = true\)/);
  assert.match(evidence, /if \(fromInputField && takeoverActive\) return "user_takeover_input"/);

  assert.match(grounding, /val byFact = all\.filter \{ entry ->/);
  assert.match(grounding, /val byOrigin = mentionedOrigins/);
  assert.match(grounding, /val recent = all\.takeLast\(ledger\.recentForAnswer\)/);
  assert.match(grounding, /fun verify\(ledger: EvidenceLedger, answer: String\): Check = check\(ledger, answer\)/);
  assert.match(grounding, /fun predictiveCheck\(ledger: EvidenceLedger, draft: String\): Check = check\(ledger, draft\)/);
});

test('6. 不可逆动作硬拒扩展：新增词表、付款永不放行、数字键盘单独拦截、同意一次只放行一步', () => {
  for (const word of ['评论', '回复', '转发', '关注', '分享', '私信', '下载', '踩', 'AI 解析', '继续追问']) {
    assert.ok(irreversible.includes('"' + word + '"'), '拒绝词表缺少 ' + word);
  }
  assert.match(irreversible, /const val PAYMENT_DENIED = "PAYMENT_HARD_DENIED"/);
  assert.match(irreversible, /paymentPackage -> PAYMENT_DENIED/);
  assert.match(irreversible, /const val NUMERIC_KEYPAD_DENIED = "NUMERIC_KEYPAD_EDIT_DENIED"/);
  assert.match(irreversible, /fun isNumericKeypadEditing\(editable: Boolean, keypadPresent: Boolean, labels: List<String\?>\): Boolean/);
  assert.match(safetyPolicy, /IrreversibleActionPolicy\.NUMERIC_KEYPAD_DENIED/);
  assert.match(irreversible, /fun trimForReadOnly\(toolNames: Collection<String>\): List<String>/);
  assert.match(irreversible, /val WRITE_TOOLS: Set<String>/);
  assert.match(safetyPolicy, /ctx\.readOnlyRun && ctx\.toolName in setOf/);
  assert.match(safetyPolicy, /IrreversibleActionPolicy\.isIrreversibleActionTarget\(ctx\.semanticLabels\(\)\)/);
  assert.match(irreversible, /class OneShotConsent/);
  assert.match(irreversible, /if \(current\.digest != digestArguments\(arguments\)\) return IRREVERSIBLE_DENIED/);
  assert.match(irreversible, /if \(current\.screenFingerprint != screenFingerprint\) return IRREVERSIBLE_DENIED/);
});

test('7. 资料研究编排写入独立收集箱，强制 excludeFromMemory', () => {
  assert.match(research, /enum class Phase \{ INTENT, LAUNCH, SEARCH, BROWSE, DETAIL, EVIDENCE, INBOX \}/);
  assert.match(research, /const val INBOX_SESSION_ID = "system-quick-inbox"/);
  assert.match(research, /return InboxMessage\(INBOX_SESSION_ID, body\.trimEnd\(\), excludeFromMemory = true\)/);
  assert.match(threadStore, /const val QUICK_INBOX_ID = "system-quick-inbox"/);
  assert.match(collectTool, /EvidenceLedger\.Source\.SCREEN/);
  assert.match(collectTool, /write\(message\)/);
  assert.match(collectTool, /put\("excludeFromMemory", message\.excludeFromMemory\)/);
  assert.match(runtime, /thread\.appendResearchInbox\(message\.text\)/);
  assert.match(threadStore, /fun appendResearchInbox\(text: String\)/);
  assert.match(runtime, /then call research_collect/);
});

test('8. 页数预算与用户打断、停止兜底、屏幕诊断、停滞熔断、唯一执行入口与任务卡', () => {
  assert.match(pageBudget, /const val PAGE_LIMIT = "page_limit"/);
  assert.match(pageBudget, /const val SCREEN_LIMIT = "screen_change_limit"/);
  assert.match(pageBudget, /used:/);
  assert.match(pageBudget, /cap:/);
  assert.match(pageBudget, /enum class DwellOutcome \{ ELAPSED, INTERRUPTED, CANCELLED \}/);
  assert.match(pageBudget, /Signal\.USER_MESSAGE -> return DwellOutcome\.INTERRUPTED/);

  assert.match(fallback, /const val REREAD_DELAY_MS = 300L/);
  assert.match(fallback, /const val EMPTY_READ_LIMIT = 2/);
  assert.match(fallback, /empty && attemptsSoFar < EMPTY_READ_LIMIT/);
  assert.match(fallback, /Plan\(Route\.VISION, "unavailable", DO_NOT_RELAUNCH\)/);
  assert.match(fallback, /do not launch the app again, use vision/);
  assert.match(fallback, /method = "tap_then_clipboard_paste"/);
  assert.match(fallback, /fun verifyPaste\(before: String, after: String, expected: String\): PasteCheck/);
  assert.match(fallback, /video and live screens are never paused/);
  assert.match(fallback, /fun refusesPause\(label: String\?\): Boolean/);

  assert.match(diagnosis, /const val NEEDS_HUMAN = "NEEDS_HUMAN"/);
  assert.match(diagnosis, /fun diagnose\(/);
  assert.match(diagnosis, /hasPasswordNode: Boolean,/);
  assert.match(diagnosis, /paymentPackage: Boolean = false,/);
  assert.match(diagnosis, /fun diagnoseWeb\(/);
  assert.match(diagnosis, /bodyText: String/);
  assert.match(diagnosis, /black_frame/);

  assert.match(stall, /enum class Kind \{ NO_EFFECT, CIRCLING, REREAD, FAILURE \}/);
  assert.match(stall, /"STALL_NO_EFFECT"/);
  assert.match(stall, /"STALL_CIRCLING"/);
  assert.match(stall, /"STALL_REREAD"/);
  assert.match(stall, /"STALL_CONSECUTIVE_FAILURE"/);

  for (const stage of ['GUARDS', 'SCREEN_GATE', 'IRREVERSIBLE_AND_CONSENT', 'EXECUTE', 'GUARD_VERIFY', 'RUN_RECORD']) {
    assert.ok(execution.includes(stage + ','), '固定顺序缺少 ' + stage);
  }
  assert.match(execution, /fun appListCheck\(allowed: Set<String>, before: String\?, after: String\?\): String\?/);
  assert.match(execution, /fun selfUiCheck\(targetPackage: String\?, ownPackage: String\?\): String\?/);
  assert.match(execution, /fun resolvedTargetCheck\(resolved: Boolean\): String\?/);

  assert.match(taskCard, /enum class Foreground \{ RUNNING, QUEUED, NEEDS_YOU, DONE, FAILED, CANCELLED \}/);
  for (const state of ['WAITING_TAKEOVER,', 'WAITING_INPUT,', 'WAITING_CONFIRM,']) {
    assert.ok(taskCard.includes(state), '底层状态缺少 ' + state);
  }
  assert.match(taskCard, /fun stopVisible\(busy: Boolean, composerEmpty: Boolean\): Boolean = busy && composerEmpty/);
  assert.match(taskCard, /fun stopSummary\(\): String/);
  assert.match(taskCard, /fun drawsInConversation\(state: Underlying\): Boolean/);

  assert.match(audit, /fun approval\(step: Int, tool: String, decision: String/);
  assert.match(audit, /const val MASK = "\*\*\*"/);
  assert.match(audit, /fun replay\(screenshotIds: List<String>\): Replay/);
  assert.match(audit, /const val SPEED_HALF = 0\.5/);
  assert.match(audit, /const val SPEED_DOUBLE = 2\.0/);
  assert.match(audit, /ExportManifest\(listOf\("run\.jsonl", "logs\/"\)\)/);
});

test('9. 新增与改动的代码 0 匹配外部参考项目名，且不削弱既有铁律', () => {
  const touched = [
    treeDiff, treeQuality, visionRoles, evidence, grounding, irreversible, pageBudget,
    fallback, diagnosis, stall, execution, audit, taskCard, research, shots,
    safetyPolicy, phoneTools, receipts, visionTools, collectTool, a11y, runtime, threadStore,
  ].join('\n');
  const banned = ['Mi' + 'ka', 'mi' + 'ka', 'wang' + 'zan101', 'com.wang' + 'zan'];
  // The banned identifiers are assembled at runtime so this file itself contains no literal.
  for (const name of banned) {
    assert.ok(!touched.includes(name), '出现了外部参考项目标识');
  }
  assert.match(safetyPolicy, /"PAYMENT_HARD_DENIED"/);
  assert.match(safetyPolicy, /"PASSWORD_FIELD_BLOCKED"/);
  assert.match(safetyPolicy, /"SELF_UI_WRITE_DENIED"/);
  assert.match(safetyPolicy, /if \(ctx\.selfScreen && ctx\.toolName in INTERACTION_TOOLS\)/);
  const spec = read('tests/android-jvm-tests-ci-spec.mjs');
  for (const name of [
    'R2713ScreenReadTest.kt', 'R2713VisionAndEvidenceTest.kt',
    'R2713SafetyAndBudgetTest.kt', 'R2713ResearchAndTaskTest.kt',
  ]) {
    assert.ok(spec.includes(name), 'CI spec 未登记 ' + name);
  }
});
