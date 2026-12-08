/**
 * R27.12「Harness Prompt Cache 95%+ 深度优化」验收门禁。
 *
 * 守五件事：
 *   1. 批量定锚（Batch-Anchored Append-Only）：取消「每多 1 张图就滚动回改旧消息」，未达批上限且未超软预算时零回改；
 *   2. 跨轮逐字节一致：modelContext 持久化「实际发给模型」的字节，UI / 搜索 / 做梦仍只读干净 text；
 *   3. Anthropic 第 4 个尾部移动断点，总数恒 ≤ 4；
 *   4. 静态 systemPrompt 剥离易变字段（记忆索引 / 本地日期）；网关统一发送稳定 prompt_cache_key；
 *   5. 新一代 1M / 500K / 272K 上下文窗口推断，且既有安全硬拒门零削弱、外部参考项目名 0 出现。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(root, rel));

const core = (name) => read(`android/agent-core/src/main/kotlin/com/dshpocket/agent/core/${name}`);
const compactor = core('ContextCompactor.kt');
const promptCache = core('PromptCache.kt');
const cloudModel = core('CloudModel.kt');
const modelUserText = core('ModelUserText.kt');
const toolPacks = core('ToolPacks.kt');
const agentLoop = core('AgentLoop.kt');
const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
const threadStore = read('android/app/src/main/java/com/dshpocket/agent/AgentThreadStore.kt');
const safetyPolicy = core('ActionSafetyPolicy.kt');

test('1. 批量定锚：取消逐条滚动回改，未达批上限且未超软预算时零回改', () => {
  // 批上限常量必须存在，且旧的自适应 batch=2 已被移除。
  assert.match(compactor, /const val TOOL_AGE_BATCH_TRIGGER = 8/);
  assert.match(compactor, /const val IMAGE_PRUNE_BATCH_TRIGGER = 8/);
  assert.doesNotMatch(compactor, /val batch = if \(hasAnchor\) 8 else 2/);
  assert.doesNotMatch(compactor, /val hasAnchor = toolIndices\.any/);

  // 图片批清理只在「攒够一批」或「超出软预算」时触发。
  assert.match(compactor, /val imageBatchDue = staleImageToolIndices\.size >= IMAGE_PRUNE_BATCH_TRIGGER \|\|/);
  assert.match(compactor, /staleImageToolIndices\.isNotEmpty\(\) && tokensBefore > budget\.softLimitTokens/);

  // 工具老化同样固定批上限，不再因已有锚点退回 2。
  assert.match(compactor, /tokensBefore > budget\.hardLimitTokens \|\| candidates\.size >= TOOL_AGE_BATCH_TRIGGER/);

  // 窗口安全仍有 hardLimit 兜底 —— 批定锚不是「永不清理」。
  assert.match(compactor, /if \(currentTokens > budget\.hardLimitTokens\)/);
  assert.match(compactor, /turn_summary/);

  // AgentLoop 把压缩结果锚定下来，之后的步数在锚点之上纯追加。
  assert.match(agentLoop, /anchor = projection/);
  assert.match(agentLoop, /anchorEnd = messages\.size/);
});

test('2. 跨轮逐字节一致：modelContext 只作模型回放，绝不污染 UI / 搜索 / 做梦', () => {
  assert.ok(exists('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ModelUserText.kt'));

  // 唯一拼装函数：写侧与回放侧共用。
  assert.match(modelUserText, /fun compose\(/);
  assert.match(modelUserText, /fun timeSuffix\(/);
  assert.match(modelUserText, /const val RECALL_HEADING/);
  assert.match(threadStore, /internal fun composeModelUserText\(/);
  assert.match(threadStore, /com\.dshpocket\.agent\.core\.ModelUserText\.compose\(/);

  // 持久化字段存在，且读写两侧都接上。
  assert.match(threadStore, /val modelContext: String\? = null/);
  assert.match(threadStore, /modelContext = modelContext\?\.takeIf \{ it\.isNotBlank\(\) \}/);
  assert.match(threadStore, /row\.opt\("modelContext"\) as\? String/);
  assert.match(threadStore, /val replayed = composeModelUserText\(item\.modelContext, clockLabel = item\.clockLabel\)/);

  // UI 投影（json / messageJson 共用的 putDeliveryFields）绝不含 modelContext。
  const delivery = threadStore.match(/private fun JSONObject\.putDeliveryFields[\s\S]*?\n    \}/);
  assert.ok(delivery, 'putDeliveryFields 必须存在');
  assert.doesNotMatch(delivery[0], /modelContext/, '界面投影不得携带 modelContext');
  // 持久化走独立方法。
  assert.match(threadStore, /private fun JSONObject\.putModelContext/);

  // 敏感轮次在落盘前和旧数据重载时都抹掉 modelContext，而不只依赖回放脱敏。
  assert.match(threadStore, /modelContext = null\)/);
  assert.match(threadStore, /modelContext = full\.modelContext\.takeUnless \{ sensitive \}/);
  assert.match(threadStore, /val sensitiveContext = item\.modelContext != null &&[\s\S]*?!searchable\(item\.modelContext\)/);
  assert.match(threadStore, /state\.privacyVersion != version \|\| scrubbedModelContext/);

  // 写侧：executeRun 存的是「去掉时间后缀」的真实字节。
  assert.match(runtime, /val modelContext = composeModelUserText\(/);
  assert.match(runtime, /excludeFromMemory = privateInput, modelContext = modelContext\.takeUnless \{ privateInput \}/);
  // 插话路径同样持久化含 checkpoint 的真实字节。
  assert.match(runtime, /modelContext = \(message\.text \+ checkpoint\)\.takeUnless \{ privateTurn \}/);
});

test('3. Anthropic 第 4 个尾部移动断点，总数恒 ≤ 4', () => {
  assert.match(promptCache, /internal const val MAX_CACHE_BREAKPOINTS = 4/);
  assert.match(promptCache, /internal fun countCacheBreakpoints\(/);
  assert.match(promptCache, /val tailHasToolTraffic = messages\.subList\(boundary, messages\.size\)\.any \{ it is AgentMessage\.Tool \}/);
  assert.match(promptCache, /return JsonArray\(history \+ tail\.markTailMessage\(\)\)/);

  // system 与 tools 断点保留在调用侧。
  assert.match(cloudModel, /put\("type", "text"\); put\("text", system\) \}\.cacheBreakpoint\(\)\)/);
  assert.match(cloudModel, /anthropicTools\(request\.tools\)\.markLastBlock\(JsonObject::cacheBreakpoint\)/);
  assert.match(cloudModel, /put\("messages", cachedHistory\(request\.messages, ::anthropicMessages\)\)/);
});

test('4. 静态 systemPrompt 剥离易变字段；网关统一发送稳定 prompt_cache_key', () => {
  // 记忆索引与本地日期不再进 systemPrompt。
  const systemPrompt = runtime.match(/systemPrompt = AgentLoop\.DEFAULT_SYSTEM_PROMPT[\s\S]*?timeAndWebPromptBlock,/);
  assert.ok(systemPrompt, 'systemPrompt 拼装必须存在');
  assert.doesNotMatch(systemPrompt[0], /memoryIndex\(/, 'systemPrompt 不得包含记忆索引');
  assert.doesNotMatch(systemPrompt[0], /Local date/, 'systemPrompt 不得包含本地日期');
  assert.doesNotMatch(systemPrompt[0], /clockLabel/, 'systemPrompt 不得包含时钟');

  // 易变块改为随当前轮用户消息尾部注入。
  assert.match(runtime, /private fun dynamicContextBlock\(project: String\?, clockLabel: String\): String/);
  assert.match(runtime, /val dynamicContext = dynamicContextBlock\(/);
  assert.match(runtime, /checkpoint = dynamicContext,/);

  // prompt_cache_key：只有直连官方 host 才跳过。
  assert.match(cloudModel, /private fun isDirectDeepSeekHost\(baseUrl: String\): Boolean/);
  assert.match(cloudModel, /if \(!isDirectDeepSeekHost\(config\.baseUrl\)\) \{/);
  assert.doesNotMatch(cloudModel, /config\.model\.startsWith\("deepseek", ignoreCase = true\)/);
  // 400 降级重试兜底仍在。
  assert.match(cloudModel, /listOf\("prompt_cache_key", "stream_options"\)\.firstOrNull/);

  // 工具表键序确定性：Map 序列化按 key 排序，避免迭代顺序漂移击穿前缀哈希。
  assert.match(cloudModel, /entries\.sortedBy \{ it\.key\.toString\(\) \}/);
});

test('5. 工具包稳态追加 + 新一代上下文窗口 + 安全与命名边界', () => {
  // 挂载包保持「末尾稳定追加」，不重排既有前缀。
  assert.match(toolPacks, /R27\.9\.8\/R27\.10：新增独立包一律追加在末尾/);
  assert.match(toolPacks, /for \(pack in state\.mounted\.distinct\(\)\) if \(state\.mode\(pack\) == "catalog" && pack != ToolPacks\.SYSTEM_ASSISTANT\) addAll/);

  // 新一代 1M / 500K / 272K 窗口。
  for (const rule of [
    '"deepseek-v4" in lower || "deepseek-flash" in lower || "dfmodel" in lower -> 1_000_000',
    '"minimax" in lower || "mmodel_latest" in lower -> 1_000_000',
    '"kimi-k3" in lower -> 1_000_000',
    '"qwen4" in lower || "qwen-4" in lower || "qmodel_latest" in lower -> 1_000_000',
    '"claude-opus-5" in lower || "claude-sonnet-5" in lower -> 1_000_000',
    '"glm-5" in lower -> 500_000',
    '"gpt-6" in lower -> 272_000',
  ]) {
    assert.ok(compactor.includes(rule), `ModelWindowCatalog 缺少规则：${rule}`);
  }
  // 旧家族兜底保留。
  assert.match(compactor, /"claude" in lower -> 200_000/);
  assert.match(compactor, /"gpt-5" in lower \|\| "gpt-4\.1" in lower -> 400_000/);
  assert.match(compactor, /const val DEFAULT_FALLBACK_WINDOW = 32_000/);

  // 安全硬拒门零削弱。
  assert.match(safetyPolicy, /PAYMENT_HARD_DENIED/);
  assert.match(safetyPolicy, /PASSWORD_FIELD_BLOCKED/);

  // 外部参考项目名 0 出现（本轮新增文件）；Alert.alert 0 新增。
  // 注：ContextCompactor 顶部 "Pi/Hermes pre-flight" 是 R5 就存在的既有注释，不在本轮改动范围内。
  for (const text of [promptCache, modelUserText]) {
    assert.doesNotMatch(text, /hermes|openclaw|grokbot/i, '新增交付物中不得出现外部参考项目名');
    assert.doesNotMatch(text, /Alert\.alert/, '新增交付物中不得新增 Alert.alert');
  }
  // 本轮在既有文件里新增的 R27.12 段落同样不得夹带外部参考项目名。
  for (const text of [compactor, cloudModel, toolPacks, runtime, threadStore]) {
    const added = text.split('\n').filter((line) => line.includes('R27.12')).join('\n');
    assert.doesNotMatch(added, /hermes|openclaw|grokbot/i, '本轮新增段落不得出现外部参考项目名');
  }
});
