package com.dshpocket.agent

import android.app.Activity
import android.content.Intent
import android.provider.OpenableColumns
import com.dshpocket.agent.core.MiniAppStore
import com.facebook.react.bridge.*
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executor

internal class MiniAppDocuments(private val react: ReactApplicationContext, private val io: Executor) : BaseActivityEventListener() {
    private data class Transfer(val definition: String?, val promise: Promise)
    private var pending: Transfer? = null
    private var closed = false
    init { react.addActivityEventListener(this) }
    fun close() = react.runOnUiQueueThread {
        closed = true; react.removeActivityEventListener(this)
        pending?.promise?.reject("MINIAPP_CLOSED", "文件选择器已关闭"); pending = null
    }
    fun choose(id: String?, promise: Promise) = react.runOnUiQueueThread {
        if (closed || pending != null) { promise.reject("MINIAPP_BUSY", "文件选择器正在使用"); return@runOnUiQueueThread }
        try {
            val definition = id?.let { AgentRuntime.get(react).miniApps.export(it).toString() }
            val intent = if (id == null) Intent(Intent.ACTION_OPEN_DOCUMENT) else
                Intent(Intent.ACTION_CREATE_DOCUMENT).putExtra(Intent.EXTRA_TITLE, "$id.rurea-mini.json")
            pending = Transfer(definition, promise)
            requireNotNull(react.currentActivity).startActivityForResult(intent.setType("application/json").addCategory(Intent.CATEGORY_OPENABLE), 19252)
        } catch (e: Exception) { pending = null; promise.reject("MINIAPP_PICKER", e) }
    }
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != 19252) return
        val task = pending ?: return; pending = null
        if (resultCode != Activity.RESULT_OK) { task.promise.resolve(null); return }
        try { io.execute {
            try {
                val uri = requireNotNull(data?.data)
                require(uri.scheme == "content" && react.packageManager.resolveContentProvider(requireNotNull(uri.authority), 0)?.packageName != react.packageName)
                val resolver = react.contentResolver
                val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
                require(name != null && name.matches(Regex("[a-zA-Z0-9_ ()-]{1,96}\\.rurea-mini\\.json"))) { "请选择 .rurea-mini.json 小工具定义包" }
                val result = if (task.definition != null) {
                    requireNotNull(resolver.openOutputStream(uri, "wt")).use { it.write(task.definition.toByteArray()) }; "true"
                } else {
                    val raw = requireNotNull(resolver.openInputStream(uri)).use { input ->
                        val bytes = ByteArrayOutputStream(); val buffer = ByteArray(8192)
                        while (true) {
                            val n = input.read(buffer); if (n < 0) break
                            require(bytes.size() + n <= MiniAppStore.PACKAGE_BYTES) { "定义包过大" }; bytes.write(buffer, 0, n)
                        }
                        bytes.toByteArray().decodeToString(throwOnInvalidSequence = true)
                    }
                    AgentRuntime.get(react).miniApps.importNew(raw).toString()
                }
                task.promise.resolve(result)
            } catch (e: Exception) { task.promise.reject("MINIAPP_TRANSFER", e) }
        } } catch (e: Exception) { task.promise.reject("MINIAPP_CLOSED", e) }
    }
}
