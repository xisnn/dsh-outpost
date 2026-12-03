package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.SkillSlugPolicy
import com.dshpocket.agent.core.StorageMigrator
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * Atomic persistent repository for standalone mobile slash skills (/brief, /clip, etc.).
 * Ships 5 offline starter skills on first read while preserving user toggles/customizations.
 */
class AgentSkillStore(context: Context) {
    private val file = File(context.applicationContext.filesDir, SKILLS_FILE)

    @Synchronized
    fun list(): JSONArray {
        val skills = loadAndSeedLocked()
        val sorted = skills.sortedWith(
            compareByDescending<JSONObject> { it.optBoolean("enabled", true) }
                .thenByDescending { it.optBoolean("builtin", false) }
                .thenByDescending { it.optLong("updatedAt", 0L) }
                .thenBy { it.optString("slug") },
        )
        return JSONArray().apply {
            for (row in sorted) put(JSONObject(row.toString()))
        }
    }

    @Synchronized
    fun save(
        id: String?,
        slug: String,
        title: String,
        description: String,
        prompt: String,
        category: String = DEFAULT_CATEGORY,
        toolHints: List<String> = emptyList(),
        enabled: Boolean = true,
        source: String? = null,
    ): JSONObject {
        val cleanSlug = SkillSlugPolicy.normalize(slug)
        val cleanTitle = title.trim()
        val cleanDesc = description.trim()
        val cleanPrompt = prompt.trim()
        require(cleanTitle.isNotEmpty() && cleanTitle.length <= 60) { "skill title must be 1-60 characters" }
        require(cleanDesc.length <= 160) { "skill description must be at most 160 characters" }
        require(cleanPrompt.isNotEmpty() && cleanPrompt.length <= 2000) { "skill prompt must be 1-2000 characters" }

        val cleanCategory = normalizeCategory(category)
        val cleanHints = toolHints.map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(6)
        val now = System.currentTimeMillis()
        val editId = id?.trim()?.takeIf { it.isNotEmpty() }
        val existing = loadAndSeedLocked()
        val rows = mutableListOf<JSONObject>()
        var saved: JSONObject? = null

        for (row in existing) {
            val rowId = row.optString("id")
            val rowSlug = row.optString("slug")
            if (editId != null && rowId == editId) {
                val updated = JSONObject(row.toString())
                    .put("slug", cleanSlug)
                    .put("title", cleanTitle)
                    .put("description", cleanDesc)
                    .put("prompt", cleanPrompt)
                    .put("category", cleanCategory)
                    .put("toolHints", JSONArray(cleanHints))
                    .put("enabled", enabled)
                    .put("updatedAt", now)
                rows += updated
                saved = updated
            } else if (rowSlug == cleanSlug) {
                throw IllegalArgumentException("skill slug /$cleanSlug already exists")
            } else {
                rows += row
            }
        }

        if (editId != null && saved == null) {
            throw IllegalArgumentException("skill not found")
        }
        if (editId == null) {
            if (rows.size >= MAX_SKILLS) throw IllegalArgumentException("skill limit reached")
            val created = JSONObject()
                .put("id", UUID.randomUUID().toString())
                .put("slug", cleanSlug)
                .put("title", cleanTitle)
                .put("description", cleanDesc)
                .put("prompt", cleanPrompt)
                .put("category", cleanCategory)
                .put("toolHints", JSONArray(cleanHints))
                .put("builtin", false)
                .put("source", source)
                .put("enabled", enabled)
                .put("createdAt", now)
                .put("updatedAt", now)
            rows += created
            saved = created
        }

        writeLocked(rows)
        return JSONObject(saved!!.toString())
    }

    @Synchronized
    fun delete(id: String): Boolean {
        val cleanId = id.trim()
        if (cleanId.isEmpty()) return false
        val existing = loadAndSeedLocked()
        val rows = mutableListOf<JSONObject>()
        var removed = false
        for (row in existing) {
            if (row.optString("id") == cleanId) {
                if (row.optBoolean("builtin", false)) {
                    throw IllegalArgumentException("builtin skill cannot be deleted; disable it instead")
                }
                removed = true
            } else {
                rows += row
            }
        }
        if (removed) writeLocked(rows)
        return removed
    }

    private fun loadAndSeedLocked(): List<JSONObject> {
        val now = System.currentTimeMillis()
        val raw = readRawLocked()
        val arr = raw.optJSONArray("skills")
        val rows = mutableListOf<JSONObject>()
        val seenIds = HashSet<String>()
        val seenSlugs = HashSet<String>()
        var dirty = !file.isFile || arr == null

        if (arr != null) {
            for (i in 0 until arr.length()) {
                val row = arr.optJSONObject(i) ?: continue
                val norm = normalizeSkill(row, now) ?: continue
                val id = norm.optString("id")
                val slug = norm.optString("slug")
                if (seenIds.add(id) && seenSlugs.add(slug)) {
                    rows += norm
                }
            }
        }

        for (seed in BUILTIN_SEEDS) {
            if (seed.id !in seenIds && seed.slug !in seenSlugs) {
                rows += seed.toJson(now)
                seenIds += seed.id
                seenSlugs += seed.slug
                dirty = true
            }
        }

        if (dirty) writeLocked(rows)
        return rows
    }

    private fun normalizeSkill(row: JSONObject, now: Long): JSONObject? {
        val id = row.optString("id").trim().takeIf { it.isNotEmpty() } ?: return null
        val slug = runCatching { SkillSlugPolicy.normalize(row.optString("slug")) }.getOrNull() ?: return null
        val title = row.optString("title").trim().takeIf { it.isNotEmpty() } ?: return null
        val prompt = row.optString("prompt").trim().takeIf { it.isNotEmpty() } ?: return null
        val description = row.optString("description").trim().take(160)
        val category = normalizeCategory(row.optString("category", DEFAULT_CATEGORY))
        val hintsArr = row.optJSONArray("toolHints")
        val hints = mutableListOf<String>()
        if (hintsArr != null) {
            for (i in 0 until hintsArr.length()) {
                val h = hintsArr.optString(i).trim()
                if (h.isNotEmpty() && h !in hints) hints += h
            }
        }
        val builtin = row.optBoolean("builtin", false)
        val enabled = row.optBoolean("enabled", true)
        val createdAt = if (row.has("createdAt")) row.optLong("createdAt", now) else now
        val updatedAt = if (row.has("updatedAt")) row.optLong("updatedAt", createdAt) else createdAt
        return JSONObject()
            .put("id", id)
            .put("slug", slug)
            .put("title", title.take(60))
            .put("description", description)
            .put("prompt", prompt.take(2000))
            .put("category", category)
            .put("toolHints", JSONArray(hints.take(6)))
            .put("builtin", builtin)
            .put("source", row.optString("source").takeIf { it == "demonstrated" })
            .put("enabled", enabled)
            .put("createdAt", createdAt)
            .put("updatedAt", updatedAt)
    }

    private fun normalizeCategory(raw: String?): String =
        raw?.trim()?.lowercase()?.takeIf { it in VALID_CATEGORIES } ?: DEFAULT_CATEGORY

    private fun readRawLocked(): JSONObject {
        if (!file.isFile) return JSONObject()
        return try {
            val parsed = JSONObject(file.readText(Charsets.UTF_8))
            val arr = parsed.opt("skills")
            if (arr != null && arr !is JSONArray) {
                StorageMigrator.quarantineCorruptFile(file.toPath())
                return JSONObject()
            }
            parsed
        } catch (_: Exception) {
            StorageMigrator.quarantineCorruptFile(file.toPath())
            JSONObject()
        }
    }

    @Synchronized internal fun restoreCustom(rows: List<JSONObject>) = writeLocked(rows.map { requireNotNull(normalizeSkill(it, System.currentTimeMillis())) })

    private fun writeLocked(rows: List<JSONObject>) {
        val payload = JSONObject()
            .put("version", 1)
            .put("skills", JSONArray(rows))
        StorageMigrator.atomicWriteBytes(
            target = file.toPath(),
            bytes = payload.toString().toByteArray(Charsets.UTF_8),
            tempPrefix = ".agent-skills-",
        )
    }

    private data class BuiltinSeed(
        val id: String,
        val slug: String,
        val title: String,
        val description: String,
        val prompt: String,
        val category: String,
        val toolHints: List<String>,
    ) {
        fun toJson(now: Long): JSONObject = JSONObject()
            .put("id", id)
            .put("slug", slug)
            .put("title", title)
            .put("description", description)
            .put("prompt", prompt)
            .put("category", category)
            .put("toolHints", JSONArray(toolHints))
            .put("builtin", true)
            .put("enabled", true)
            .put("createdAt", now)
            .put("updatedAt", now)
    }

    companion object {
        private const val SKILLS_FILE = "agent-skills.json"
        private const val MAX_SKILLS = 40
        private const val DEFAULT_CATEGORY = "custom"
        private val VALID_CATEGORIES = setOf("daily", "note", "phone", "custom")

        private val BUILTIN_SEEDS = listOf(
            BuiltinSeed(
                id = "builtin-brief",
                slug = "brief",
                title = "手机状态与待办简报",
                description = "读取本机电量/时间/提醒与工作区清单，生成简报",
                prompt = "请先查看当前手机状态（时间、电量、待触发提醒）和本机工作区文件列表，然后用要点形式给我一份简短的当前状态与待办简报。",
                category = "daily",
                toolHints = listOf("phone_device_info", "workspace_list"),
            ),
            BuiltinSeed(
                id = "builtin-clip",
                slug = "clip",
                title = "整理剪贴板到笔记",
                description = "读取剪贴板文本，整理摘要后存入工作区 Markdown 笔记",
                prompt = "请先读取我当前手机剪贴板里的文本，提取重点并整理成结构化 Markdown 摘要，然后询问我确认后写入本机工作区 notes-inbox.md。",
                category = "note",
                toolHints = listOf("phone_clipboard_read", "workspace_write"),
            ),
            BuiltinSeed(
                id = "builtin-remind",
                slug = "remind",
                title = "创建本机定时提醒",
                description = "设定一条离线本机闹钟通知提醒（需确认）",
                prompt = "请根据我的描述整理提醒标题、备注和倒计时秒数，然后调用 phone_remind 为我安排一条手机本地提醒：",
                category = "daily",
                toolHints = listOf("phone_remind"),
            ),
            BuiltinSeed(
                id = "builtin-memo",
                slug = "memo",
                title = "检索并记住偏好/事实",
                description = "搜索本机显式记忆或将重要信息存入记忆库",
                prompt = "请先用 memory_search 检索我本机已有的记忆条目，对照我接下来提供的信息，如有需要补充的偏好或事实再用 memory_save 申请确认保存：",
                category = "note",
                toolHints = listOf("memory_search", "memory_save"),
            ),
            BuiltinSeed(
                id = "builtin-screen",
                slug = "screen",
                title = "只读分析当前屏幕",
                description = "只读读取屏幕结构并给出重点说明，不触发点击",
                prompt = "请只读查看当前手机屏幕内容（不要点击或输入），用简洁的中文总结屏幕正在显示什么信息以及可以执行的下一步。",
                category = "phone",
                toolHints = listOf("phone_screen"),
            ),
            BuiltinSeed(
                id = "builtin-search",
                slug = "search",
                title = "联网深搜求证",
                description = "使用联网搜索与网页精读检索最新信息并附来源链接",
                prompt = "请使用 web_search 联网检索以下问题的最新权威信息（必要时用 web_fetch 精读关键网页），综合多方信源给出准确结论并附上 Markdown 来源链接：\n",
                category = "daily",
                toolHints = listOf("web_search", "web_fetch"),
            ),
            BuiltinSeed(
                id = "builtin-digest",
                slug = "digest",
                title = "网页链接精读",
                description = "抓取指定 HTTPS 网页正文并提炼结构化重点摘要",
                prompt = "请使用 web_fetch 读取以下 HTTPS 网页正文，提炼核心事实、关键数据与要点摘要（忽略页面广告或无关导航）：\n",
                category = "note",
                toolHints = listOf("web_fetch"),
            ),
        )
    }
}
