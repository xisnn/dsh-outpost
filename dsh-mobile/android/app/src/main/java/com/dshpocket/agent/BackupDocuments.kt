package com.dshpocket.agent

import android.app.Activity
import android.content.Intent
import com.dshpocket.agent.core.EncryptedConfiguration
import com.facebook.react.bridge.*
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executor

internal class BackupDocuments(private val react: ReactApplicationContext, private val io: Executor) : BaseActivityEventListener() {
    private data class Transfer(val export: Boolean, val password: CharArray, val style: String, val promise: Promise)
    private var pending: Transfer? = null
    private var closed = false
    init { react.addActivityEventListener(this) }
    fun close() = react.runOnUiQueueThread {
        closed = true; react.removeActivityEventListener(this)
        pending?.let { it.password.fill('\u0000'); it.promise.reject("BACKUP_CLOSED", "已关闭文件选择器") }; pending = null
    }
    fun choose(export: Boolean, password: String, style: String, promise: Promise) = react.runOnUiQueueThread {
        if (closed || pending != null) { promise.reject("BACKUP_BUSY", "文件选择器暂不可用"); return@runOnUiQueueThread }
        try {
            require(password.length in 1..512) { "请输入备份口令" }
            val intent = if (export) Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, "Rurea.rurea")
                else Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
            pending = Transfer(export, password.toCharArray(), style, promise)
            requireNotNull(react.currentActivity).startActivityForResult(intent.addCategory(Intent.CATEGORY_OPENABLE), 19251)
        } catch (e: Exception) { pending?.password?.fill('\u0000'); pending = null; promise.reject("BACKUP_PICKER", e) }
    }
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != 19251) return
        val task = pending ?: return; pending = null
        if (resultCode != Activity.RESULT_OK) { task.password.fill('\u0000'); task.promise.resolve(null); return }
        val work = Runnable {
            try {
                val uri = requireNotNull(data?.data); require(uri.scheme == "content")
                val runtime = AgentRuntime.get(react)
                if (task.export) {
                    val bytes = runtime.exportConfiguration(JSONObject(task.style))
                    val sealed = try { EncryptedConfiguration.encrypt(bytes, task.password) } finally { bytes.fill(0) }
                    requireNotNull(react.contentResolver.openOutputStream(uri, "wt")).use { it.write(sealed) }
                    task.promise.resolve("{}")
                } else {
                    val sealed = requireNotNull(react.contentResolver.openInputStream(uri)).use { input ->
                        val out = ByteArrayOutputStream(); val buffer = ByteArray(8192)
                        while (true) { val count = input.read(buffer); if (count < 0) break
                            require(out.size() + count <= EncryptedConfiguration.MAX_BYTES) { "备份文件过大" }; out.write(buffer, 0, count) }
                        out.toByteArray()
                    }
                    val bytes = EncryptedConfiguration.decrypt(sealed, task.password)
                    try { task.promise.resolve(runtime.restoreConfiguration(bytes).toString()) } finally { bytes.fill(0) }
                }
            } catch (e: Exception) { task.promise.reject("BACKUP_TRANSFER", e.message ?: "无法读取备份", e) }
            finally { task.password.fill('\u0000') }
        }
        try { io.execute(work) } catch (e: Exception) { task.password.fill('\u0000'); task.promise.reject("BACKUP_CLOSED", e) }
    }
}
