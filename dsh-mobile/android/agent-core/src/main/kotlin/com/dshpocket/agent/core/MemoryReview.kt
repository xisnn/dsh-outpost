package com.dshpocket.agent.core

import java.text.Normalizer
import java.util.Locale

data class ReviewNote(val id: String, val key: String, val value: String, val kind: String, val pinned: Boolean,
    val enabled: Boolean, val updated: Long, val flag: String = "")
data class NoteChange(val id: String, val key: String, val reason: String, val remove: Boolean = false)

object MemoryReview {
    private val whitespace = Regex("\\s+")
    private fun key(value: String) = Normalizer.normalize(value, Normalizer.Form.NFKC).trim().lowercase(Locale.ROOT).replace(whitespace, " ")
    /** The caller supplies exactly one scope. A conflicting value needs a human decision. */
    fun plan(notes: List<ReviewNote>, now: Long): List<NoteChange> = buildList {
        val groups = notes.sortedWith(compareByDescending<ReviewNote> { it.pinned }.thenByDescending { it.updated }.thenBy { it.id })
            .groupBy { key(it.key) to it.kind }
        for (group in groups.values) {
            val seen = mutableSetOf<Pair<String, Boolean>>()
            val values = group.filter { it.enabled }.map { it.value.trim() }.distinct()
            for (note in group) {
                val unique = seen.add(note.value.trim() to note.enabled)
                if (note.pinned) continue
                if (!unique) { add(NoteChange(note.id, note.key, "合并重复", true)); continue }
                val flag = when {
                    values.size > 1 && note.enabled -> "内容矛盾，待核对"
                    note.updated > 0 && now - note.updated > 180L * 86_400_000 -> "超过 180 天未更新，待核对"
                    else -> ""
                }
                if (flag != note.flag) add(NoteChange(note.id, note.key, flag))
            }
        }
    }
}
