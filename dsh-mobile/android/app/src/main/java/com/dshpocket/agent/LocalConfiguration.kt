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
    private val thread: AgentThreadStore, private val miniApps: MiniAppStore,
    private val people: AgentPeopleStore = AgentPeopleStore(app)) {
    private val settings = AgentSettingsStore(app)
    private val journal = File(app.noBackupFilesDir, "pending-config-restore.json")
    private fun JSONArray.rows() = (0 until length()).map { getJSONObject(it) }
    private fun appearance(raw: JSONObject): JSONObject {
        require(raw.getString("theme") in setOf("warm", "light", "dark", "system"))
        require(raw.getString("intensity") in setOf("standard", "gentle", "crisp") && raw.get("haptics") is Boolean)
        return JSONObject().put("theme", raw.getString("theme")).put("intensity", raw.getString("intensity")).put("haptics", raw.getBoolean("haptics"))
    }
    private fun <T> locked(body: () -> T): T = synchronized(schedules.store) { synchronized(memory) {
        skills.withStorageLock { synchronized(soul) { synchronized(miniApps) { synchronized(people) { body() } } } }
    } }
    fun export(style: JSONObject): ByteArray = locked {
        val persona = soul.read()
        val rows = skills.list().rows()
        val owners = rows.filter { it.optString("scope") == "buddy" }.map { it.getString("buddyId") }.distinct()
        val builtinSettings = rows.filter { it.getBoolean("builtin") }.map { row ->
            JSONObject().put("id", row.getString("id")).put("enabled", row.getBoolean("enabled"))
                .put("scope", row.optString("scope", "global")).put("buddyId", row.opt("buddyId"))
        }
        JSONObject().put("version", 1).put("appearance", appearance(style))
            .put("soul", JSONObject().put("enabled", persona.enabled).put("text", persona.text)).put("memory", memory.list())
            .put("skills", skills.exportCustomForBackup()).put("builtinSkillSettings", JSONArray(builtinSettings))
            .put("skillOwners", JSONObject(owners.mapNotNull { id -> thread.titleOf(id)?.let { id to it } }.toMap()))
            .put("schedules", JSONArray(schedules.store.list().map { JSONObject(ScheduledTaskJson.encode(it.copy(pending = null)).toString()) }))
            .put("miniApps", JSONObject(miniApps.snapshot()))
            .put("peopleContext", JSONObject(people.exportJson()))
            .put("capsuleArc", JSONObject(settings.arcQuickConfig().encode()))
            .put("maxSteps", settings.cloudMaxSteps())
            .put("blocked", JSONArray(settings.blockedPackages().sorted()))
            // R27.9.8 本机系统助手 MCP：纳入 R25.1 加密配置备份。
            .put("systemAssistant", JSONObject()
                .put("enabled", settings.systemAssistantEnabled())
                .put("foregroundFallback", settings.systemAssistantForegroundFallback())
                .put("customPackage", settings.systemAssistantCustomPackage()))
            .toString().toByteArray()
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
        val peopleBackup = if (data.has("peopleContext")) data.getJSONObject("peopleContext").toString().also { people.validateBackupJson(it) } else null
        val arc = if (data.has("capsuleArc")) ArcQuickConfig.decode(data.getJSONObject("capsuleArc").toString()) else null
        val maxSteps = data.optInt("maxSteps", settings.cloudMaxSteps()).coerceIn(10, 200)
        // R27.9.8：可选字段 —— 旧版本备份没有这一块时保持本机现值不变。
        val assistant = data.optJSONObject("systemAssistant")
        val persona = if (data.has("soul")) data.getJSONObject("soul").let {
            SoulPersonaStore.Persona(it.get("enabled") as Boolean, SoulPersonaPolicy.validate(it.get("text") as String))
        } else null
        val notes = data.getJSONArray("memory").rows()
        require(notes.size <= AgentMemoryStore.MAX_ENTRIES && notes.map { it.getString("id") }.all { it.isNotBlank() } && notes.distinctBy { it.getString("id") }.size == notes.size)
        notes.forEach { require(it.getString("key").trim().length in 1..80 && it.getString("value").trim().length in 1..2000 &&
            it.optString("scope", "global") in setOf("global", "project") && (it.optString("scope") != "project" || it.optString("project").length in 1..80)) }
        val custom = data.getJSONArray("skills").rows()
        require(custom.none { it.getBoolean("builtin") })
        val savedSettings = data.optJSONArray("builtinSkillSettings")?.rows().orEmpty()
        val byId = savedSettings.associateBy { it.getString("id") }
        val builtin = skills.list().rows().filter { it.getBoolean("builtin") }.map { row ->
            byId[row.getString("id")]?.let { state ->
                row.put("enabled", state.get("enabled") as Boolean).put("scope", state.getString("scope"))
                    .put("buddyId", state.opt("buddyId"))
            }
            row
        }
        require(byId.size == savedSettings.size && builtin.map { it.getString("id") }.containsAll(byId.keys))
        val all = builtin + custom
        skills.validateBackup(all)
        val ownerIds = all.filter { it.optString("scope") == "buddy" }.map { it.getString("buddyId") }.toSet()
        val ownerNames = data.optJSONObject("skillOwners") ?: JSONObject()
        val owners = ownerNames.keys().asSequence().associateWith { id ->
            require(id in ownerIds && id.matches(Regex("buddy-[0-9a-fA-F-]{36}")) && (!thread.hasSession(id) || thread.buddyOf(id) == id))
            ownerNames.getString(id).also { require(it.trim().length in 1..40) }
        }
        val blocked = data.getJSONArray("blocked").let { arr -> (0 until arr.length()).map { requireNotNull(AppAccessPolicy.normalize(arr.getString(it))) }.toSet() }
        val plans = data.getJSONArray("schedules").rows().map {
            val plan = ScheduledTaskJson.decode(Json.parseToJsonElement(it.toString()).jsonObject)
            plan.condition?.workspacePath?.let(SoulPersonaPolicy::checkPath)
            plan.copy(pending = null, threadId = plan.threadId?.let { id -> if (thread.hasSession(id)) id else thread.activeSessionId() })
        }
        require(plans.size <= 100 && plans.distinctBy { it.id }.size == plans.size)
        if (!recovering) StorageMigrator.atomicWriteBytes(journal.toPath(), settings.encrypt(data.toString()).toByteArray(), ".restore-", requireAtomicMove = true)
        thread.restoreSkillOwners(owners)
        memory.restoreNotes(notes); skills.restoreCustom(all)
        persona?.let { soul.save(it.enabled, it.text) }
        apps?.let(miniApps::restore)
        peopleBackup?.let(people::restoreBackupJson)
        arc?.let { check(settings.saveArcQuickConfig(it)) { "快捷盘设置保存失败" } }
        // R27.9.8：恢复系统助手设置。缺字段时保持本机现值，不做隐式重置。
        assistant?.let { saved ->
            check(settings.setSystemAssistantEnabled(saved.optBoolean("enabled", settings.systemAssistantEnabled()))) {
                "系统助手开关保存失败"
            }
            check(settings.setSystemAssistantForegroundFallback(
                saved.optBoolean("foregroundFallback", settings.systemAssistantForegroundFallback()))) {
                "系统助手前台兜底保存失败"
            }
            settings.setSystemAssistantCustomPackage(saved.optString("customPackage", settings.systemAssistantCustomPackage()))
        }
        check(settings.setCloudMaxSteps(maxSteps).optInt("maxSteps") == maxSteps) { "step budget save failed" }
        settings.replaceBlocked(blocked); schedules.store.replacePlans(plans)
        check(app.getSharedPreferences("configuration-import", 0).edit().putString("appearance", style.toString()).commit())
        check(journal.delete()) { "配置已写入，等待完成恢复" }
        style
    }
}
