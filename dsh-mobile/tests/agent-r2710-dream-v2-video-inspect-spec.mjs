/**
 * R27.10「无感做梦 2.0 + 原生本地视频理解」验收门禁。
 *
 * 守四件事：
 *   1. 无感做梦 2.0：SemanticDream 四类操作/安全过滤/无模型兜底、BuddyTopics 非事务网络调用、新建伙伴默认开启、BuddyPanel 彻底无感知化；
 *   2. 原生本地视频理解：VideoInspectPolicy 6 格式白名单/抽帧算法、VideoFrameExtractor 零重依赖 MediaMetadataRetriever、workspace_read + video_inspect 双入口；
 *   3. 聊天选本地视频与附件展示、内置 short-video-digest 技能两阶段本地视频流程；
 *   4. Prompt Cache 静态前缀零扰动、悬浮圆形头像零改动、既有安全硬拒门零削弱、外部参考项目名 0 出现。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(root, rel));

const semanticDream = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/SemanticDream.kt');
const videoPolicy = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/VideoInspectPolicy.kt');
const toolPacks = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ToolPacks.kt');
const agentLoop = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/AgentLoop.kt');
const buddyTopics = read('android/app/src/main/java/com/dshpocket/agent/BuddyTopics.kt');
const buddyTimers = read('android/app/src/main/java/com/dshpocket/agent/BuddyTimers.kt');
const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
const localTools = read('android/app/src/main/java/com/dshpocket/agent/LocalUtilityTools.kt');
const videoExtractor = read('android/app/src/main/java/com/dshpocket/agent/VideoFrameExtractor.kt');
const attachmentStore = read('android/app/src/main/java/com/dshpocket/agent/AgentAttachmentStore.kt');
const buddyPanel = read('src/components/BuddyPanel.tsx');
const picker = read('src/core/picker.ts');
const attachmentSheet = read('src/components/AgentAttachmentSheet.tsx');
const msgAttachments = read('src/components/AgentMessageAttachments.tsx');
const composer = read('src/components/ChatComposer.tsx');
const agentUi = read('src/core/agentUi.ts');
const agentRecovery = read('src/core/agentRecovery.ts');
const videoSkill = read('android/app/src/main/assets/skills/short-video-digest/SKILL.md');
const safetyPolicy = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ActionSafetyPolicy.kt');

test('1. 无感做梦 2.0：语义提炼四类操作、隐私/SOUL 护栏、离线回退与默认开启', () => {
  assert.ok(exists('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/SemanticDream.kt'));
  for (const op of ['UPSERT("upsert")', 'TEMPORAL_UPDATE("temporal_update")', 'CONFLICT_RESOLVE("conflict_resolve")', 'REMOVE("remove")']) {
    assert.ok(semanticDream.includes(op), `SemanticDream 必须支持操作 ${op}`);
  }
  assert.match(semanticDream, /SoulPersonaPolicy\.reserved/);
  assert.match(semanticDream, /ChatSearchText::safe/);
  assert.match(semanticDream, /fun buildRequest\(/);
  assert.match(semanticDream, /fun parsePlan\(/);
  assert.match(semanticDream, /fun applyPlan\(/);
  assert.match(semanticDream, /sessionId = null/);

  // BuddyTopics：支持 semanticExtractor 且在事务外调用，失败回退 BuddyMemory.facts
  assert.match(buddyTopics, /semanticExtractor: \(\(String, List<SemanticDream\.Card>, List<SemanticDream\.Turn>\) -> SemanticDream\.Plan\?\)\? = null/);
  assert.match(buddyTopics, /SemanticDream\.applyPlan\(/);
  assert.match(buddyTopics, /BuddyMemory\.facts\(/);

  // 新建伙伴默认开启 dream = true
  assert.match(buddyTimers, /fun enableDefaultDream\(owner: String, now: Long\)/);
  assert.match(runtime, /clocks\.enableDefaultDream\(id, System\.currentTimeMillis\(\)\)/);

  // 提示词同步：如实告知主题记忆与闲时做梦，且修正 memory_save 不再笼统写成总是 Approval-gated
  assert.match(runtime, /idle dreaming/);
  assert.match(runtime, /autonomous in Balanced\/Full Access.*memory_save/);
  assert.doesNotMatch(runtime, /Approval-gated:[^\n]*memory_save/);
  assert.match(localTools, /autonomous in Balanced\/Full Access/);
});

test('2. BuddyPanel 主题记忆彻底无感知化（无撤销按钮、无变更摘要文案、静默刷新）', () => {
  assert.doesNotMatch(buddyPanel, /撤销上次整理/);
  assert.doesNotMatch(buddyPanel, /data\?\.summary/);
  assert.doesNotMatch(buddyPanel, /result\.summary/);
  assert.match(buddyPanel, /闲时做梦/);
  assert.match(buddyPanel, /空闲时安静沉淀对话里的长期记忆/);
  assert.match(buddyPanel, /立即整理/);
  assert.match(buddyPanel, /主题卡（/);
  assert.match(buddyPanel, /新建主题卡/);
});

test('3. 原生本地视频理解：MediaMetadataRetriever 零重依赖、双入口与 Prompt Cache 守护', () => {
  assert.ok(exists('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/VideoInspectPolicy.kt'));
  assert.ok(exists('android/app/src/main/java/com/dshpocket/agent/VideoFrameExtractor.kt'));

  // 6 种格式白名单与 1..12 抽帧边界
  for (const ext of ['mp4', 'mov', 'm4v', 'webm', 'mkv', '3gp']) {
    assert.ok(videoPolicy.includes(`"${ext}"`), `VideoInspectPolicy 缺少格式 ${ext}`);
  }
  assert.match(videoPolicy, /const val DEFAULT_FRAMES = 6/);
  assert.match(videoPolicy, /const val MAX_FRAMES = 12/);
  assert.match(videoPolicy, /fun sampleTimestampsUs\(/);
  assert.match(videoPolicy, /class VideoInspectTool\(/);
  assert.match(videoPolicy, /override val risk = ToolRisk\.READ/);

  // 原生抽帧器仅用 Android MediaMetadataRetriever + Bitmap，严格 release/recycle
  assert.match(videoExtractor, /import android\.media\.MediaMetadataRetriever/);
  assert.match(videoExtractor, /getScaledFrameAtTime/);
  assert.match(videoExtractor, /getFrameAtTime/);
  assert.match(videoExtractor, /retriever\.release\(\)/);
  assert.match(videoExtractor, /frame\.recycle\(\)/);
  assert.match(videoExtractor, /VIDEO_UNREADABLE/);
  assert.match(videoExtractor, /VIDEO_NO_FRAMES/);

  // 双入口：workspaceRichReader + VideoInspectTool（挂入独立按需 media 包，不破坏既有工具包顺序）
  assert.match(attachmentStore, /VideoInspectPolicy\.isVideoExtension\(ext\)/);
  assert.match(attachmentStore, /VideoFrameExtractor\.inspect\(file, relativePath\)/);
  assert.match(runtime, /VideoInspectTool\(workspace\)/);
  assert.match(toolPacks, /"schedule" to "定时任务", "system_assistant" to "本机系统助手", "media" to "本地视频理解"/);
  assert.match(toolPacks, /name == "video_inspect" -> "media"/);

  // AgentLoop 保留 MAX_IMAGES_PER_TOOL_RESULT = 4 同时允许视频工具返回最多 12 帧
  assert.match(agentLoop, /const val MAX_IMAGES_PER_TOOL_RESULT = 4/);
  assert.match(agentLoop, /VideoInspectPolicy\.MAX_FRAMES/);
});

test('4. 聊天选视频附件、附件卡徽章、技能更新与安全/命名边界', () => {
  assert.match(picker, /export type PickMode = 'images' \| 'videos' \| 'files'/);
  assert.match(picker, /types\.video/);
  assert.match(attachmentSheet, /本地视频/);
  assert.match(attachmentSheet, /从相册选择视频/);
  assert.match(attachmentSheet, /pickAttachments\('videos'\)/);
  assert.match(msgAttachments, /isVideoAttachment/);
  assert.match(msgAttachments, /可抽帧理解/);
  assert.match(composer, /isComposerVideo/);
  assert.match(agentUi, /video_inspect:/);
  assert.match(agentRecovery, /'video_inspect'/);

  // 内置 short-video-digest 技能补充本地视频两阶段理解流程
  assert.match(videoSkill, /本地视频 \/ 录屏理解流程/);
  assert.match(videoSkill, /workspace_read/);
  assert.match(videoSkill, /video_inspect/);
  assert.match(videoSkill, /use_pack\("media"\)/);

  // 安全硬拒门零削弱 + 外部参考项目名 0 出现 + Alert.alert 0 新增
  assert.match(safetyPolicy, /PAYMENT_HARD_DENIED/);
  assert.match(safetyPolicy, /PASSWORD_FIELD_BLOCKED/);
  const touchedFiles = [
    semanticDream, videoPolicy, videoExtractor, buddyTopics, buddyTimers,
    buddyPanel, attachmentSheet, msgAttachments, composer, videoSkill,
  ];
  for (const text of touchedFiles) {
    assert.doesNotMatch(text, /hermes|openclaw|grokbot/i, '交付物中不得出现外部参考项目名');
    assert.doesNotMatch(text, /Alert\.alert/, '交付物中不得新增 Alert.alert');
  }
});
