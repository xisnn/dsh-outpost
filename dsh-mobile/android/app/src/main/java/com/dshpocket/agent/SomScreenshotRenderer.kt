package com.dshpocket.agent

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import com.dshpocket.agent.core.SomOverlayPlanner
import java.io.ByteArrayOutputStream
import kotlin.math.abs

internal object SomScreenshotRenderer {
    data class Annotated(val jpegBytes: ByteArray, val legend: String, val elementIds: Set<String>)

    fun confirm(shot: PhoneScreenshotResult, screen: PhoneSnapshot, visible: android.graphics.Rect, box: List<Int>): ByteArray? {
        val display = com.dshpocket.agent.core.VisionRoles.pixelBox(box, shot.displayWidth, shot.displayHeight) ?: return null
        val area = android.graphics.Rect(display[0], display[1], display[2], display[3])
        if (!visible.contains(area) || screen.elements.any { (it.isPassword || it.masked) && android.graphics.Rect.intersects(area, it.bounds) }) return null
        val pixels = com.dshpocket.agent.core.VisionRoles.pixelBox(box, shot.width, shot.height) ?: return null
        val bytes = shot.jpegBytes ?: return null
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inMutable = true }) ?: return null
        return try {
            if (!bitmap.isMutable || bitmap.width != shot.width || bitmap.height != shot.height) return null
            val paint = Paint().apply { color = Color.RED; style = Paint.Style.STROKE; strokeWidth = 2f }
            Canvas(bitmap).drawRect(pixels[0].toFloat(), pixels[1].toFloat(), pixels[2].toFloat(), pixels[3].toFloat(), paint)
            ByteArrayOutputStream().use { output ->
                if (bitmap.compress(Bitmap.CompressFormat.JPEG, 90, output)) output.toByteArray() else null
            }
        } finally { bitmap.recycle() }
    }

    /** An unmarked image is still an observation and must carry the same privacy masks. */
    fun redact(shot: PhoneScreenshotResult, screen: PhoneSnapshot, visible: android.graphics.Rect): PhoneScreenshotResult? {
        if (screen.sensitive || screen.locked || screen.truncated) return null
        val protected = screen.elements.filter { it.masked || it.isPassword }
        if (protected.any { it.bounds.isEmpty }) return null
        if (screen.windowId < 0 || screen.error != null || screen.displayId != shot.displayId || visible.isEmpty) return null
        val bytes = shot.jpegBytes ?: return null
        if (shot.displayWidth <= 0 || shot.displayHeight <= 0) return null
        val sx = shot.width.toFloat() / shot.displayWidth
        val sy = shot.height.toFloat() / shot.displayHeight
        val aspect = shot.displayWidth.toDouble() / shot.displayHeight
        if (abs(shot.width - shot.height * aspect) > maxOf(2.0, aspect * 2)) return null
        val full = android.graphics.Rect(0, 0, shot.displayWidth, shot.displayHeight)
        if (!full.contains(visible)) return null
        if (protected.isEmpty() && visible == full) return shot
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inMutable = true }) ?: return null
        return try {
            if (!bitmap.isMutable || bitmap.width != shot.width || bitmap.height != shot.height) return null
            val canvas = Canvas(bitmap)
            val paint = Paint().apply { color = Color.BLACK }
            // Preserve coordinate space while excluding pixels belonging to other windows.
            val w = bitmap.width.toFloat()
            val h = bitmap.height.toFloat()
            canvas.drawRect(0f, 0f, w, kotlin.math.ceil(visible.top * sy), paint)
            canvas.drawRect(0f, kotlin.math.floor(visible.bottom * sy), w, h, paint)
            canvas.drawRect(0f, 0f, kotlin.math.ceil(visible.left * sx), h, paint)
            canvas.drawRect(kotlin.math.floor(visible.right * sx), 0f, w, h, paint)
            for (element in protected) {
                val r = element.bounds
                canvas.drawRect(kotlin.math.floor(r.left * sx), kotlin.math.floor(r.top * sy),
                    kotlin.math.ceil(r.right * sx), kotlin.math.ceil(r.bottom * sy), paint)
            }
            ByteArrayOutputStream().use { out ->
                if (bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)) shot.copy(jpegBytes = out.toByteArray()) else null
            }
        } finally { bitmap.recycle() }
    }

    /** Null leaves the caller's privacy-filtered JPEG and its dimensions intact. */
    fun render(shot: PhoneScreenshotResult, screen: PhoneSnapshot): Annotated? = runCatching {
        val original = shot.jpegBytes ?: return null
        if (shot.displayWidth <= 0 || shot.displayHeight <= 0) return null
        val aspect = shot.displayWidth.toDouble() / shot.displayHeight
        // Capture resizes the whole display. Allow rounding, but skip the overlay
        // if rotation or stale display metrics make the bounds unreliable.
        if (abs(shot.width - shot.height * aspect) > maxOf(2.0, aspect * 2)) return null
        val elements = screen.elements.map { element ->
            val bounds = element.bounds
            SomOverlayPlanner.Element(
                id = element.id,
                bounds = SomOverlayPlanner.Bounds(bounds.left, bounds.top, bounds.right, bounds.bottom),
                text = element.text,
                description = element.description,
                hintText = element.hintText,
                resourceId = element.resourceId,
                className = element.className,
                clickable = element.clickable,
                editable = element.editable,
                scrollable = element.scrollable,
                enabled = element.enabled,
                isPassword = element.isPassword,
            )
        }
        val plan = SomOverlayPlanner.plan(elements, shot.displayWidth, shot.displayHeight, shot.width, shot.height)
        if (plan.marks.isEmpty()) return null
        val options = BitmapFactory.Options().apply {
            inMutable = true
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val bitmap = BitmapFactory.decodeByteArray(original, 0, original.size, options) ?: return null
        try {
            if (!bitmap.isMutable || bitmap.width != shot.width || bitmap.height != shot.height) return null
            draw(Canvas(bitmap), plan)
            ByteArrayOutputStream().use { output ->
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 90, output)) return null
                Annotated(output.toByteArray(), plan.legend, plan.marks.map { it.id }.toSet())
            }
        } finally {
            bitmap.recycle()
        }
    }.getOrNull()

    private fun draw(canvas: Canvas, plan: SomOverlayPlanner.Plan) {
        val outline = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
        val background = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK }
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
            textSize = plan.textSize.toFloat()
        }
        val baselineOffset = (text.ascent() + text.descent()) / 2
        for (mark in plan.marks) {
            val bounds = mark.outline
            outline.color = Color.BLACK
            outline.strokeWidth = 4f
            canvas.drawRect(bounds.left.toFloat(), bounds.top.toFloat(), bounds.right.toFloat(), bounds.bottom.toFloat(), outline)
            outline.color = Color.YELLOW
            outline.strokeWidth = 2f
            canvas.drawRect(bounds.left.toFloat(), bounds.top.toFloat(), bounds.right.toFloat(), bounds.bottom.toFloat(), outline)
        }
        for (mark in plan.marks) {
            val label = mark.label
            canvas.drawRoundRect(label.left.toFloat(), label.top.toFloat(), label.right.toFloat(), label.bottom.toFloat(), 3f, 3f, background)
            canvas.drawText(mark.id, (label.left + label.right) / 2f, (label.top + label.bottom) / 2f - baselineOffset, text)
        }
    }
}
