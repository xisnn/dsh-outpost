package com.dshpocket.agent.core

/**
 * R27.13 run record and audit trail.
 *
 * The timeline shows, per step: what the assistant said, which tool ran, how
 * long it took, which guard fired, what the check concluded and whether a
 * confirmation was involved. Screenshots are referenced by id so the trail can
 * be replayed without carrying pixels.
 *
 * Approval decisions are recorded one by one. Password boxes and secrets are
 * stored as three asterisks after redaction. The trail exports to a local
 * archive of run.jsonl plus the logs.
 */
object RunAuditTrail {

    const val MASK = "***"

    enum class Tag { GUARD, CHECK, CONFIRMATION, APPROVAL, TOOL, SPEECH }

    data class Entry(
        val seq: Int,
        val at: Long,
        val step: Int,
        val tag: Tag,
        val said: String? = null,
        val tool: String? = null,
        val durationMs: Long? = null,
        val guard: String? = null,
        val verdict: String? = null,
        val confirmation: String? = null,
        val screenshotId: String? = null,
    ) {
        fun toJsonLine(): String = buildString {
            append('{')
            append("\"seq\":").append(seq)
            append(",\"at\":").append(at)
            append(",\"step\":").append(step)
            append(",\"tag\":\"").append(tag.name.lowercase()).append('"')
            said?.let { append(",\"said\":\"").append(escape(it)).append('"') }
            tool?.let { append(",\"tool\":\"").append(escape(it)).append('"') }
            durationMs?.let { append(",\"durationMs\":").append(it) }
            guard?.let { append(",\"guard\":\"").append(escape(it)).append('"') }
            verdict?.let { append(",\"verdict\":\"").append(escape(it)).append('"') }
            confirmation?.let { append(",\"confirmation\":\"").append(escape(it)).append('"') }
            screenshotId?.let { append(",\"screenshotId\":\"").append(escape(it)).append('"') }
            append('}')
        }
    }

    private fun escape(value: String): String =
        value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "")

    private val SECRET_LINE = Regex(
        "(?i)(password|passwd|secret|token|api[_-]?key|密码|口令|密钥|验证码)\\s*[:：=]\\s*\\S+",
    )

    /** Redact before anything reaches the record. */
    fun redact(value: String): String = EvidenceLedger.redact(
        value.replace(SECRET_LINE) { match ->
            match.value.substringBefore(':').substringBefore('：') + ": " + MASK
        },
    )

    class Trail {
        private val entries = mutableListOf<Entry>()
        private var seq = 1

        fun add(
            step: Int,
            tag: Tag,
            at: Long = System.currentTimeMillis(),
            said: String? = null,
            tool: String? = null,
            durationMs: Long? = null,
            guard: String? = null,
            verdict: String? = null,
            confirmation: String? = null,
            screenshotId: String? = null,
        ): Entry {
            val entry = Entry(
                seq = seq++,
                at = at,
                step = step,
                tag = tag,
                said = said?.let(::redact),
                tool = tool,
                durationMs = durationMs,
                guard = guard,
                verdict = verdict,
                confirmation = confirmation,
                screenshotId = screenshotId,
            )
            entries += entry
            return entry
        }

        /** One approval decision, recorded on its own line. */
        fun approval(step: Int, tool: String, decision: String, at: Long = System.currentTimeMillis()): Entry =
            add(step, Tag.APPROVAL, at, tool = tool, verdict = decision, confirmation = "approval")

        fun entries(): List<Entry> = entries.toList()

        fun screenshots(): List<String> = entries.mapNotNull { it.screenshotId }.distinct()

        fun toJsonl(): String = entries.joinToString("\n") { it.toJsonLine() }

        fun clear() {
            entries.clear()
            seq = 1
        }
    }

    /** Replay of the screenshots a run produced. */
    data class Replay(
        val screenshotIds: List<String>,
        val speeds: List<Double>,
        val seekable: Boolean,
    )

    const val SPEED_HALF = 0.5
    const val SPEED_NORMAL = 1.0
    const val SPEED_DOUBLE = 2.0

    fun replay(screenshotIds: List<String>): Replay =
        Replay(screenshotIds, listOf(SPEED_HALF, SPEED_NORMAL, SPEED_DOUBLE), seekable = screenshotIds.isNotEmpty())

    /** The files a local export contains. */
    data class ExportManifest(val files: List<String>)

    fun exportManifest(): ExportManifest = ExportManifest(listOf("run.jsonl", "logs/"))

    const val EXPORT_ARCHIVE = "run-export.zip"
}