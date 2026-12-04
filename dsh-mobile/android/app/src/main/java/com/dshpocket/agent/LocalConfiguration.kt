package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.*
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal class LocalConfiguration(private val app: Context, private val soul: SoulPersonaStore,
    private val memory: AgentMemoryStore, private val skills: AgentSkillStore, private val schedules: AgentScheduledTasks,
    private val thread: AgentThreadStore, private val miniApps: MiniAppStore) {
    private val settings = AgentSettingsStore(app)
    private val journal = File(app.noBackupFilesDir, "pending-config-restore.json")
    private fun JSONArray.rows() = (0 until length()).map { getJSONObject(it) }
    private fun appearance(raw: JSONObject): JSONObject {
        require(raw.getString("theme") in setOf("warm", "light", "dark", "system"))
        require(raw.getString("intensity") in setOf("standard", "gentle", "crisp") && raw.get("haptics") is Boolean)
        return JSONObject().put("theme", raw.getString("theme")).put("intensity", raw.getString("intensity")).put("haptics", raw.getBoolean("haptics"))
    }
    private fun <T> locked(body: () -> T): T = synchronized(schedules.store) { synchronized(memory) { synchronized(skills) { synchronized(soul) { synchronized(miniApps) { body() } } } } }
    fun export(style: JSONObject): ByteArray = locked {
        val persona = soul.read()
        JSONObject().put("version", 1).put("appearance", appearance(style))
            .put("soul", JSONObject().put("enabled", persona.enabled).put("text", persona.text)).put("memory", memory.list())
            .put("skills", JSONArray(skills.list().rows().filterNot { it.getBoolean("builtin") }))
            .put("schedules", JSONArray(schedules.store.list().map { JSONObject(ScheduledTaskJson.encode(it.copy(pending = null)).toString()) }))
            .put("miniApps", JSONObject(miniApps.snapshot()))
            .put("capsuleArc", JSONObject(settings.arcQuickConfig().encode()))
            .put("blocked", JSONArray(settings.blockedPackages().sorted())).toString().toByteArray()
    }
    fun recover() {
        if (!journal.exists()) return
        val saved = journal.readText()
        val legacy = saved.trimStart().startsWith("{")
        val data = if (legacy) saved else settings.decrypt(saved)
        restore(data.toByteArray(), recovering = !legacy)
    }
    fun restore(payload: ByteArray, recovering: Boolean = false): JSONObject = locked {
        val data = JSONObject(payload.toString(Charsets.UTF_8))
        require(data.getInt("version") == 1) { "暂不支持此备份版本" }
        val style = appearance(data.getJSONObject("appearance"))
        val apps = if (data.has("miniApps")) data.getJSONObject("miniApps").toString().also { MiniAppStore.validateSnapshot(it) } else null
        val arc = if (data.has("capsuleArc")) ArcQuickConfig.decode(data.getJSONObject("capsuleArc").toString()) else null
        val persona = if (data.has("soul")) data.getJSONObject("soul").let {
            SoulPersonaStore.Persona(it.get("enabled") as Boolean, SoulPersonaPolicy.validate(it.get("text") as String))
        } else null
        val notes = data.getJSONArray("memory").rows()
        require(notes.size <= AgentMemoryStore.MAX_ENTRIES && notes.map { it.getString("id") }.all { it.isNotBlank() } && notes.distinctBy { it.getString("id") }.size == notes.size)
        notes.forEach { require(it.getString("key").trim().length in 1..80 && it.getString("value").trim().length in 1..2000 &&
            it.optString("scope", "global") in setOf("global", "project") && (it.optString("scope") != "project" || it.optString("project").length in 1..80)) }
        val custom = data.getJSONArray("skills").rows()
        val builtin = skills.list().rows().filter { it.getBoolean("builtin") }
        val all = builtin + custom
        require(all.size <= 40 && all.all { it.getString("id").isNotBlank() } && all.distinctBy { it.getString("id").trim() }.size == all.size && all.map { SkillSlugPolicy.normalize(it.getString("slug")) }.distinct().size == all.size)
        custom.forEach { require(!it.getBoolean("builtin") && it.getString("title").trim().length in 1..60 && it.getString("prompt").trim().length in 1..2000 && it.optString("description").length <= 160) }
        val blocked = data.getJSONArray("blocked").let { arr -> (0 until arr.length()).map { requireNotNull(AppAccessPolicy.normalize(arr.getString(it))) }.toSet() }
        val plans = data.getJSONArray("schedules").rows().map {
            val plan = ScheduledTaskJson.decode(Json.parseToJsonElement(it.toString()).jsonObject)
            plan.condition?.workspacePath?.let(SoulPersonaPolicy::checkPath)
            plan.copy(pending = null, threadId = plan.threadId?.let { id -> if (thread.hasSession(id)) id else thread.activeSessionId() })
        }
        require(plans.size <= 100 && plans.distinctBy { it.id }.size == plans.size)
        if (!recovering) StorageMigrator.atomicWriteBytes(journal.toPath(), settings.encrypt(data.toString()).toByteArray(), ".restore-", requireAtomicMove = true)
        memory.restoreNotes(notes); skills.restoreCustom(all)
        persona?.let { soul.save(it.enabled, it.text) }
        apps?.let(miniApps::restore)
        arc?.let { check(settings.saveArcQuickConfig(it)) { "快捷盘设置保存失败" } }
        settings.replaceBlocked(blocked); schedules.store.replacePlans(plans)
        check(app.getSharedPreferences("configuration-import", 0).edit().putString("appearance", style.toString()).commit())
        check(journal.delete()) { "配置已写入，等待完成恢复" }
        style
    }
}
