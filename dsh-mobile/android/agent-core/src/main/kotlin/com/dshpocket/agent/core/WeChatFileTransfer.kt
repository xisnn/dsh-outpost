package com.dshpocket.agent.core

/** Evidence from the active WeChat confirmation window only. The model supplies none of it. */
object WeChatFileTransfer {
    const val PACKAGE = "com.tencent.mm"
    private val RECIPIENTS = setOf("文件传输助手", "File Transfer")
    private val SEND_LABELS = setOf("发送", "Send")
    private val CANCEL_LABELS = setOf("取消", "Cancel")
    private val CONFIRMATION_LABELS = setOf("发送给", "发送给：", "将发送给", "将发送给：", "Send to", "Send to:")

    data class Confirmation(
        val documentName: String,
        val visibleLabels: List<String>,
        val hasRecipientSelector: Boolean = false,
        val complete: Boolean = true,
    )

    fun verified(confirmation: Confirmation, targetText: String?, targetDescription: String?): Boolean {
        val target = listOfNotNull(targetText, targetDescription).filter { it.isNotBlank() }.distinct()
        if (!confirmation.complete || confirmation.hasRecipientSelector || target.singleOrNull() !in SEND_LABELS) return false
        val name = confirmation.documentName
        if (name.isBlank() || '/' in name || '\\' in name) return false
        val labels = confirmation.visibleLabels
        return labels.size == 5 && labels.count { it in RECIPIENTS } == 1 &&
            labels.count { it == name } == 1 &&
            labels.count { it in SEND_LABELS } == 1 &&
            labels.count { it in CANCEL_LABELS } == 1 &&
            labels.count { it in CONFIRMATION_LABELS } == 1
    }
}
