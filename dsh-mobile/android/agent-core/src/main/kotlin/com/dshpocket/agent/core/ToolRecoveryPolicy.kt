package com.dshpocket.agent.core

enum class ToolErrorCategory {
    UNKNOWN_TOOL,
    INVALID_ARGS,
    NOT_FOUND,
    PERMISSION_DENIED,
    TRANSIENT,
    STALE_UI,
    LOOP_BLOCKED,
    FATAL,
}

data class RetryConfig(
    val maxReadToolRetries: Int = 1,
    val maxModelRetries: Int = 0,
    val baseDelayMs: Long = 0L,
)

/**
 * Classifies tool/model failures and attaches concise corrective recovery hints
 * so AgentLoop can recover from read-only hiccups and stop doom loops safely.
 */
object ToolRecoveryPolicy {
    fun classifyToolError(toolName: String, status: ToolStatus, content: String): ToolErrorCategory {
        val lower = content.lowercase()
        if (lower.contains("unknown tool")) return ToolErrorCategory.UNKNOWN_TOOL
        if (lower.startsWith("loop_guard:") || lower.contains("loop_guard")) return ToolErrorCategory.LOOP_BLOCKED
        if (status == ToolStatus.DENIED || lower.contains("permission denied") || lower.contains("hard_deny") || lower.contains("rejected")) {
            return ToolErrorCategory.PERMISSION_DENIED
        }
        if (
            "stale_node" in lower ||
            "node_unverifiable" in lower ||
            "accessibility" in lower && ("not connected" in lower || "disabled" in lower) ||
            "screen changed" in lower ||
            "element not found" in lower
        ) {
            return ToolErrorCategory.STALE_UI
        }
        if (
            "required" in lower ||
            "missing argument" in lower ||
            "invalid argument" in lower ||
            "must be" in lower ||
            "malformed" in lower ||
            "empty path" in lower
        ) {
            return ToolErrorCategory.INVALID_ARGS
        }
        if ("not found" in lower || "does not exist" in lower || "no such file" in lower) {
            return ToolErrorCategory.NOT_FOUND
        }
        if (
            "timeout" in lower ||
            "timed out" in lower ||
            "temporar" in lower ||
            "rate limit" in lower ||
            "429" in lower ||
            "502" in lower ||
            "503" in lower ||
            "504" in lower ||
            "connection reset" in lower ||
            "try again" in lower ||
            "eof" in lower ||
            "unavailable" in lower
        ) {
            return ToolErrorCategory.TRANSIENT
        }
        return ToolErrorCategory.FATAL
    }

    fun isRetryableReadError(risk: ToolRisk, status: ToolStatus, content: String): Boolean {
        if (risk != ToolRisk.READ || status != ToolStatus.ERROR) return false
        return classifyToolError("", status, content) == ToolErrorCategory.TRANSIENT
    }

    fun isRetryableModelFailure(code: String, message: String): Boolean {
        val cleanCode = code.trim().lowercase()
        val cleanMsg = message.trim().lowercase()
        if (
            cleanCode in setOf("http-400", "http-401", "http-403", "http-404", "cancelled", "missing-key", "missing-model", "invalid-model", "invalid-base-url", "insecure-base-url")
        ) {
            return false
        }
        if (cleanCode in setOf("http-408", "http-429", "http-502", "http-503", "http-504", "empty-reply")) {
            return true
        }
        if (cleanCode == "model-transport") {
            return "timeout" in cleanMsg ||
                "timed out" in cleanMsg ||
                "reset" in cleanMsg ||
                "eof" in cleanMsg ||
                "socket" in cleanMsg ||
                "temporar" in cleanMsg ||
                "refused" in cleanMsg ||
                cleanMsg.isBlank()
        }
        return false
    }

    fun isVisionUnsupportedModelFailure(code: String, message: String): Boolean {
        val cleanCode = code.trim().lowercase()
        if (cleanCode !in setOf("http-400", "http-422", "provider-error", "invalid-model")) {
            return false
        }
        val lower = message.trim().lowercase()
        if (
            "image_url" in lower ||
            "input_image" in lower ||
            "inline_data" in lower ||
            "inlinedata" in lower ||
            "multimodal" in lower ||
            "multi-modal" in lower ||
            "vision" in lower
        ) {
            return true
        }
        return "image" in lower && (
            "not support" in lower ||
                "unsupported" in lower ||
                "does not support" in lower ||
                "cannot" in lower ||
                "invalid content" in lower ||
                "expected string" in lower ||
                "unknown variant" in lower
            )
    }

    fun suggestSimilarTools(
        unknownName: String,
        availableNames: Collection<String>,
        limit: Int = 3,
    ): List<String> {
        val target = unknownName.trim().lowercase()
        if (target.isEmpty() || availableNames.isEmpty()) return emptyList()
        val targetTokens = target.split('_', '-', '.').filter { it.isNotEmpty() }.toSet()
        return availableNames
            .asSequence()
            .distinct()
            .map { candidate ->
                val lower = candidate.lowercase()
                val candTokens = lower.split('_', '-', '.').filter { it.isNotEmpty() }.toSet()
                val sharedTokens = targetTokens.intersect(candTokens).size
                val dist = levenshtein(target, lower)
                val prefixBonus = if (lower.startsWith(target.take(4))) 2 else 0
                val score = dist - sharedTokens * 2 - prefixBonus
                candidate to score
            }
            .sortedWith(compareBy<Pair<String, Int>> { it.second }.thenBy { it.first })
            .take(limit.coerceAtLeast(1))
            .map { it.first }
            .toList()
    }

    fun formatToolFeedback(
        call: ToolCall,
        tool: AgentTool?,
        result: ToolResult,
        availableToolNames: Collection<String>,
        repeatFailureCount: Int,
    ): String {
        if (result.status == ToolStatus.OK) return result.content
        val base = when (result.status) {
            ToolStatus.DENIED -> "DENIED: ${result.content}"
            ToolStatus.ERROR -> "ERROR: ${result.content}"
            ToolStatus.OK -> result.content
        }
        val category = classifyToolError(call.name, result.status, result.content)
        val hint = when (category) {
            ToolErrorCategory.UNKNOWN_TOOL -> {
                val suggestions = suggestSimilarTools(call.name, availableToolNames)
                if (suggestions.isNotEmpty()) {
                    "Tool '${call.name}' does not exist. Try one of: ${suggestions.joinToString(", ")}."
                } else {
                    "Tool '${call.name}' is unavailable in the current session."
                }
            }
            ToolErrorCategory.INVALID_ARGS -> {
                @Suppress("UNCHECKED_CAST")
                val required = (tool?.spec?.parameters?.get("required") as? List<String>)?.filter { it.isNotBlank() }
                if (!required.isNullOrEmpty()) {
                    "Check arguments for ${call.name}; required parameters: ${required.joinToString(", ")}."
                } else {
                    "Check parameter names/types against the schema of ${call.name}."
                }
            }
            ToolErrorCategory.NOT_FOUND -> {
                if (call.name.startsWith("workspace_")) {
                    "Verify the relative path with workspace_list before retrying."
                } else {
                    "Verify the target identifier exists before calling ${call.name}."
                }
            }
            ToolErrorCategory.STALE_UI -> "UI state changed or element is stale; call phone_screen first to get a fresh snapshot."
            ToolErrorCategory.PERMISSION_DENIED -> "Do not repeat the denied call; inform the user or pick a safer alternative."
            ToolErrorCategory.LOOP_BLOCKED -> "Same call failed repeatedly; switch strategy or summarize the blocker for the user."
            ToolErrorCategory.TRANSIENT -> "Transient failure occurred; retry with different scope or report if it persists."
            ToolErrorCategory.FATAL -> ""
        }
        val extraLoopWarning = if (repeatFailureCount == 2 && category != ToolErrorCategory.LOOP_BLOCKED) {
            " Warning: this exact call has failed twice; a 3rd repeat will be blocked."
        } else {
            ""
        }
        val combinedHint = (hint + extraLoopWarning).trim()
        return if (combinedHint.isEmpty()) base else "$base\n[Recovery Hint: $combinedHint]"
    }

    private fun levenshtein(a: String, b: String): Int {
        if (a == b) return 0
        if (a.isEmpty()) return b.length
        if (b.isEmpty()) return a.length
        var prev = IntArray(b.length + 1) { it }
        var curr = IntArray(b.length + 1)
        for (i in a.indices) {
            curr[0] = i + 1
            for (j in b.indices) {
                val cost = if (a[i] == b[j]) 0 else 1
                curr[j + 1] = minOf(curr[j] + 1, prev[j + 1] + 1, prev[j] + cost)
            }
            val tmp = prev
            prev = curr
            curr = tmp
        }
        return prev[b.length]
    }
}
