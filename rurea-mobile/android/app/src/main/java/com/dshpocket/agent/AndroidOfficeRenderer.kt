package com.dshpocket.agent

import android.content.Context
import android.graphics.*
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.util.Base64
import com.dshpocket.agent.core.*
import org.json.JSONArray
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import kotlin.math.abs
import kotlin.math.roundToInt

internal class AndroidOfficeRenderer(context: Context, cacheRoot: File = documentCache(context)) : OfficeRenderer {
    private val cache = PdfPreviewCache(File(cacheRoot, "office-layout"))

    override fun check(workspace: Workspace, path: Path, kind: String, page: Int): OfficeCheck {
        require(kind in setOf("docx", "pptx", "xlsx") && Files.size(path) in 1..OfficeFiles.MAX_FILE_BYTES) { "文档类型或大小无效" }
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update(("layout-v1/" + kind).toByteArray())
        Files.newInputStream(path).use { stream -> val buffer = ByteArray(65536)
            while (true) { val n = stream.read(buffer); if (n < 0) break; digest.update(buffer, 0, n) }
        }
        val key = digest.digest().take(10).joinToString("") { "%02x".format(it) }
        return try {
            cache.useEntry(key) { dir ->
                val manifest = File(dir, "pages.json")
                val counts = if (manifest.isFile) JSONArray(manifest.readText()).let { a -> List(a.length()) { a.getInt(it) } }
                    else render(workspace, path, kind, dir).also { pixels ->
                        cache.writePage(manifest) { it.write(JSONArray(pixels).toString().toByteArray()) }
                    }
                require(page in 1..counts.size) { "预览页码超出范围" }
                val bytes = File(dir, "$page.jpg").readBytes()
                OfficeCheck(counts, listOf(ModelImagePart("image/jpeg", Base64.encodeToString(bytes, Base64.NO_WRAP))))
            }
        } catch (e: Exception) {
            val reason = e.message.orEmpty().takeIf { it.length <= 100 && it.none { c -> c == '/' || c == '\\' } && it.any { c -> c.code in 0x3400..0x9fff } }
            throw IllegalArgumentException("Office 排版自检失败 · " + (reason ?: "文件损坏或含无法渲染的布局"))
        }
    }

    private fun render(workspace: Workspace, path: Path, kind: String, dir: File): List<Int> {
        val counts = mutableListOf<Int>()
        fun record(bitmap: Bitmap) {
            try {
                val background = bitmap.getPixel(0, 0)
                val row = IntArray(bitmap.width)
                var ink = 0
                for (y in 0 until bitmap.height) {
                    bitmap.getPixels(row, 0, bitmap.width, 0, y, bitmap.width, 1)
                    ink += row.count { abs(Color.red(it)-Color.red(background)) + abs(Color.green(it)-Color.green(background)) + abs(Color.blue(it)-Color.blue(background)) > 48 }
                }
                require(ink >= 8) { "第 ${counts.size + 1} 页为空白" }
                counts += ink
                cache.writePage(File(dir, "${counts.size}.jpg")) { check(bitmap.compress(Bitmap.CompressFormat.JPEG, 85, it)) }
            } finally { bitmap.recycle() }
        }
        if (kind == "docx") {
            val content = inspectWordContent(workspace, path)
            var hasBody = false
            for (block in content.blocks + PdfBlock.PageBreak) {
                when (block) {
                    PdfBlock.PageBreak -> { require(hasBody) { "文档含空白页" }; hasBody = false }
                    is PdfBlock.Paragraph -> if (block.text.runs.any { it.text.isNotBlank() }) hasBody = true
                    is PdfBlock.Table -> if (block.rows.flatten().any { it.isNotBlank() } || block.header.orEmpty().any { it.isNotBlank() }) hasBody = true
                    is PdfBlock.Image -> hasBody = true
                }
            }
            val pdf = File.createTempFile("layout", ".pdf", dir)
            try {
                pdf.outputStream().use { AndroidPdfRendererEngine().write(content, it) }
                ParcelFileDescriptor.open(pdf, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                    PdfRenderer(descriptor).use { renderer ->
                        for (i in 0 until renderer.pageCount) renderer.openPage(i).use { page ->
                            val bitmap = bitmap(page.width.toFloat(), page.height.toFloat())
                            bitmap.eraseColor(Color.WHITE)
                            try { page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) }
                            catch (e: Exception) { bitmap.recycle(); throw e }
                            record(bitmap)
                        }
                    }
                }
            } finally { pdf.delete() }
        } else OfficeLayouts.pages(path, kind) { layout -> record(draw(layout)) }
        require(counts.isNotEmpty()) { "文档没有可预览的页面" }
        return counts
    }

    private fun bitmap(w: Float, h: Float): Bitmap {
        val scale = minOf(2f, 960f / maxOf(w, h))
        return Bitmap.createBitmap((w * scale).roundToInt().coerceAtLeast(1), (h * scale).roundToInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
    }
    private fun color(rgb: String) = Color.parseColor("#$rgb")
    private fun draw(page: OfficeLayout): Bitmap {
        val bitmap = bitmap(page.width, page.height)
        try {
            val canvas = Canvas(bitmap)
            canvas.drawColor(color(page.background)); canvas.scale(bitmap.width / page.width, bitmap.height / page.height)
            for (box in page.boxes) {
                val rect = RectF(box.x, box.y, box.x + box.w, box.y + box.h)
                val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
                box.fill?.let { paint.color = color(it); canvas.drawRect(rect, paint) }
                if (box.cell) { paint.style = Paint.Style.STROKE; paint.color = Color.LTGRAY; paint.strokeWidth = 0.5f; canvas.drawRect(rect, paint) }
                box.image?.let { data ->
                    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(data, 0, data.size, opts)
                    require(opts.outWidth > 0 && opts.outHeight > 0) { "图片无法解码" }
                    opts.inJustDecodeBounds = false; opts.inSampleSize = 1
                    while (maxOf(opts.outWidth, opts.outHeight) / opts.inSampleSize > 1600) opts.inSampleSize *= 2
                    val img = requireNotNull(BitmapFactory.decodeByteArray(data, 0, data.size, opts)) { "图片无法解码" }
                    try { canvas.drawBitmap(img, null, rect, null) } finally { img.recycle() }
                }
                if (box.text.isBlank()) continue
                val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                    textSize = box.size; color = color(box.color); isFakeBoldText = box.bold
                }
                val pad = if (box.cell) 2f else 0f
                val layout = StaticLayout.Builder.obtain(box.text, 0, box.text.length, textPaint, (box.w-2*pad).toInt().coerceAtLeast(1))
                    .setIncludePad(false).setAlignment(when (box.align) { "ctr" -> Layout.Alignment.ALIGN_CENTER; "r" -> Layout.Alignment.ALIGN_OPPOSITE; else -> Layout.Alignment.ALIGN_NORMAL }).build()
                if (!box.cell) require(layout.height <= box.h + maxOf(2f, box.size * 0.26f)) { "文字超出文本框，请缩短内容或调整字号" }
                canvas.save(); canvas.clipRect(rect); canvas.translate(box.x + pad, box.y + pad); layout.draw(canvas); canvas.restore()
            }
            return bitmap
        } catch (e: Exception) { bitmap.recycle(); throw e }
    }
}
