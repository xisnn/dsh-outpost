package com.dshpocket.agent

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.util.AtomicFile
import java.io.File
import kotlin.math.roundToInt

/** Generates small, versioned PNG files on demand for visible app rows. */
internal object AppIconCache {
    private const val SIZE = 96
    private const val MAX_FILES = 256
    private val validPackage = Regex("""[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+""")

    @Synchronized
    @Suppress("DEPRECATION")
    fun get(context: Context, packageName: String): String? = runCatching {
        if (!validPackage.matches(packageName)) return null
        val pm = context.packageManager
        val info = pm.getPackageInfo(packageName, 0)
        if (info.applicationInfo?.icon == 0) return null
        val updated = info.lastUpdateTime
        val directory = File(context.cacheDir, "app-icons")
        val prefix = "$packageName-"
        val file = File(directory, "$prefix$updated.png")
        if (file.isFile && file.length() > 0) return Uri.fromFile(file).toString()
        if (!directory.isDirectory && !directory.mkdirs()) return null
        val icon = pm.getApplicationIcon(packageName)
        val bitmap = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
        try {
            val width = icon.intrinsicWidth.coerceAtLeast(1)
            val height = icon.intrinsicHeight.coerceAtLeast(1)
            val scale = SIZE.toFloat() / maxOf(width, height)
            val scaledWidth = (width * scale).roundToInt().coerceAtLeast(1)
            val scaledHeight = (height * scale).roundToInt().coerceAtLeast(1)
            val left = (SIZE - scaledWidth) / 2
            val top = (SIZE - scaledHeight) / 2
            icon.setBounds(left, top, left + scaledWidth, top + scaledHeight)
            icon.draw(Canvas(bitmap))
            val atomic = AtomicFile(file)
            val out = atomic.startWrite()
            try {
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out))
                atomic.finishWrite(out)
            } catch (error: Exception) {
                atomic.failWrite(out)
                throw error
            }
        } finally {
            bitmap.recycle()
        }
        val oldIcons = directory.listFiles { entry -> entry != file && entry.extension == "png" }.orEmpty()
        oldIcons.filter { it.name.startsWith(prefix) }.forEach { it.delete() }
        oldIcons.filter(File::exists).sortedByDescending(File::lastModified).drop(MAX_FILES - 1).forEach { it.delete() }
        Uri.fromFile(file).toString()
    }.getOrNull()
}
