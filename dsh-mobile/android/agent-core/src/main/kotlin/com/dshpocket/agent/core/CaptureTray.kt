package com.dshpocket.agent.core

import java.io.File

data class CollectedScreen(val source: String, val label: String, val summary: String, val image: File)

/** One accessibility service owns this private cache. A new service reaps interrupted captures. */
class CaptureTray(private val directory: File) {
    companion object { const val LIMIT = 6 }
    private val screens = mutableListOf<CollectedScreen>()
    val items get() = screens.toList()
    val full get() = screens.size >= LIMIT

    init { directory.listFiles()?.filter { it.isFile && it.name.startsWith("screen-") }?.forEach(File::delete) }

    fun add(source: String, label: String, summary: String, jpeg: ByteArray) {
        check(!full && summary.isNotBlank() && jpeg.isNotEmpty())
        directory.mkdirs()
        val file = File.createTempFile("screen-", ".jpg", directory)
        try {
            file.writeBytes(jpeg)
            screens += CollectedScreen(source, label, summary, file)
        } catch (e: Exception) {
            file.delete()
            throw e
        }
    }

    fun remove(item: CollectedScreen) {
        if (item in screens) {
            check(item.image.delete() || !item.image.exists()) { "无法清理收集图片" }
            screens.remove(item)
        }
    }

    fun clear() = items.forEach(::remove)
}

object CapsuleCaptureSafety {
    fun allowsPixels(sdk: Int, window: Int, complete: Boolean, sensitive: Boolean, filteredNodes: Boolean) =
        sdk >= 34 && window >= 0 && complete && !sensitive && !filteredNodes
}
