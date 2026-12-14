package com.dshpocket.agent.core

/** Facts supplied by Android for one assist gesture. */
object AssistantPage {
    const val MAX_NODES = 1536
    const val MAX_WINDOWS = 8
    const val SUMMARY_CHARS = 1500

    fun allowsPackage(pkg: String?, own: String, blocked: Set<String>, sensitive: Boolean,
        financialLabel: Boolean, locked: Boolean): Boolean = !pkg.isNullOrBlank() && pkg != own &&
        pkg !in blocked && !sensitive && !financialLabel && !locked && !QuickPassSafety.blockedPackage(pkg)

    // Android can omit both inputType and text on password editors.
    fun privateField(blocked: Boolean, className: String?, inputType: Int, htmlTag: String?, hints: List<String>): Boolean =
        blocked || inputType != 0 || className.orEmpty().contains("EditText", ignoreCase = true) ||
            htmlTag?.lowercase() in setOf("input", "textarea") || hints.any {
                it.contains("password", true) || it.contains("oneTimeCode", true) || it.contains("creditCard", true)
            }

    fun summary(pkg: String, nodes: List<ScreenSensitivity.Node>): String? {
        val verdict = ScreenSensitivity.classify(pkg, null, false, nodes)
        if (verdict.sensitiveReason != null) return null
        val lines = linkedSetOf<String>()
        for ((index, node) in nodes.withIndex()) {
            if (index in verdict.maskedIndexes || node.editable) continue
            for (label in listOf(node.text, node.description)) {
                val clean = label.trim()
                if (clean.isNotEmpty() && DemonstrationDraftBuilder.safe(clean)) lines += clean
            }
        }
        return lines.take(20).joinToString("\n").take(SUMMARY_CHARS).ifBlank { null }
    }
}
