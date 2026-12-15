package com.dshpocket.agent.core

/**
 * Pure JVM contract for deleting a single conversation message safely.
 *
 * Requires an exact match on index, role, and timestamp so a stale UI row
 * never deletes a different message after concurrent updates or compaction.
 */
data class ThreadMessageRef(
    val role: String,
    val at: Long,
    val attachmentIds: Set<String> = emptySet(),
)

data class SingleMessageDeletionPlan(
    val targetIndex: Int,
    val orphanAttachmentIds: Set<String>,
)

object ThreadMessageDeletionPolicy {
    fun clearsFinal(removedRun: String?, currentRun: String?, removedText: String, finalText: String?): Boolean =
        if (removedRun != null || currentRun != null) removedRun != null && removedRun == currentRun
        else finalText != null && removedText.trim() == finalText.trim()

    fun plan(
        messages: List<ThreadMessageRef>,
        index: Int,
        role: String,
        at: Long,
        otherRetainedAttachmentIds: Set<String> = emptySet(),
    ): SingleMessageDeletionPlan? {
        if (index !in messages.indices) return null
        val target = messages[index]
        if (target.role != role || target.at != at) return null
        val surviving = buildSet {
            addAll(otherRetainedAttachmentIds)
            for (i in messages.indices) {
                if (i != index) addAll(messages[i].attachmentIds)
            }
        }
        val orphans = target.attachmentIds - surviving
        return SingleMessageDeletionPlan(targetIndex = index, orphanAttachmentIds = orphans)
    }
}
