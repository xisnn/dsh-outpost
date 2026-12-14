package com.dshpocket.agent.core

object ScreenOcrFallbackPolicy {
    data class Region(val left: Int, val top: Int, val right: Int, val bottom: Int) {
        fun overlaps(other: Region) = left < other.right && right > other.left && top < other.bottom && bottom > other.top
    }
    data class Line(val text: String, val region: Region)
    fun eligible(screen: StepScreen, explicit: Boolean) = screen.pkg != null && screen.complete && screen.denial == null &&
        !AppCatalog.isPaymentRestricted(screen.pkg) && (explicit || screen.labels.filter(String::isNotBlank).distinct().size < 3)

    /** Coordinates use the same 0..1000 space for OCR and masked accessibility nodes. */
    fun sanitize(lines: List<Line>, masked: List<Region>): List<Line> {
        val normalized = lines.map { it.text.replace(Regex("(?<=\\p{IsHan})\\s+(?=\\p{IsHan})"), "") }
        val sensitivity = ScreenSensitivity.classify("ocr.window", null, false, normalized.map { ScreenSensitivity.Node(text = it, clickable = true) })
        if (sensitivity.sensitiveReason != null) return emptyList()
        return lines.mapIndexedNotNull { index, line ->
            val r = line.region
            if (line.text.isBlank() || r.left !in 0 until r.right || r.top !in 0 until r.bottom || r.right > 1000 || r.bottom > 1000) return@mapIndexedNotNull null
            val hide = index in sensitivity.maskedIndexes || masked.any(r::overlaps)
            Line(if (hide) ScreenSensitivity.MASK else line.text.trim().take(200), r)
        }.take(80)
    }
}
