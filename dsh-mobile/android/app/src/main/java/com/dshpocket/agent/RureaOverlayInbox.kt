package com.dshpocket.agent

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import com.dshpocket.MainActivity
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Overlay actions are process-local and cannot be supplied through an exported Activity intent. */
internal object RureaOverlayInbox {
    private data class Item(val route: String, val value: String?, val pkg: String?, val at: Long)
    private var pending: Item? = null

    fun open(context: Context, route: String, value: String? = null, pkg: String? = null) {
        synchronized(this) { pending = Item(route, value, pkg, SystemClock.elapsedRealtime()) }
        try {
            context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
            PhoneBridge.notifyCapabilitiesChanged("r21_overlay_open")
        } catch (_: Exception) {
            synchronized(this) { pending = null }
            android.widget.Toast.makeText(context, "无法打开 Rurea，请从桌面打开", android.widget.Toast.LENGTH_SHORT).show()
        }
    }

    fun take(context: Context, canStage: Boolean): JSONObject? {
        val item = synchronized(this) { pending.also { pending = null } } ?: return null
        if (SystemClock.elapsedRealtime() - item.at > 120_000) return null
        val result = JSONObject().put("route", item.route)
        if (item.route != "screen") return result.put("text", item.value)
        check(canStage) { "草稿附件已满，请移除一个附件后再试" }
        val pkg = requireNotNull(item.pkg)
        check(pkg !in AgentSettingsStore(context).blockedPackages()) { "应用访问权限已变更，屏幕摘要未添加" }
        val temporary = File.createTempFile("rurea-screen-", ".txt", context.cacheDir)
        try {
            temporary.writeText(requireNotNull(item.value))
            val attachment = AgentRuntime.get(context).stageAttachments(JSONArray().put(JSONObject()
                .put("uri", Uri.fromFile(temporary).toString()).put("name", "当前屏幕摘要.txt")
                .put("kind", "file").put("mime", "text/plain")).toString(), screenSourcePackage = pkg).getJSONObject(0)
            return result.put("attachment", attachment)
        } finally {
            temporary.delete()
        }
    }
}
