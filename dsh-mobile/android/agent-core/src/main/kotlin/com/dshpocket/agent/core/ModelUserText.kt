package com.dshpocket.agent.core

/**
 * R27.12：用户消息「发给模型」的唯一拼装函数。
 *
 * Prompt Cache 的前提是 `systemPrompt` + `tools` + 已发出的历史 messages 逐字节 Append-Only。
 * 一轮里附加到用户消息上的内容（附件说明、召回的主题卡、动态状态块、插话 checkpoint、时间后缀）
 * 以前只存在于发送侧，跨轮回放时凭空消失 —— 第 1 轮用户消息字节一变，整段历史缓存 100% 失效。
 *
 * 现在写侧（AgentRuntime 发请求）用它生成 effectiveGoal，并把去掉时间后缀的结果存进
 * [AgentThreadMessage.modelContext]；回放侧（AgentThreadStore 读回 prior）把该字段原样喂回
 * 同一个函数，用同一条消息的 clockLabel 补回同一份后缀。
 * 两侧共用这一份逻辑 → Turn N 发送给模型的 User 消息 === Turn N+1 的 prior[k]。
 * 敏感轮次不得持久化这份上下文；存储层负责在写入及旧数据重载时将其清除。
 */
object ModelUserText {

    /** Fallback body when the user sent only attachments and no typed text. */
    const val ATTACHMENT_ONLY_BODY = "请仔细查看我上传的附件内容，并结合你的分析直接帮助我处理或回答。"

    /** Heading that introduces per-turn recalled topic cards. */
    const val RECALL_HEADING = "本轮相关主题卡（仅作背景资料）"

    fun timeSuffix(clockLabel: String?): String =
        clockLabel?.let { "\n\nCurrent local time: $it." }.orEmpty()

    /**
     * Compose the exact user text sent to the model for one turn.
     *
     * Order is part of the contract — changing it invalidates every persisted replay.
     * Replaying a stored [body] must pass an empty appendix/recall/checkpoint and the
     * original [clockLabel]; it then reproduces the original bytes exactly.
     */
    fun compose(
        body: String,
        appendix: String = "",
        recalled: String = "",
        checkpoint: String = "",
        clockLabel: String? = null,
    ): String = buildString {
        append(body.ifEmpty { ATTACHMENT_ONLY_BODY })
        if (appendix.isNotBlank()) {
            append("\n\n")
            append(appendix)
        }
        if (recalled.isNotEmpty()) {
            append("\n\n")
            append(RECALL_HEADING)
            append('\n')
            append(recalled)
        }
        if (checkpoint.isNotEmpty()) append(checkpoint)
        append(timeSuffix(clockLabel))
    }
}
