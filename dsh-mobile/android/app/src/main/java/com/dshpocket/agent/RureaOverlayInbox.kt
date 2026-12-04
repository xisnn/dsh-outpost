package com.dshpocket.agent

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import com.dshpocket.MainActivity
import org.json.JSONArray
import org.json.JSONObject

/** Only the in-process overlay may hand a draft to the composer. Staged files have one owner. */
internal object RureaOverlayInbox {
    private val main = Handler(Looper.getMainLooper())
    private data class Item(val route: String, val text: String?, val attachments: JSONArray, val origin: String?,
        val finish: (Boolean) -> Unit, val assistantSource: String? = null)
    private var pending: Item? = null
    private val timeout = Runnable { cancel() }

    @Synchronized fun cancel() { finish(false) }

    private fun finish(accepted: Boolean) {
        main.removeCallbacks(timeout)
        val item = pending
        pending = null
        if (item != null) main.post { item.finish(accepted) }
    }

    @Synchronized fun open(context: Context, route: String, value: String? = null,
        attachments: JSONArray = JSONArray(), origin: String? = null, completed: (Boolean) -> Unit = {}) {
        launch(context, Item(route, value, attachments, origin, completed)) {
            context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        }
    }

    @Synchronized fun openAssistant(context: Context, summary: AssistantContext.Summary?, start: () -> Unit) {
        launch(context, Item("assistant", summary?.text, JSONArray(), null, {}, summary?.source), start)
    }

    private fun launch(context: Context, item: Item, start: () -> Unit) {
        finish(false)
        pending = item
        main.postDelayed(timeout, 120_000)
        try {
            start()
            PhoneBridge.notifyCapabilitiesChanged("r21_overlay_open")
        } catch (_: Exception) {
            finish(false)
            android.widget.Toast.makeText(context, "无法打开 Rurea，请从桌面打开", android.widget.Toast.LENGTH_SHORT).show()
        }
    }

    @Synchronized fun take(context: Context, room: Int, textRoom: Int): JSONObject? {
        val item = pending ?: return null
        try {
            if (item.route == "tray_draft") {
                check(item.origin != null && item.origin == AgentRuntime.get(context).threadId) { "对话已切换，素材已保留在胶囊中" }
                val blocked = AgentSettingsStore(context).blockedPackages()
                check((0 until item.attachments.length()).none { item.attachments.getJSONObject(it).optString("screenSourcePackage") in blocked }) {
                    "应用访问权限已变更，素材已保留在胶囊中"
                }
                check(item.attachments.length() <= room) { "草稿附件空间不足，素材已保留在胶囊中" }
                check(item.text.orEmpty().length <= textRoom || item.text.isNullOrEmpty()) { "草稿字数不足，素材已保留在胶囊中" }
            }
            val text = if (item.route == "assistant") item.text?.takeIf {
                item.assistantSource != null && AssistantContext.allowed(context, item.assistantSource)
            }?.take(textRoom.coerceAtLeast(0)) else item.text
            return JSONObject().put("route", item.route).put("text", text).put("attachments", item.attachments).put("sessionId", item.origin)
                .also { finish(true) }
        } catch (e: Exception) { finish(false); throw e }
    }
}
