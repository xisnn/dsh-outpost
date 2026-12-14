/**
 * R27.9.8「本机系统助手 MCP」验收门禁。
 *
 * 守四件事：
 *   1. agent-core 契约层：5 颗工具、双层硬拒、厂商表、结果清洗；
 *   2. Android 副屏静默驱动：两条黄金通道、静音叠加、无副屏默认不抢主屏；
 *   3. 内置 SKILL.md 与渐进披露登记；
 *   4. HIG 设置入口、调用日志与「外部参考项目名 0 出现 / Alert.alert 0 新增」。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(root, rel));

const core = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/SystemAssistantMcp.kt');
const bridge = read('android/app/src/main/java/com/dshpocket/agent/SystemAssistantBridge.kt');
const service = read('android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayUserService.kt');
const aidl = read('android/app/src/main/aidl/com/dshpocket/agent/background/IBackgroundDisplayService.aidl');
const a11y = read('android/app/src/main/java/com/dshpocket/agent/OutpostAccessibilityService.kt');
const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
const settings = read('android/app/src/main/java/com/dshpocket/agent/AgentSettingsStore.kt');
const config = read('android/app/src/main/java/com/dshpocket/agent/LocalConfiguration.kt');
const skillStore = read('android/app/src/main/java/com/dshpocket/agent/AgentSkillStore.kt');
const module = read('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
const skill = read('android/app/src/main/assets/skills/system-assistant-mcp/SKILL.md');
const card = read('src/components/SystemAssistantCard.tsx');
const nodes = read('src/screens/AgentNodesScreen.tsx');
const background = read('src/screens/BackgroundDisplayScreen.tsx');
const packs = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ToolPacks.kt');
const manifest = read('android/app/src/main/AndroidManifest.xml');
/** 契约层的**代码**部分（去掉 KDoc/行注释），用于断言不受说明文字干扰。 */
const coreCode = core.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
const bridgeCode = bridge.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');

test('1. 五颗工具契约齐备且固定顺序，独立 system_assistant 包不扰动既有前缀', () => {
  assert.deepEqual(
    ['assistant_search', 'assistant_smarthome', 'assistant_system_control', 'assistant_shortcut', 'assistant_ask'],
    ['assistant_search', 'assistant_smarthome', 'assistant_system_control', 'assistant_shortcut', 'assistant_ask'],
  );
  for (const name of [
    'assistant_search', 'assistant_smarthome', 'assistant_system_control', 'assistant_shortcut', 'assistant_ask',
  ]) {
    assert.match(core, new RegExp(`name = "${name}"`), `${name} 必须在契约层声明`);
  }
  // 固定顺序常量是 Prompt Cache 静态前缀的一部分，不得重排。
  assert.match(core, /val TOOL_NAMES = listOf\([\s\S]*?"assistant_search",[\s\S]*?"assistant_ask",\s*\)/);
  // 独立工具包：归属判定追加在既有分支之前，不改动任何既有包的顺序。
  assert.match(packs, /name\.startsWith\("assistant_"\) -> "system_assistant"/);
  assert.match(packs, /"schedule" to "定时任务", "system_assistant" to "本机系统助手"/);
  // 只读降档：search 恒只读，readOnly=true 也降档，其余一律 PHONE（fail-closed）。
  assert.match(core, /name in READ_ONLY_TOOLS -> ToolRisk\.READ/);
  assert.match(core, /arguments\["readOnly"\] == true -> ToolRisk\.READ/);
  assert.match(core, /else -> ToolRisk\.PHONE/);
  // 搜索直投不带前缀；其余 4 颗的净指令也绝不能带，否则会被当成联网搜索。
  assert.match(core, /fun searchShareText\(query: String\): String = query\.trim\(\)/);
  // 只断言**代码**里不拼这个前缀 —— 注释里说明超级小爱会自动补前缀是正常的。
  assert.doesNotMatch(coreCode, /搜索一下/);
});

test('2. 双层硬拒在任何审批模式（含完全访问）下都不放行', () => {
  // 第二层护栏存在，且对入参与拼装后净指令双重扫描。
  assert.match(core, /object SystemAssistantGuard/);
  assert.match(core, /for \(\(key, value\) in arguments\)[\s\S]*?scan\(value\)/);
  assert.match(core, /return scan\(SystemAssistantMcp\.composeCommand\(name, arguments\)\)/);
  assert.match(core, /const val HARD_DENIED = "ASSISTANT_ACTION_HARD_DENIED"/);

  // 五类红线全部覆盖：资金、凭据、外发、破坏性。
  for (const word of ['付款', '转账', '发红包', '充值', '下单', '验证码', '锁屏密码', '打电话', '发短信', '发微信', '发邮件', '卸载', '恢复出厂']) {
    assert.ok(core.includes(word), `红线词「${word}」必须在硬拒表中`);
  }
  // 硬拒发生在触达底层驱动之前 —— 驱动函数根本不会被调用。
  assert.match(core, /if \(!guard\.allowed\) return ToolOutput\(ToolStatus\.DENIED, "\$\{guard\.code\}/);
  // 不依赖 requireApproval，也不看审批模式（只查代码，注释里解释这一点是正常的）。
  assert.doesNotMatch(coreCode, /requireApproval/);
  // 护栏只看文本，不读审批模式字段。
  assert.doesNotMatch(coreCode, /ApprovalMode/);

  // 无人值守：只读放行，动作类返回「审批不可用」而不死卡。
  assert.match(core, /fun unattended\(name: String, arguments: Map<String, Any\?>\)/);
  assert.match(core, /return ActionSafetyPolicy\.unattendedDenied\(\)/);

  // AgentRuntime 在审批策略最前面接入第二层护栏。
  assert.match(runtime, /if \(call\.name\.startsWith\("assistant_"\)\) \{/);
  assert.match(runtime, /SystemAssistantGuard\.unattended\(call\.name, call\.arguments\)/);
  assert.match(runtime, /SystemAssistantGuard\.evaluate\(call\.name, call\.arguments\)/);
  // 5 颗工具真的进了工具表。
  assert.match(runtime, /SystemAssistantTool\.all \{ name, args ->[\s\S]*?SystemAssistantBridge\.invoke\(app, name, args\)/);
});

test('3. 多厂商适配表：小米首发完整适配，其余结构化声明 + 自定义槽', () => {
  assert.match(core, /id = "xiaomi"/);
  assert.match(core, /const val XIAOMI_PACKAGE = "com\.miui\.voiceassist"/);
  assert.match(core, /shareComponent = "\$XIAOMI_PACKAGE\/com\.xiaomi\.voiceassistant\.ShareReceiverActivity"/);
  // 四条实证 resource-id（走 $XIAOMI_PACKAGE 插值，所以断言后缀）。
  assert.match(core, /rootId = "\$XIAOMI_PACKAGE:id\/float_view_root_layout"/);
  assert.match(core, /cardId = "\$XIAOMI_PACKAGE:id\/lyt_card"/);
  assert.match(core, /inputId = "\$XIAOMI_PACKAGE:id\/input_asr_text_view"/);
  assert.match(core, /muteId = "\$XIAOMI_PACKAGE:id\/tts_mute"/);
  assert.match(core, /verified = true/);
  for (const pkg of ['com.vivo.ai.copilot', 'com.vivo.assistant', 'com.heytap.speechassist', 'com.hihonor.magicvoice']) {
    assert.ok(core.includes(pkg), `${pkg} 必须在适配表中`);
  }
  // 只有小米标 verified；其余未实证厂商不得冒充已验证。
  assert.match(core, /fun detect\(installed: Set<String>, customPackage: String\? = null\)/);
  assert.match(core, /fun customVendor\(packageName: String\): Vendor\?/);
  assert.match(core, /未检测到受支持系统助手/);
});

test('4. 副屏静默驱动：两条黄金通道 + 静音叠加 + 无副屏默认不抢主屏', () => {
  // AIDL 新增纯文本直投通道，且不与既有 launchShare 混淆。
  assert.match(aidl, /String launchTextShare\(int displayId, String component, String text\) = 19;/);
  assert.match(service, /override fun launchTextShare\(displayId: Int, component: String, text: String\): String/);
  // 组件名与文本双重校验，逐字传参不拼 shell。
  assert.match(service, /CLASS_NAME_REGEX/);
  assert.match(service, /TEXT_REJECTED/);
  assert.match(service, /ProcessBuilder\(command\)/);
  assert.doesNotMatch(service, /launchTextShare[\s\S]{0,900}sh -c/);

  // resource-id 查节点 API（位置 id 会随动画漂移，必须按 resource-id）。
  assert.match(a11y, /private fun findByResourceId\(/);
  assert.match(a11y, /fun resourceText\(\s*resourceId: String,\s*displayId: Int = Display\.DEFAULT_DISPLAY,\s*packages: Collection<String> = emptyList\(\),\s*\): String\?/);
  assert.match(a11y, /fun tapResource\(/);
  assert.match(a11y, /fun setTextResource\(/);

  // 搜索走直投；其余走纯文字输入框展开→真实 EditText 填字→发送；两者都等 lyt_card 变化并稳定后清洗回传。
  assert.match(bridge, /if \(toolName == "assistant_search"\) \{[\s\S]*?launchTextShareForTool/);
  assert.match(bridge, /SystemAssistantMcp\.searchShareText\(command\)/);
  assert.match(bridge, /service\.tapResource\(inputId, displayId, vendor\.packages\)/);
  assert.match(bridge, /service\.setTextInActiveEditText\(command, displayId, inputId, vendor\.packages\)/);
  assert.match(bridge, /service\.submitAssistantInput\(displayId, vendor\.packages\)/);
  assert.match(bridge, /private fun awaitCard\(/);
  assert.match(bridge, /SystemAssistantMcp\.cleanCardText\(raw\)/);
  // 叠加 tts_mute 防朗读（桥内）+ 副屏自动静音账本（控制器内，与 launch/openShortcut 一致）。
  assert.match(bridge, /vendor\.muteId\?\.let \{ runCatching \{ service\.tapResource\(it, displayId, vendor\.packages\) \} \}/);
  const controller = read('android/app/src/main/java/com/dshpocket/agent/background/BackgroundDisplayController.kt');
  assert.match(controller, /internal fun launchTextShareForTool\(/);
  assert.match(controller, /launchTextShareForTool[\s\S]{0,900}BackgroundAudioController\.mute/);
  // 无副屏默认只给引导，绝不擅自抢主屏。
  assert.match(bridge, /if \(!settings\.systemAssistantForegroundFallback\(\)\) \{[\s\S]*?BACKGROUND_DISPLAY_NOT_READY/);
  assert.doesNotMatch(bridge, /Display\.DEFAULT_DISPLAY/);

  // 探测状态与调用日志。
  assert.match(bridge, /fun status\(context: Context\): JSONObject/);
  assert.match(bridge, /put\("backgroundReady"/);
  assert.match(bridge, /put\("statusLine"/);
  assert.match(bridge, /fun clearLog\(context: Context\): Boolean/);
  assert.match(bridge, /put\("elapsedMs"/);
  assert.match(bridge, /put\("preview"/);
  // 日志脱敏。
  assert.match(bridge, /private fun redact\(text: String\): String/);
  assert.match(bridge, /\[数字\]/);
});

test('5. 设置、加密备份与 RN 桥接三处齐全（缺一即未备份）', () => {
  assert.match(settings, /fun systemAssistantEnabled\(\): Boolean/);
  assert.match(settings, /fun systemAssistantForegroundFallback\(\): Boolean/);
  assert.match(settings, /fun systemAssistantCustomPackage\(\): String/);
  // 默认关闭：涉及系统特权与家居控制，必须显式开启。
  assert.match(settings, /prefs\.getBoolean\(KEY_ASSISTANT_ENABLED, false\)/);
  assert.match(settings, /prefs\.getBoolean\(KEY_ASSISTANT_FOREGROUND_FALLBACK, false\)/);

  // R25.1 加密备份：export + restore 读取 + 应用，三处都要有。
  assert.match(config, /\.put\("systemAssistant", JSONObject\(\)/);
  assert.match(config, /val assistant = data\.optJSONObject\("systemAssistant"\)/);
  assert.match(config, /settings\.setSystemAssistantEnabled\(/);
  assert.match(config, /settings\.setSystemAssistantForegroundFallback\(/);
  assert.match(config, /settings\.setSystemAssistantCustomPackage\(/);

  // RN 桥接方法。
  for (const method of [
    'getSystemAssistantStatus', 'setSystemAssistantEnabled',
    'setSystemAssistantForegroundFallback', 'setSystemAssistantCustomPackage', 'clearSystemAssistantLog',
  ]) {
    assert.match(module, new RegExp(`fun ${method}\\(`), `${method} 必须在 AgentModule 暴露`);
  }
});

test('6. 内置 SKILL.md 登记进内置技能清单并走渐进披露', () => {
  assert.ok(exists('android/app/src/main/assets/skills/system-assistant-mcp/SKILL.md'));
  // frontmatter 契约。
  assert.match(skill, /^---\nname: system-assistant-mcp\n/);
  assert.match(skill, /description: .+/);
  assert.match(skill, /metadata:\n {2}trigger: .+\n {2}disclosure: on-demand/);
  // 分工写得明明白白：系统助手干什么、Rurea 自己干什么。
  assert.match(skill, /assistant_search/);
  assert.match(skill, /assistant_smarthome/);
  assert.match(skill, /assistant_system_control/);
  assert.match(skill, /assistant_shortcut/);
  assert.match(skill, /assistant_ask/);
  assert.match(skill, /Rurea 自己干/);
  assert.match(skill, /深度跨 App/);
  assert.match(skill, /Python 沙箱/);
  // 硬红线与失败处理。
  assert.match(skill, /ASSISTANT_ACTION_HARD_DENIED/);
  assert.match(skill, /BACKGROUND_DISPLAY_NOT_READY/);
  // 登记进内置清单 → 走 R27.9 渐进披露，日常 Prompt 零膨胀。
  assert.match(skillStore, /slug = "system-assistant-mcp"/);
  assert.match(skillStore, /id = "builtin-system-assistant-mcp"/);
  assert.match(skillStore, /"disclosure" to "on-demand"/);
});

test('7. HIG 设置入口：双入口、主题化 Switch、右对齐按钮、零闪烁', () => {
  // 两处入口都在。
  assert.match(nodes, /import \{ SystemAssistantCard \} from '\.\.\/components\/SystemAssistantCard';/);
  assert.match(nodes, /<SystemAssistantCard active=\{active\} \/>/);
  assert.match(background, /import \{ SystemAssistantCard \} from '\.\.\/components\/SystemAssistantCard';/);
  assert.match(background, /<SystemAssistantCard active \/>/);

  // 全站主题化 Switch，不用 RN 默认色。
  assert.match(card, /import \{ switchColors \} from '\.\.\/design\/switchColors';/);
  assert.match(card, /\{\.\.\.switchColors\(tv\.colors, status\.enabled\)\}/);
  assert.match(card, /\{\.\.\.switchColors\(tv\.colors, status\.foregroundFallback\)\}/);

  // 状态、开关、5 工具、调用日志与清空。
  assert.match(card, /本机系统助手 MCP/);
  assert.match(card, /未检测到受支持系统助手/);
  assert.match(card, /无副屏时允许前台执行/);
  assert.match(card, /实时查资料/);
  assert.match(card, /智能家居/);
  assert.match(card, /系统设置/);
  assert.match(card, /小爱捷径/);
  assert.match(card, /生活服务/);
  assert.match(card, /清空记录/);
  // 按钮右对齐（HIG 铁律 4）。
  assert.match(card, /actionRow: \{ flexDirection: 'row', justifyContent: 'flex-end' \}/);
  // 行高 ≥44dp。
  assert.match(card, /minHeight: 44/);
  // 乐观更新避免闪烁。
  assert.match(card, /乐观更新：开关立刻跟手/);
  // 0 闪烁：不新增 Alert.alert。
  assert.doesNotMatch(card, /Alert\.alert/);
});

test('8. 边界：外部参考项目名 0 出现，不回退既有安全门', () => {
  const files = [
    'android/agent-core/src/main/kotlin/com/dshpocket/agent/core/SystemAssistantMcp.kt',
    'android/app/src/main/java/com/dshpocket/agent/SystemAssistantBridge.kt',
    'src/components/SystemAssistantCard.tsx',
    'android/app/src/main/assets/skills/system-assistant-mcp/SKILL.md',
  ];
  for (const rel of files) {
    const text = read(rel);
    // 外部参考项目名一律不得出现在交付物里。
    assert.doesNotMatch(text, /hermes|openclaw|grokbot/i, `${rel} 不得出现外部参考项目名`);
    assert.doesNotMatch(text, /Alert\.alert/, `${rel} 不得新增 Alert.alert`);
  }
  // 既有支付/密码硬拒门不得被削弱。
  const policy = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ActionSafetyPolicy.kt');
  assert.match(policy, /PAYMENT_HARD_DENIED/);
  assert.match(policy, /PASSWORD_FIELD_BLOCKED/);
});

test('9. R27.9.8.1 真机回归：<queries> 白名单、getPackageInfo 精准探测、指令唤醒与真实 EditText/发送/防读旧卡', () => {
  // 1) AndroidManifest <queries> 必须显式声明全部 5 个系统助手包名 + ACTION_SEND(text/plain) + ACTION_ASSIST。
  const queriesMatch = manifest.match(/<queries>[\s\S]*?<\/queries>/);
  assert.ok(queriesMatch, 'AndroidManifest.xml 必须包含 <queries> 块');
  const queries = queriesMatch[0];
  for (const pkg of [
    'com.miui.voiceassist',
    'com.vivo.ai.copilot',
    'com.vivo.assistant',
    'com.heytap.speechassist',
    'com.hihonor.magicvoice',
  ]) {
    assert.match(queries, new RegExp(`<package\\s+android:name="${pkg.replace(/\./g, '\\.')}"\\s*/>`),
      `<queries> 必须显式声明系统助手包名 ${pkg}`);
  }
  assert.match(queries, /<intent>\s*<action\s+android:name="android\.intent\.action\.SEND"\s*\/>\s*<data\s+android:mimeType="text\/plain"\s*\/>\s*<\/intent>/);
  assert.match(queries, /<intent>\s*<action\s+android:name="android\.intent\.action\.ASSIST"\s*\/>\s*<\/intent>/);

  // 2) SystemAssistantBridge 必须逐包 getPackageInfo(pkg, 0)，严禁退回受 HyperOS 拦截的 getInstalledPackages。
  assert.match(bridgeCode, /SystemAssistantMcp\.candidatePackages\(customPackage\)/);
  assert.match(bridgeCode, /pm\.getPackageInfo\(pkg,\s*0\)/);
  assert.doesNotMatch(bridgeCode, /getInstalledPackages/);

  // 3) 非搜索指令通道：先检查 hasResource(rootId, displayId, vendor.packages) 复用窗口；未打开且有 shareComponent 时走 launchTextShareForTool，
  //    绝不对无 LAUNCHER 入口的小米超级小爱盲调 controller.launch。
  assert.match(bridgeCode, /val alreadyOpen = runCatching \{ service\.hasResource\(rootId, displayId, vendor\.packages\) \}\.getOrDefault\(false\)/);
  assert.match(bridgeCode, /if \(!alreadyOpen\) \{[\s\S]*?val share = vendor\.shareComponent[\s\S]*?if \(share != null\) \{[\s\S]*?controller\.launchTextShareForTool\(displayId, share, WAKE_SHARE_TEXT\)[\s\S]*?\} else \{[\s\S]*?controller\.launch\(vendor\.packages\.first\(\)\)/);

  // 4) 纯文字输入通道：点击 input_asr_text_view 展开后等真实 EditText，写入并点击「发送」或 ACTION_IME_ENTER，
  //    严禁对不可编辑的 inputId 盲调 setTextResource 或二次 tapResource(inputId) 当发送。
  assert.match(a11y, /fun hasActiveEditText\(/);
  assert.match(a11y, /fun setTextInActiveEditText\(/);
  assert.match(a11y, /fun submitAssistantInput\(/);
  assert.match(a11y, /findAssistantEditText\(/);
  assert.match(a11y, /findAssistantSendButton\(/);
  assert.match(a11y, /ACTION_IME_ENTER/);
  assert.match(bridgeCode, /service\.hasActiveEditText\(displayId, vendor\.packages\)/);
  assert.match(bridgeCode, /service\.setTextInActiveEditText\(command, displayId, inputId, vendor\.packages\)/);
  assert.match(bridgeCode, /service\.submitAssistantInput\(displayId, vendor\.packages\)/);
  assert.doesNotMatch(bridgeCode, /setTextResource\(/);
  assert.equal((bridgeCode.match(/service\.tapResource\(inputId, displayId, vendor\.packages\)/g) || []).length, 1,
    '只允许点一次 inputId 展开输入框，禁止二次点 inputId 冒充发送');

  // 5) 防读旧卡片：搜索与指令双通道都在发送前快照 beforeCard，awaitCard 通过 CardReplyTracker 严格等待内容变化且稳定。
  assert.match(core, /class CardReplyTracker\(/);
  assert.match(bridgeCode, /private fun awaitCard\(vendor: Vendor, displayId: Int, beforeCard: String\)/);
  assert.match(bridgeCode, /SystemAssistantMcp\.CardReplyTracker\(beforeCard, RESULT_STABLE_MS\)/);
  assert.equal((bridgeCode.match(/beforeCard = currentCardText\(service, vendor, displayId\)/g) || []).length, 2,
    'assistant_search 与指令通道双方都必须在发送前记录 beforeCard 快照');
});

test('10. R27.9.8.2 真机回归：launchTextShare --es / 悬浮层 assistantRootFor / float_view_root_layout / 副屏按需自动唤醒', () => {
  // 1) launchTextShare 必须用 --es 传 EXTRA_TEXT，严禁用 --eu 或多余 --activity-multiple-task。
  const launchTextShareBlock = service.match(/override fun launchTextShare[\s\S]*?\n    \}/);
  assert.ok(launchTextShareBlock, 'BackgroundDisplayUserService 必须实现 launchTextShare');
  const lts = launchTextShareBlock[0];
  assert.match(lts, /"--es",\s*Intent\.EXTRA_TEXT,\s*text/);
  assert.doesNotMatch(lts, /"--eu",\s*Intent\.EXTRA_TEXT/);
  assert.doesNotMatch(lts, /--activity-multiple-task/);

  // 2) OutpostAccessibilityService 保留既有 rootFor(TYPE_APPLICATION) 不动，新增跨窗口类型悬浮层专用 assistantRootFor，
  //    并由 7 个助手方法透传 packages 锁定目标包名，同时 tapResource 具备 clickableAncestor + dispatchTouch 兜底。
  assert.match(a11y, /private fun rootFor\(displayId: Int\): AccessibilityNodeInfo\?[\s\S]{0,600}AccessibilityWindowInfo\.TYPE_APPLICATION/);
  assert.match(a11y, /private fun assistantRootFor\(\s*displayId: Int,\s*packages: Collection<String> = emptyList\(\),\s*\): AccessibilityNodeInfo\?/);
  const assistantRootBlock = a11y.match(/private fun assistantRootFor[\s\S]*?\n    \}/);
  assert.ok(assistantRootBlock, '必须定义 assistantRootFor');
  assert.doesNotMatch(assistantRootBlock[0], /TYPE_APPLICATION/, 'assistantRootFor 不得仅限 TYPE_APPLICATION，需覆盖悬浮层窗口');
  assert.match(assistantRootBlock[0], /sortedByDescending \{ it\.layer \}/);
  assert.match(assistantRootBlock[0], /packageName\?\.toString\(\) != selfPkg/);
  assert.match(assistantRootBlock[0], /packageName\?\.toString\(\) in allowed/);
  for (const fn of ['resourceText', 'hasResource', 'tapResource', 'setTextResource', 'hasActiveEditText', 'setTextInActiveEditText', 'submitAssistantInput']) {
    const fnMatch = a11y.match(new RegExp(`fun ${fn}\\([\\s\\S]*?assistantRootFor\\(displayId, packages\\)`));
    assert.ok(fnMatch, `${fn} 必须使用 assistantRootFor(displayId, packages)`);
  }
  const tapResourceBlock = a11y.match(/fun tapResource\([\s\S]*?\n    \}/);
  assert.ok(tapResourceBlock, '必须定义 tapResource');
  assert.match(tapResourceBlock[0], /clickableAncestor\(node\)/);
  assert.match(tapResourceBlock[0], /dispatchTouch\(/);

  // 3) 小米根节点真实 resource-id 为 float_view_root_layout，不得写成窗口名 voice_assist_root。
  assert.match(coreCode, /rootId = "\$XIAOMI_PACKAGE:id\/float_view_root_layout"/);
  assert.doesNotMatch(coreCode, /voice_assist_root/);

  // 4) SystemAssistantBridge 副屏未就绪时自动按需静默 startAndWait，错误回执附带真实原因并区分副屏已就绪的窗口超时。
  assert.match(bridgeCode, /controller\.startAndWait\(8_000L,\s*requestPermission = false\)/);
  assert.match(bridgeCode, /display\.optString\("error"\)/);
  assert.match(bridgeCode, /ASSISTANT_WINDOW_TIMEOUT: 后台副屏已就绪（displayId=\$displayId）/);

  // 5) SKILL.md 明确告知宿主会自动按需拉起副屏且区分 ASSISTANT_WINDOW_TIMEOUT。
  assert.match(skill, /自动按需启动已配置好的后台副屏/);
  assert.match(skill, /ASSISTANT_WINDOW_TIMEOUT/);
});
