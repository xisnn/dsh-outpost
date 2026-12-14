package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.PackSelection
import com.dshpocket.agent.core.ToolPacks
import org.json.JSONArray
import org.json.JSONObject

internal class ToolPackStore(context: Context) {
    private val prefs = context.getSharedPreferences("tool-packs", Context.MODE_PRIVATE)
    @Synchronized fun selection(session: String): PackSelection = PackSelection(
        ToolPacks.labels.keys.associateWith { prefs.getString("mode.$it", "catalog") ?: "catalog" },
        prefs.getString("session.$session", "").orEmpty().split(',').filter { it in ToolPacks.labels })

    @Synchronized fun mount(session: String, pack: String, add: Boolean): PackSelection {
        val state = selection(session)
        if (state.mode(pack) == "catalog" && (pack in state.mounted) != add) {
            val next = if (add) state.mounted + pack else state.mounted - pack
            prefs.edit().putString("session.$session", next.joinToString(",")).apply()
        }
        return selection(session)
    }
    @Synchronized fun mountAssistant(session: String, enabled: Boolean): PackSelection {
        val state = selection(session)
        // 自动挂载只对 catalog 模式生效：off 是用户的硬关闭，绝不能被会话启动重新打开。
        val auto = enabled && state.mode(ToolPacks.SYSTEM_ASSISTANT) != "off"
        val next = if (auto) state.mounted.filter { it != ToolPacks.SYSTEM_ASSISTANT } + ToolPacks.SYSTEM_ASSISTANT
            else state.mounted - ToolPacks.SYSTEM_ASSISTANT
        if (next != state.mounted) prefs.edit().putString("session.$session", next.joinToString(",")).commit()
        return selection(session)
    }
    @Synchronized fun set(pack: String, mode: String): JSONArray {
        require(pack in ToolPacks.labels && mode in ToolPacks.modes)
        if (selection("").mode(pack) != mode) {
            val edit = prefs.edit().putString("mode.$pack", mode)
            for ((key, value) in prefs.all) if (key.startsWith("session.") && value is String) {
                edit.putString(key, (value.split(',') - pack).joinToString(","))
            }
            edit.apply()
        }
        return list()
    }
    fun forget(session: String) = prefs.edit().remove("session.$session").apply()
    fun list(): JSONArray {
        val state = selection("")
        return JSONArray(ToolPacks.labels.map { (id, label) -> JSONObject().put("id", id).put("label", label).put("mode", state.mode(id)) })
    }
}
