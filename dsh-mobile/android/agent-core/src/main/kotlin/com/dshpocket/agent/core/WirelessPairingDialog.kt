package com.dshpocket.agent.core

/** Match visible, non-editable labels from a single Settings window. Never join unrelated digits. */
object WirelessPairingDialog {
    class Fields(val code: String, val port: Int?)

    private val label = Regex("""(?:无线调试|wlan|wi[\s‑-]?fi)?\s*(?:配对码|pairing code)\s*[:：]?""", RegexOption.IGNORE_CASE)
    private val digits = Regex("""[0-9]{6}""")
    private val endpoint = Regex("""(?:\b(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-fA-F:]+])[:：](\d{1,5})\b""")

    fun read(
        packageName: String?,
        lines: List<String>,
        codeById: String? = null,
        endpointById: String? = null,
    ): Fields? {
        if (packageName != "com.android.settings") return null
        val directCode = codeById?.trim()?.takeIf(digits::matches)
        val code = directCode ?: lines.mapIndexedNotNull { i, text ->
            val match = label.find(text.trim()) ?: return@mapIndexedNotNull null
            val value = text.trim().substring(match.range.last + 1).trim()
                .ifEmpty { lines.getOrNull(i + 1)?.trim().orEmpty() }
            value.takeIf(digits::matches)
        }.distinct().singleOrNull() ?: return null

        val directPort = endpointById?.let { raw ->
            endpoint.findAll(raw).map { it.groupValues[1].toInt() }.distinct().singleOrNull()
                ?.takeIf { it in 1..65535 }
        }
        val port = directPort ?: lines.flatMap { endpoint.findAll(it).map { m -> m.groupValues[1].toInt() } }
            .distinct().singleOrNull()?.takeIf { it in 1..65535 }
        return Fields(code, port)
    }
}
