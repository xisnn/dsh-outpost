package com.dshpocket.agent.core

import kotlin.math.roundToInt

/** Plans labels in JPEG pixel space without depending on Android. */
object SomOverlayPlanner {
    const val MAX_MARKS = 48
    const val MAX_LEGEND_CHARS = 2_400

    data class Bounds(val left: Int, val top: Int, val right: Int, val bottom: Int) {
        val width get() = right - left
        val height get() = bottom - top
        val area get() = width.toLong() * height

        fun overlaps(other: Bounds, gap: Int): Boolean =
            left < other.right + gap && right + gap > other.left &&
                top < other.bottom + gap && bottom + gap > other.top
    }

    data class Element(
        val id: String,
        val bounds: Bounds,
        val text: String = "",
        val description: String = "",
        val hintText: String = "",
        val resourceId: String = "",
        val className: String = "",
        val clickable: Boolean = false,
        val editable: Boolean = false,
        val scrollable: Boolean = false,
        val enabled: Boolean = true,
        val isPassword: Boolean = false,
        val visible: Boolean = true,
    )

    data class Mark(val id: String, val outline: Bounds, val label: Bounds)
    data class Plan(val marks: List<Mark>, val legend: String, val textSize: Int)

    private data class Candidate(val element: Element, val outline: Bounds, val caption: String, val priority: Int)
    private val elementId = Regex("[a-zA-Z]?\\d{1,6}")
    private val captionBreaks = Regex("[\\s\\p{Z}\\p{Cc}\\p{Cf}]+")

    fun plan(elements: List<Element>, displayWidth: Int, displayHeight: Int, imageWidth: Int, imageHeight: Int): Plan {
        if (minOf(displayWidth, displayHeight, imageWidth, imageHeight) <= 0) return Plan(emptyList(), "", 0)
        val scale = minOf(imageWidth.toDouble() / displayWidth, imageHeight.toDouble() / displayHeight)
        val offsetX = (imageWidth - displayWidth * scale) / 2
        val offsetY = (imageHeight - displayHeight * scale) / 2
        val imageArea = imageWidth.toLong() * imageHeight
        val textSize = (minOf(imageWidth, imageHeight) / 34).coerceIn(12, 26)
        val candidates = elements.mapNotNull { element ->
            if (!element.visible || element.isPassword || !elementId.matches(element.id)) return@mapNotNull null
            val bounds = element.bounds
            if (bounds.left >= bounds.right || bounds.top >= bounds.bottom) return@mapNotNull null
            val left = bounds.left.coerceIn(0, displayWidth)
            val top = bounds.top.coerceIn(0, displayHeight)
            val right = bounds.right.coerceIn(0, displayWidth)
            val bottom = bounds.bottom.coerceIn(0, displayHeight)
            if (left >= right || top >= bottom) return@mapNotNull null
            val outline = Bounds(
                (left * scale + offsetX).roundToInt().coerceIn(0, imageWidth),
                (top * scale + offsetY).roundToInt().coerceIn(0, imageHeight),
                (right * scale + offsetX).roundToInt().coerceIn(0, imageWidth),
                (bottom * scale + offsetY).roundToInt().coerceIn(0, imageHeight),
            )
            if (outline.width <= 0 || outline.height <= 0) return@mapNotNull null
            val caption = sequenceOf(element.hintText.takeIf { element.editable }.orEmpty(), element.text,
                element.description, element.hintText, element.resourceId)
                .map { it.replace(captionBreaks, " ").trim() }
                .firstOrNull { it.isNotEmpty() }.orEmpty()
            if (!element.clickable && !element.editable && caption.isEmpty()) return@mapNotNull null
            if (outline.area >= imageArea * 0.85 && (element.scrollable || !element.editable)) return@mapNotNull null
            val priority = when {
                element.editable && element.enabled -> 0
                element.clickable && element.enabled && caption.isNotEmpty() -> 1
                element.clickable && element.enabled -> 2
                else -> 3
            }
            Candidate(element, outline, caption, priority)
        }.sortedWith(compareBy<Candidate> { it.priority }.thenBy { it.outline.area })

        val marks = mutableListOf<Mark>()
        val legend = StringBuilder()
        val markedBounds = mutableSetOf<Bounds>()
        val markedIds = mutableSetOf<String>()
        for ((element, outline, caption) in candidates) {
            if (marks.size == MAX_MARKS) break
            if (outline in markedBounds || element.id in markedIds) continue
            val role = when {
                !element.enabled -> "不可用"
                element.editable -> "输入框"
                element.clickable || element.className.endsWith("Button") -> "按钮"
                else -> "文本"
            }
            val line = "${element.id} [$role]" + if (caption.isEmpty()) "" else " ${caption.take(56)}"
            if (legend.length + line.length + 1 > MAX_LEGEND_CHARS) continue
            val label = placeLabel(outline, element.id, textSize, imageWidth, imageHeight, marks) ?: continue
            marks += Mark(element.id, outline, label)
            markedBounds += outline
            markedIds += element.id
            if (legend.isNotEmpty()) legend.append('\n')
            legend.append(line)
        }
        return Plan(marks, legend.toString(), textSize)
    }

    private fun placeLabel(
        outline: Bounds,
        id: String,
        textSize: Int,
        imageWidth: Int,
        imageHeight: Int,
        marks: List<Mark>,
    ): Bounds? {
        val width = (id.length * textSize * 0.7).roundToInt() + 8
        val height = textSize + 6
        if (width > imageWidth || height > imageHeight) return null
        val xs = listOf(outline.left, outline.right - width, (outline.left + outline.right - width) / 2)
        val ys = listOf(outline.top - height, outline.top, outline.bottom, outline.bottom - height)
        for (y in ys) {
            for (x in xs) {
                val left = x.coerceIn(0, imageWidth - width)
                val top = y.coerceIn(0, imageHeight - height)
                val label = Bounds(left, top, left + width, top + height)
                if (marks.none { it.label.overlaps(label, gap = 2) }) return label
            }
        }
        return null
    }
}
