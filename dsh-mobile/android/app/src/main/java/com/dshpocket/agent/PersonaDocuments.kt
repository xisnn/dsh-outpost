package com.dshpocket.agent

import android.app.Activity
import android.content.Intent
import android.provider.OpenableColumns
import com.dshpocket.agent.core.SoulPersonaPolicy
import com.dshpocket.agent.core.SoulPersonaStore
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import java.util.concurrent.Executor

/** Only the settings editor invokes this picker. Its URI grant lasts for this transfer. */
internal class PersonaDocuments(private val react: ReactApplicationContext, private val io: Executor) : BaseActivityEventListener() {
    private var pending: Promise? = null
    private var exportText: String? = null
    @Volatile private var closed = false
    init { react.addActivityEventListener(this) }

    fun close() {
        closed = true
        react.removeActivityEventListener(this)
        react.runOnUiQueueThread {
            pending?.reject("PERSONA_PICKER_CLOSED", "文件选择已结束")
            pending = null
            exportText = null
        }
    }

    fun choose(text: String?, promise: Promise) = react.runOnUiQueueThread {
        if (closed) { promise.reject("PERSONA_PICKER_CLOSED", "文件选择已结束"); return@runOnUiQueueThread }
        if (pending != null) { promise.reject("PICKER_BUSY", "文件选择器已打开"); return@runOnUiQueueThread }
        try {
            val activity = requireNotNull(react.currentActivity) { "请打开人格设置页" }
            val intent = if (text == null) Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*") else {
                SoulPersonaPolicy.validate(text)
                Intent(Intent.ACTION_CREATE_DOCUMENT).setType("text/markdown").putExtra(Intent.EXTRA_TITLE, "SOUL.md")
            }
            pending = promise
            exportText = text
            activity.startActivityForResult(intent.addCategory(Intent.CATEGORY_OPENABLE), REQUEST)
        } catch (failure: Exception) {
            pending = null
            exportText = null
            promise.reject("PERSONA_PICKER", failure)
        }
    }

    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQUEST) return
        val promise = pending ?: return
        val text = exportText
        pending = null
        exportText = null
        if (resultCode != Activity.RESULT_OK) { promise.resolve(null); return }
        val transfer = Runnable {
            try {
                val uri = requireNotNull(data?.data)
                require(uri.scheme == "content" && uri.authority != null) { "请选择文档" }
                val resolver = react.contentResolver
                if (text == null) {
                    val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                        if (it.moveToFirst()) it.getString(0) else null
                    }
                    require(name?.endsWith(".md", ignoreCase = true) == true) { "请选择 .md 文件" }
                    promise.resolve(requireNotNull(resolver.openInputStream(uri)).use(SoulPersonaStore::importMarkdown))
                } else {
                    requireNotNull(resolver.openOutputStream(uri, "wt")).use { it.write(text.toByteArray(Charsets.UTF_8)) }
                    promise.resolve(true)
                }
            } catch (failure: Exception) { promise.reject("PERSONA_DOCUMENT", failure) }
        }
        try { io.execute(transfer) } catch (e: java.util.concurrent.RejectedExecutionException) {
            promise.reject("PERSONA_PICKER_CLOSED", e)
        }
    }

    private companion object { const val REQUEST = 19231 }
}
