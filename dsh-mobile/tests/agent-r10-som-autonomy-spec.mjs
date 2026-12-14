import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { APPROVAL_MODE_OPTIONS } from '../src/core/agentR4.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const android = (file) => read(`android/app/src/main/java/com/dshpocket/agent/${file}.kt`);

function section(source, start, end) {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `missing section start ${start}`);
  const until = source.indexOf(end, from + start.length);
  assert.ok(until >= 0, `missing section end ${end}`);
  return source.slice(from, until);
}

test('approval settings describe browsing autonomy, restricted actions, and strict confirmation', () => {
  const strict = APPROVAL_MODE_OPTIONS.find(({ value }) => value === 'strict');
  const balanced = APPROVAL_MODE_OPTIONS.find(({ value }) => value === 'balanced');
  assert.match(strict.summary, /屏幕点击.*文字输入.*逐次确认/);
  assert.match(balanced.summary, /自动执行本地可逆操作、第三方 App 内常规浏览\/导航\/详情点击和搜索框短查询输入/);
  assert.match(balanced.summary, /外发、发布、删除、账号安全设置、外链、聊天\/评论\/表单输入和坐标点击仍需确认/);
  assert.match(balanced.summary, /系统敏感页需人工接管，支付类操作一律禁止/);
  const settings = read('src/screens/AgentSettingsScreen.tsx');
  assert.match(settings, /APPROVAL_MODE_OPTIONS\.map/);
  assert.match(settings, /\{option\.summary\}/);
  assert.match(settings, /三档模式都永不执行真实付钱/);
  assert.match(settings, /完全访问已开启/);
  assert.doesNotMatch(settings, /屏幕点击与外链打开无论何种模式/);
});

test('only a successfully rendered SoM image publishes the same screen fingerprint as phone_screen', () => {
  const tool = section(android('PhoneTools'), 'private class PhoneScreenshotTool', 'private class PhoneTapXyTool');
  assert.match(tool, /"annotate"\s+to\s+mapOf\("type"\s+to\s+"boolean",\s+"default"\s+to\s+true\)/);
  assert.match(tool, /call\.arguments\["annotate"\] as\? Boolean \?: true/);
  assert.match(tool, /captureGuard\(screen\)[\s\S]*captureScreenshot\(context, recordCoordinates = false\)[\s\S]*captureGuard\(after\)[\s\S]*SomScreenshotRenderer\.redact[\s\S]*PhoneBridge\.rememberShot/);
  assert.match(tool, /fingerprintOf\(screen\) != [\w.]+fingerprintOf\(after\)[\s\S]*return ToolOutput\(ToolStatus.ERROR, "SCREEN_CHANGED_DURING_CAPTURE[\s\S]*if \(annotate && screen\.error == null\)[\s\S]*SomScreenshotRenderer\.render\(shot, screen\)/);
  assert.match(tool, /annotated\?\.jpegBytes \?: original/);
  assert.match(tool, /if \(annotated != null\)\s*\{\s*PhoneBridge\.publishScreen\(screen, annotated\.elementIds\)[\s\S]*annotated\.legend/);
  assert.match(tool, /isPaymentPackage\(screen\.packageName\)[\s\S]*PAYMENT_HARD_DENIED/);
  assert.match(tool, /if \(screen\.sensitive\)[\s\S]*SensitiveEscapePolicy\.sensitiveDenial/);
  const bridge = android('PhoneBridge');
  assert.match(bridge, /SENSITIVE_PACKAGES = setOf\([\s\S]*?"com\.vivo\.appfilter"/);
  assert.match(bridge, /fun publishScreen\(snapshot: PhoneSnapshot, markedIds: Set<String>\? = null\)\s*\{\s*lastPublished = snapshot\s*ScreenGuard\.publish\(OutpostAccessibilityService\.fingerprintOf\(snapshot\), markedIds\)/);
  assert.match(android('background/BackgroundDisplayController'), /latestVisionTimestampNs in requestedAt\.\.System\.nanoTime\(\)/);
  assert.match(android('AgentRuntime'), /ScreenGuard\.beginModelTurn\(\)[\s\S]*?delegate\.complete\(request/);
  assert.match(bridge, /fun screenJson\(snapshot: PhoneSnapshot\)[\s\S]*?publishScreen\(snapshot\)/);
  for (const field of ['hintText', 'resourceId']) {
    assert.match(bridge, new RegExp(`\\.put\\("${field}", element\\.${field}\\)`));
  }
  const renderer = android('SomScreenshotRenderer');
  for (const operation of ['SomOverlayPlanner.plan', 'BitmapFactory.decodeByteArray', 'Canvas(bitmap)', 'Bitmap.CompressFormat.JPEG']) {
    assert.ok(renderer.includes(operation), operation);
  }
});

test('live target metadata feeds both policy checks and autonomy stays on the verified node', () => {
  const runtime = android('AgentRuntime');
  const context = section(runtime, 'private fun buildSafetyContext', 'private fun evaluateActionSafety');
  assert.match(context, /snapshotSummary\(displayId\)/);
  assert.match(context, /!elementId\.isNullOrBlank\(\).*firstOrNull \{ it\.id == elementId \}/);
  for (const field of [
    'targetResolved = !elementId.isNullOrBlank() && el != null',
    'targetClassName = el?.className', 'targetHintText = el?.hintText', 'targetResourceId = el?.resourceId',
    'targetClickable = el?.clickable == true', 'targetEditable = el?.editable == true',
    'targetPassword = el?.isPassword == true', 'else snap?.sensitive == true',
    'screenSensitiveReason = snap?.sensitiveReason', 'sensitiveScreenPackage = PhoneBridge.isSensitivePackage(snap?.packageName)',
  ]) assert.ok(context.includes(field), field);
  assert.match(runtime, /preExecute = [\s\S]*?evaluateActionSafety\(tool, call\)[\s\S]*?Tier\.HARD_DENY/);
  assert.match(runtime, /safetyPolicy = [\s\S]*?evaluateActionSafety\(tool, call\)/);
  const tools = android('PhoneTools');
  assert.match(tools, /executeTap\(\s*call,\s*autonomous = verdict\.tier == ActionSafetyPolicy\.Tier\.AUTONOMOUS,\s*weChatSend = verdict\.code == ActionSafetyPolicy\.WECHAT_FILE_TRANSFER_AUTONOMOUS,/);
  assert.ok(tools.includes('executeType(call, autonomous = verdict.tier == ActionSafetyPolicy.Tier.AUTONOMOUS)'));
  for (const method of ['executeTap', 'executeType']) {
    assert.match(tools, new RegExp(`private fun ${method}[^\\n]*\\n\\s*val before = PhoneBridge\\.stableSnapshot\\(\\)\\s+guard\\(handoff, before\\)`));
  }
  const service = android('OutpostAccessibilityService');
  const tap = section(service, 'fun tap(', 'fun resolveDisplaySize');
  // R16: the autonomous branch still veto-checks the exact node first; the
  // coordinate/shell fallback layers may only run after that verification.
  const restrictedTap = section(tap, 'if (autonomous) {', 'val fallback = tapWithFallback');
  assert.match(restrictedTap, /autonomousVeto[\s\S]*tapActionRestriction[\s\S]*TAP_NEEDS_FALLBACK[\s\S]*ACTION_CLICK/);
  assert.doesNotMatch(restrictedTap, /dispatchGesture/);
  assert.match(tap, /val fallback = tapWithFallback\(node, displayId\)[\s\S]*OK_SHELL/);
  const type = section(service, 'fun type(', '// P6-next candidate 1: pure gate');
  const restrictedType = type.slice(type.indexOf('if (autonomous) {'));
  assert.match(restrictedType, /autonomousVeto[\s\S]*performSetText\(node, text\)/);
  assert.doesNotMatch(restrictedType, /pasteText|backgroundText|customInputFallback|ACTION_CLICK/);
  assert.match(service, /ScreenGuard\.isStaleForElement\(fingerprintOf\(screen\), elementId\)/);
});

test('every Agent TSX file stays isolated from the DSH AppContext', () => {
  function walk(dir) {
    const paths = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) paths.push(...walk(file));
      else if (/^Agent.*\.tsx$/.test(entry.name)) paths.push(file);
    }
    return paths;
  }
  const files = walk(fileURLToPath(new URL('../src/', import.meta.url)));
  assert.ok(files.some((file) => file.endsWith('AgentSettingsScreen.tsx')));
  for (const file of files) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /\b(?:useApp|AppContext)\b/, file);
  }
});
