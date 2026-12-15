package com.dshpocket.agent

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.os.Build
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import com.dshpocket.agent.core.PdfAlignment
import com.dshpocket.agent.core.PdfBlock
import com.dshpocket.agent.core.PdfContent
import com.dshpocket.agent.core.PdfLayoutPlanner
import com.dshpocket.agent.core.PdfMeasuredText
import com.dshpocket.agent.core.PdfPlacement
import com.dshpocket.agent.core.PdfRendererEngine
import com.dshpocket.agent.core.PdfText
import java.io.OutputStream
import kotlin.math.ceil

internal class AndroidPdfRendererEngine : PdfRendererEngine {
    private val planner = PdfLayoutPlanner(::measure)

    override fun write(content: PdfContent, output: OutputStream): Int {
        val plan = planner.plan(content)
        val images = content.blocks.count { it is PdfBlock.Image }.coerceAtLeast(1)
        // Skia may retain image pixels until the document is written.
        val imagePixelLimit = minOf(1_500_000, 8_000_000 / images)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        val document = PdfDocument()
        try {
            plan.pages.forEachIndexed { index, placements ->
                val info = PdfDocument.PageInfo.Builder(plan.width, plan.height, index + 1).create()
                val page = document.startPage(info)
                try {
                    for (placement in placements) {
                        when (placement) {
                            is PdfPlacement.Text -> drawText(page.canvas, placement)
                            is PdfPlacement.Cell -> drawCell(page.canvas, paint, placement)
                            is PdfPlacement.Image -> drawImage(page.canvas, paint, placement, imagePixelLimit)
                        }
                    }
                } finally {
                    document.finishPage(page)
                }
            }
            document.writeTo(output)
        } finally {
            document.close()
        }
        return plan.pages.size
    }

    private fun measure(text: PdfText, width: Int): PdfMeasuredText {
        val styled = SpannableStringBuilder()
        for (run in text.runs) {
            if (run.text.isEmpty()) continue
            val start = styled.length
            styled.append(run.text.replace("\r\n", "\n").replace('\r', '\n'))
            val style = (if (run.bold) Typeface.BOLD else 0) or (if (run.italic) Typeface.ITALIC else 0)
            if (style != Typeface.NORMAL) styled.setSpan(StyleSpan(style), start, styled.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            HIGHLIGHTS[run.highlight]?.let { highlight ->
                styled.setSpan(BackgroundColorSpan(highlight), start, styled.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                if (run.highlight in DARK_HIGHLIGHTS) {
                    styled.setSpan(ForegroundColorSpan(0xffffffff.toInt()), start, styled.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
        }
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
            textSize = text.size
            color = if (text.muted) 0xff475569.toInt() else 0xff182230.toInt()
            typeface = if (text.monospace) Typeface.MONOSPACE else Typeface.DEFAULT
        }
        val direction = TextDirectionHeuristics.FIRSTSTRONG_LTR
        val rtl = direction.isRtl(styled, 0, styled.length)
        val alignment = when (text.alignment) {
            PdfAlignment.CENTER -> Layout.Alignment.ALIGN_CENTER
            PdfAlignment.LEFT -> if (rtl) Layout.Alignment.ALIGN_OPPOSITE else Layout.Alignment.ALIGN_NORMAL
            PdfAlignment.RIGHT -> if (rtl) Layout.Alignment.ALIGN_NORMAL else Layout.Alignment.ALIGN_OPPOSITE
            PdfAlignment.JUSTIFY -> Layout.Alignment.ALIGN_NORMAL
        }
        val builder = StaticLayout.Builder.obtain(styled, 0, styled.length, paint, width)
            .setAlignment(alignment)
            .setTextDirection(direction)
            .setIncludePad(true)
            .setLineSpacing(1f, 1f)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) builder.setUseLineSpacingFromFallbacks(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && text.alignment == PdfAlignment.JUSTIFY) {
            builder.setJustificationMode(Layout.JUSTIFICATION_MODE_INTER_WORD)
        }
        return AndroidText(text, builder.build())
    }

    private class AndroidText(override val source: PdfText, val layout: StaticLayout) : PdfMeasuredText {
        override val lineCount get() = layout.lineCount
        override fun lineTop(line: Int) = layout.getLineTop(line)
    }

    private fun drawText(canvas: Canvas, text: PdfPlacement.Text) {
        val layout = (text.layout as AndroidText).layout
        val top = layout.getLineTop(text.firstLine)
        val bottom = layout.getLineTop(text.endLine)
        val saved = canvas.save()
        try {
            canvas.clipRect(text.x, text.y, text.x + text.width, text.y + bottom - top)
            canvas.translate(text.x, text.y - top)
            layout.draw(canvas)
        } finally {
            canvas.restoreToCount(saved)
        }
    }

    private fun drawCell(canvas: Canvas, paint: Paint, cell: PdfPlacement.Cell) {
        val right = cell.x + cell.width
        val bottom = cell.y + cell.height
        if (cell.header) {
            paint.style = Paint.Style.FILL
            paint.color = 0xffe8eef5.toInt()
            canvas.drawRect(cell.x, cell.y, right, bottom, paint)
        }
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 0.5f
        paint.color = 0xffa7b4c2.toInt()
        canvas.drawRect(cell.x, cell.y, right, bottom, paint)
    }

    private fun drawImage(canvas: Canvas, paint: Paint, image: PdfPlacement.Image, pixelLimit: Int) {
        val bytes = image.bytes
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val width = bounds.outWidth
        val height = bounds.outHeight
        require(width in 1..8192 && height in 1..8192 && bounds.outMimeType in setOf("image/png", "image/jpeg")) {
            "PDF images must be PNG or JPEG with dimensions of 1–8192 pixels"
        }
        val targetSide = ceil(maxOf(image.width, image.height) * 2).toInt().coerceIn(1, 2048)
        var sample = 1
        fun scaled(dimension: Int) = (dimension + sample - 1) / sample
        while (maxOf(scaled(width), scaled(height)) > targetSide || scaled(width).toLong() * scaled(height) > pixelLimit) {
            sample *= 2
        }
        val options = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
            inScaled = false
        }
        val bitmap = requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)) { "invalid PDF image" }
        try {
            paint.style = Paint.Style.FILL
            paint.color = 0xff000000.toInt()
            canvas.drawBitmap(bitmap, null, RectF(image.x, image.y, image.x + image.width, image.y + image.height), paint)
        } finally {
            bitmap.recycle()
        }
    }

    private companion object {
        val HIGHLIGHTS = mapOf(
            "black" to 0xff000000.toInt(), "blue" to 0xff0000ff.toInt(), "cyan" to 0xff00ffff.toInt(),
            "green" to 0xff00ff00.toInt(), "magenta" to 0xffff00ff.toInt(), "red" to 0xffff0000.toInt(),
            "yellow" to 0xffffff00.toInt(), "white" to 0xffffffff.toInt(), "darkBlue" to 0xff000080.toInt(),
            "darkCyan" to 0xff008080.toInt(), "darkGreen" to 0xff008000.toInt(), "darkMagenta" to 0xff800080.toInt(),
            "darkRed" to 0xff800000.toInt(), "darkYellow" to 0xff808000.toInt(), "darkGray" to 0xff808080.toInt(),
            "lightGray" to 0xffc0c0c0.toInt(),
        )
        val DARK_HIGHLIGHTS = setOf("black", "blue", "darkBlue", "darkCyan", "darkGreen", "darkMagenta", "darkRed")
    }
}
