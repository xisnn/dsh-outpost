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

    /** Null leaves the caller's original JPEG and its dimensions intact. */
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
