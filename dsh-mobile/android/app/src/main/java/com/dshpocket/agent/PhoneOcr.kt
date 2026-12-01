package com.dshpocket.agent

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect
import com.dshpocket.agent.core.ScreenOcrFallbackPolicy as Policy
import com.dshpocket.agent.core.ScreenSensitivity
import com.googlecode.tesseract.android.TessBaseAPI
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeoutException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal object PhoneOcr {
    private val worker = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean()

    fun supplement(context: Context, screen: PhoneSnapshot, explicit: Boolean): JSONArray? {
        val initial = screen.stepScreen(context)
        if (!Policy.eligible(initial, explicit) || !busy.compareAndSet(false, true)) return null
        val deadline = android.os.SystemClock.elapsedRealtime() + 12_000L
        val future = worker.submit<JSONArray?> {
            try {
                val service = OutpostAccessibilityService.instance ?: return@submit null
                val bounds = service.unobscuredBounds(initial.display, initial.window) ?: return@submit unavailable("window_bounds")
                fun sameScreen(): Boolean {
                    val live = PhoneBridge.snapshot().stepScreen(context)
                    return android.os.SystemClock.elapsedRealtime() < deadline && !PhoneBridge.isCancelled() && live == initial && bounds == service.unobscuredBounds(initial.display, initial.window)
                }
                val captureRevision = PhoneScreenEvents.version
                if (!sameScreen()) return@submit unavailable("window_changed_before_capture")
                val dims = PhoneBridge.resolveDisplayDimensions(context, initial.display) ?: return@submit null
                val (bytes, source) = if (android.os.Build.VERSION.SDK_INT >= 34) {
                    service.captureOcrWindow(initial.display, initial.window) ?: return@submit unavailable("window_capture")
                } else {
                    val shot = PhoneBridge.captureScreenshot(context, recordCoordinates = false)
                    if (shot.displayId != initial.display || PhoneScreenEvents.version != captureRevision) return@submit null
                    (shot.jpegBytes ?: return@submit null) to Rect(0, 0, dims.first, dims.second)
                }
                if (!sameScreen() || source.isEmpty) return@submit unavailable("window_changed_during_capture")
                val full = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@submit null
                try {
                    fun cropX(x: Int) = ((x - source.left).toLong() * full.width / source.width()).toInt().coerceIn(0, full.width)
                    fun cropY(y: Int) = ((y - source.top).toLong() * full.height / source.height()).toInt().coerceIn(0, full.height)
                    val x = cropX(bounds.left); val y = cropY(bounds.top)
                    val crop = Bitmap.createBitmap(full, x, y, cropX(bounds.right) - x, cropY(bounds.bottom) - y)
                    try {
                        val masked = screen.elements.filter { it.isPassword || listOf(it.text,it.description,it.hintText).contains(ScreenSensitivity.MASK) }
                            .map { region(it.bounds, dims.first, dims.second) }
                        val lines = recognize(context, crop) { r ->
                            fun dx(px: Int) = source.left + (px + x) * source.width() / full.width
                            fun dy(py: Int) = source.top + (py + y) * source.height() / full.height
                            region(Rect(dx(r.left), dy(r.top), dx(r.right), dy(r.bottom)), dims.first, dims.second)
                        }
                        if (!sameScreen()) return@submit unavailable("window_changed_after_recognition")
                        JSONArray(Policy.sanitize(lines, masked).map { line -> JSONObject().put("text", line.text).put("bounds1000",
                            JSONArray(listOf(line.region.left, line.region.top, line.region.right, line.region.bottom))) })
                    } finally { if (crop !== full) crop.recycle() }
                } finally { full.recycle() }
            } finally { busy.set(false) }
        }
        return try {
            while (!PhoneBridge.isCancelled()) {
                val remaining = deadline - android.os.SystemClock.elapsedRealtime()
                if (remaining <= 0) return unavailable("recognition_timeout")
                try {
                    return future.get(minOf(remaining, 100L), TimeUnit.MILLISECONDS)
                } catch (_: TimeoutException) {
                    // Native recognition owns the bitmap until it finishes. A stopped run can leave immediately.
                }
            }
            null
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt(); null
        } catch (e: Exception) { unavailable(e.cause?.javaClass?.simpleName ?: e.javaClass.simpleName) }
    }

    private fun unavailable(code: String): JSONArray? {
        android.util.Log.d("RureaOcr", "Unavailable: " + code)
        return null
    }

    private fun region(r: Rect, width: Int, height: Int) = Policy.Region(r.left * 1000 / width, r.top * 1000 / height,
        r.right * 1000 / width, r.bottom * 1000 / height)

    private fun recognize(context: Context, image: Bitmap, normalize: (Rect) -> Policy.Region): List<Policy.Line> {
        val root = File(context.noBackupFilesDir, "ocr-4.1.0")
        val data = File(root, "tessdata").apply { mkdirs() }
        for (lang in listOf("chi_sim", "eng")) {
            val target = File(data, lang + ".traineddata")
            if (!target.isFile) {
                val tmp = File(data, target.name + ".tmp")
                context.assets.open("ocr/" + target.name).use { input -> tmp.outputStream().use { input.copyTo(it) } }
                check(tmp.renameTo(target))
            }
        }
        val api = TessBaseAPI()
        try {
            if (!api.init(root.absolutePath, "chi_sim+eng")) return emptyList()
            api.pageSegMode = TessBaseAPI.PageSegMode.PSM_SPARSE_TEXT
            api.setImage(image)
            if (api.getUTF8Text().isNullOrBlank()) return emptyList()
            val iter = api.resultIterator ?: return emptyList()
            val level = TessBaseAPI.PageIteratorLevel.RIL_TEXTLINE
            return try { buildList {
                iter.begin()
                do {
                    val value = iter.getUTF8Text(level) ?: continue
                    val box = iter.getBoundingRect(level) ?: continue
                    add(Policy.Line(value, normalize(box)))
                } while (size < 150 && iter.next(level))
            } } finally { iter.delete() }
        } finally { api.recycle() }
    }
}
