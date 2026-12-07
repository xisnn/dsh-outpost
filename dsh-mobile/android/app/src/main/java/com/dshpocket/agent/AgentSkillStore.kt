package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.SkillSlugPolicy
import com.dshpocket.agent.core.StorageMigrator
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.StandardCopyOption
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Atomic persistent repository for standalone mobile slash skills (/brief, /clip, etc.).
 * Ships offline starter skills on first read while preserving user toggles/customizations.
 */
class AgentSkillStore(context: Context) {
    private val appContext = context.applicationContext
    private val file = File(appContext.filesDir, SKILLS_FILE)
    private val packageRoot = File(appContext.filesDir, PACKAGE_DIRECTORY)
    private val storageLock = STORE_LOCKS.computeIfAbsent(packageRoot.absoluteFile.toPath().normalize().toString()) { Any() }

    init {
        synchronized(storageLock) { cleanupInterruptedPackageOperations() }
    }

    internal fun <T> withStorageLock(body: () -> T): T = synchronized(storageLock, body)

    fun list(): JSONArray = synchronized(storageLock) { listLocked() }

    private fun listLocked(): JSONArray {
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

    fun listForBuddy(buddyId: String?): JSONArray = synchronized(storageLock) { listForBuddyLocked(buddyId) }

    private fun listForBuddyLocked(buddyId: String?): JSONArray {
        val visible = loadAndSeedLocked().filter { it.optBoolean("enabled", true) && canSee(it, buddyId) }
        return JSONArray().apply { visible.forEach { put(JSONObject(it.toString())) } }
    }

    fun visiblePackageDirectories(buddyId: String?): List<File> = synchronized(storageLock) { visiblePackageDirectoriesLocked(buddyId) }

    private fun visiblePackageDirectoriesLocked(buddyId: String?): List<File> = loadAndSeedLocked()
        .asSequence()
        .filter { it.optString("format") == STANDARD_FORMAT && it.optBoolean("enabled", true) && canSee(it, buddyId) }
        .sortedBy { it.optString("slug") }
        .mapNotNull { row ->
            val slug = runCatching { com.dshpocket.agent.core.SkillNamePolicy.normalize(row.optString("slug")) }.getOrNull()
                ?: return@mapNotNull null
            if (row.optString("packageDir") != slug || Files.isSymbolicLink(packageRoot.toPath())) return@mapNotNull null
            val directory = File(packageRoot, slug)
            if (Files.isSymbolicLink(directory.toPath()) || !directory.isDirectory) return@mapNotNull null
            val canonical = directory.canonicalFile
            canonical.takeIf { it.parentFile == packageRoot.canonicalFile }
        }
        .toList()

    fun visiblePackageMounts(buddyId: String?): List<com.dshpocket.agent.core.SandboxSkillMount> = synchronized(storageLock) {
        var totalBytes = 0L
        loadAndSeedLocked()
            .asSequence()
            .filter { it.optString("format") == STANDARD_FORMAT && it.optBoolean("enabled", true) && canSee(it, buddyId) }
            .sortedBy { it.optString("slug") }
            .mapNotNull { row ->
                val slug = runCatching { com.dshpocket.agent.core.SkillNamePolicy.normalize(row.optString("slug")) }.getOrNull()
                    ?: return@mapNotNull null
                if (row.optString("packageDir") != slug || Files.isSymbolicLink(packageRoot.toPath())) return@mapNotNull null
                val listed = row.optJSONArray("files") ?: return@mapNotNull null
                if (listed.length() !in 1..MAX_PACKAGE_FILES) return@mapNotNull null
                val files = linkedMapOf<String, ByteArray>()
                for (index in 0 until listed.length()) {
                    val path = runCatching { com.dshpocket.agent.core.SkillPathPolicy.normalizeRelativePath(listed.getString(index)) }.getOrNull()
                        ?: return@mapNotNull null
                    val bytes = runCatching { readPackageBytes(row, path) }.getOrNull() ?: return@mapNotNull null
                    totalBytes += bytes.size
                    if (totalBytes > MAX_INSTALLED_PACKAGE_BYTES) return@mapNotNull null
                    files[path] = bytes.copyOf()
                }
                com.dshpocket.agent.core.SandboxSkillMount(slug, files.toMap())
            }
            .toList()
    }

    fun indexEntries(buddyId: String?): List<com.dshpocket.agent.core.SkillIndexEntry> = synchronized(storageLock) { indexEntriesLocked(buddyId) }

    private fun indexEntriesLocked(buddyId: String?): List<com.dshpocket.agent.core.SkillIndexEntry> = loadAndSeedLocked()
        .asSequence()
        .filter { it.optBoolean("enabled", true) && canSee(it, buddyId) }
        .map { row ->
            val trigger = row.optJSONObject("metadata")?.optString("trigger").orEmpty().trim()
            val description = row.optString("description").trim() +
                trigger.takeIf { it.isNotEmpty() }?.let { " · 触发：$it" }.orEmpty()
            com.dshpocket.agent.core.SkillIndexEntry(
                slug = row.optString("slug"),
                name = row.optString("name").ifBlank { row.optString("title") },
                description = description,
            )
        }
        .sortedBy { it.slug }
        .toList()

    fun preview(id: String): JSONObject = synchronized(storageLock) { previewLocked(id) }

    private fun previewLocked(id: String): JSONObject {
        val row = loadAndSeedLocked().firstOrNull { it.optString("id") == id.trim() }
            ?: throw IllegalArgumentException("skill not found")
        val markdown = if (row.optString("format") == STANDARD_FORMAT) {
            readPackageFile(row, "SKILL.md")
        } else {
            row.optString("prompt")
        }
        return JSONObject()
            .put("skill", JSONObject(row.toString()))
            .put("markdown", markdown)
            .put("files", JSONArray(row.optJSONArray("files")?.let { array ->
                (0 until array.length()).map { array.optString(it) }.sorted()
            } ?: emptyList<String>()))
    }

    fun readSkill(name: String, path: String?, buddyId: String?): String = synchronized(storageLock) { readSkillLocked(name, path, buddyId) }

    private fun readSkillLocked(name: String, path: String?, buddyId: String?): String {
        val cleanName = name.trim().removePrefix("/")
        val slug = runCatching { com.dshpocket.agent.core.SkillNamePolicy.normalize(cleanName) }.getOrNull()
            ?: runCatching { SkillSlugPolicy.normalize(cleanName) }.getOrNull()
        val candidates = loadAndSeedLocked().filter { row ->
            row.optBoolean("enabled", true) && canSee(row, buddyId) &&
                (row.optString("slug") == slug || row.optString("name").equals(name.trim(), ignoreCase = true))
        }
        val row = candidates.singleOrNull() ?: throw SecurityException("skill is unavailable")
        if (row.optString("format") != STANDARD_FORMAT) {
            if (path != null) throw SecurityException("legacy slash skills do not include package files")
            return row.optString("prompt")
        }
        val relativePath = com.dshpocket.agent.core.SkillPathPolicy.normalizeRelativePath(path ?: "SKILL.md")
        return readPackageFile(row, relativePath)
    }

    fun setScope(id: String, scope: String, buddyId: String?): JSONObject = synchronized(storageLock) { setScopeLocked(id, scope, buddyId) }

    fun setEnabled(id: String, enabled: Boolean): JSONObject = synchronized(storageLock) {
        val rows = loadAndSeedLocked()
        val targetId = id.trim()
        val target = rows.firstOrNull { it.optString("id") == targetId }
            ?: throw IllegalArgumentException("skill not found")
        val updated = JSONObject(target.toString())
            .put("enabled", enabled)
            .put("updatedAt", System.currentTimeMillis())
        writeLocked(rows.map { if (it.optString("id") == targetId) updated else it })
        JSONObject(updated.toString())
    }

    private fun setScopeLocked(id: String, scope: String, buddyId: String?): JSONObject {
        require(scope == GLOBAL_SCOPE || scope == BUDDY_SCOPE) { "invalid skill scope" }
        val cleanBuddyId = if (scope == BUDDY_SCOPE) buddyId?.trim()?.takeIf { it.isNotEmpty() }
            ?: throw IllegalArgumentException("a buddy must be selected") else null
        val rows = loadAndSeedLocked()
        val target = rows.firstOrNull { it.optString("id") == id.trim() }
            ?: throw IllegalArgumentException("skill not found")
        val updated = JSONObject(target.toString())
            .put("scope", scope)
            .put("buddyId", cleanBuddyId ?: JSONObject.NULL)
            .put("updatedAt", System.currentTimeMillis())
        writeLocked(rows.map { if (it.optString("id") == id.trim()) updated else it })
        return JSONObject(updated.toString())
    }

    fun installStandardPackage(
        markdown: String,
        files: Map<String, ByteArray>,
        source: String?,
        scope: String,
        buddyId: String?,
    ): JSONObject = synchronized(storageLock) {
        installStandardPackageLocked(markdown, files, source, scope, buddyId)
    }

    private fun installStandardPackageLocked(
        markdown: String,
        files: Map<String, ByteArray>,
        source: String?,
        scope: String,
        buddyId: String?,
    ): JSONObject {
        require(scope == GLOBAL_SCOPE || scope == BUDDY_SCOPE) { "invalid skill scope" }
        val cleanBuddyId = if (scope == BUDDY_SCOPE) buddyId?.trim()?.takeIf { it.isNotEmpty() }
            ?: throw IllegalArgumentException("a buddy must be selected") else null
        val manifest = com.dshpocket.agent.core.SkillManifestParser.parse(markdown)
        val slug = com.dshpocket.agent.core.SkillNamePolicy.normalize(manifest.name)
        val rows = loadAndSeedLocked()
        require(rows.none { it.optString("slug") == slug }) { "skill slug already exists" }
        require(rows.size < MAX_SKILLS) { "skill limit reached" }
        require(files.size in 1..MAX_PACKAGE_FILES) { "skill package entry limit exceeded" }

        val normalizedFiles = linkedMapOf<String, ByteArray>()
        var packageBytes = 0L
        for ((rawPath, bytes) in files) {
            val relativePath = com.dshpocket.agent.core.SkillPathPolicy.normalizeRelativePath(rawPath)
            require(bytes.size <= MAX_PACKAGE_FILE_BYTES) { "skill package file is too large" }
            packageBytes += bytes.size
            require(packageBytes <= MAX_PACKAGE_TOTAL_BYTES) { "skill package is too large" }
            require(normalizedFiles.put(relativePath, bytes) == null) { "duplicate skill package path" }
        }
        val markdownBytes = markdown.toByteArray(Charsets.UTF_8)
        val suppliedMarkdown = normalizedFiles["SKILL.md"]
        require(suppliedMarkdown == null || suppliedMarkdown.contentEquals(markdownBytes)) { "skill package document mismatch" }
        normalizedFiles["SKILL.md"] = markdownBytes
        require(normalizedFiles.size <= MAX_PACKAGE_FILES) { "skill package entry limit exceeded" }
        packageBytes = normalizedFiles.values.sumOf { it.size.toLong() }
        require(packageBytes <= MAX_PACKAGE_TOTAL_BYTES) { "skill package is too large" }
        require(installedPackageBytes(rows) + packageBytes <= MAX_INSTALLED_PACKAGE_BYTES) { "installed skills storage limit reached" }

        if (!packageRoot.exists()) require(packageRoot.mkdirs()) { "could not create skill package storage" }
        require(!Files.isSymbolicLink(packageRoot.toPath())) { "invalid skill package storage" }
        val rootPath = packageRoot.canonicalFile.toPath()
        val targetPath = rootPath.resolve(slug)
        val target = targetPath.toFile()
        require(targetPath.parent == rootPath && !Files.exists(targetPath, LinkOption.NOFOLLOW_LINKS)) {
            "skill package already exists"
        }
        val staging = File(rootPath.toFile(), "$PACKAGE_STAGE_PREFIX$slug-${UUID.randomUUID()}")
        try {
            require(staging.mkdir()) { "could not create skill package staging directory" }
            for ((relativePath, bytes) in normalizedFiles) {
                val output = File(staging, relativePath)
                require(output.canonicalFile.toPath().startsWith(staging.canonicalFile.toPath())) { "invalid skill package path" }
                require(!Files.isSymbolicLink(output.parentFile.toPath())) { "symbolic link in skill package" }
                output.parentFile?.mkdirs()
                output.outputStream().use { it.write(bytes) }
            }
            Files.move(staging.toPath(), targetPath, StandardCopyOption.ATOMIC_MOVE)
            val now = System.currentTimeMillis()
            val row = JSONObject()
                .put("id", UUID.randomUUID().toString())
                .put("slug", slug)
                .put("name", manifest.name)
                .put("title", manifest.name.take(60))
                .put("description", manifest.description)
                .put("prompt", "Use the /$slug skill.")
                .put("category", DEFAULT_CATEGORY)
                .put("toolHints", JSONArray())
                .put("builtin", false)
                .put("format", STANDARD_FORMAT)
                .put("metadata", JSONObject(manifest.metadata))
                .put("packageDir", slug)
                .put("files", JSONArray(normalizedFiles.keys.sorted()))
                .put("source", source?.takeIf { it in ALLOWED_SOURCES })
                .put("scope", scope)
                .put("buddyId", cleanBuddyId ?: JSONObject.NULL)
                .put("enabled", true)
                .put("createdAt", now)
                .put("updatedAt", now)
            try {
                writeLocked(rows + row)
            } catch (error: Exception) {
                target.deleteRecursively()
                throw error
            }
            return JSONObject(row.toString())
        } catch (error: Exception) {
            staging.deleteRecursively()
            throw error
        }
    }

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
        return synchronized(storageLock) {
        val cleanSlug = SkillSlugPolicy.normalize(slug)
        val cleanTitle = title.trim()
        val cleanDesc = description.trim()
        val cleanPrompt = prompt.trim()
        require(cleanTitle.isNotEmpty() && cleanTitle.length <= 60) { "skill title must be 1-60 characters" }
        require(cleanDesc.length <= 1024) { "skill description must be at most 1024 characters" }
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
                if (row.optString("format") == STANDARD_FORMAT) {
                    require(cleanSlug == rowSlug && cleanTitle == row.optString("title") &&
                        cleanDesc == row.optString("description") && cleanPrompt == row.optString("prompt")) {
                        "standard skill files are managed separately"
                    }
                } else {
                    require(cleanDesc.length <= 160) { "skill description must be at most 160 characters" }
                }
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
            require(cleanDesc.length <= 160) { "skill description must be at most 160 characters" }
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
        JSONObject(saved!!.toString())
        }
    }

    fun delete(id: String): Boolean {
        return synchronized(storageLock) {
        val cleanId = id.trim()
        if (cleanId.isEmpty()) return@synchronized false
        val existing = loadAndSeedLocked()
        val rows = mutableListOf<JSONObject>()
        var removed = false
        var removedPackage: String? = null
        for (row in existing) {
            if (row.optString("id") == cleanId) {
                if (row.optBoolean("builtin", false)) {
                    throw IllegalArgumentException("builtin skill cannot be deleted; disable it instead")
                }
                removed = true
                removedPackage = row.optString("packageDir").takeIf { it.isNotBlank() && it != "null" }
            } else {
                rows += row
            }
        }
        if (removed) {
            writeLocked(rows)
            removedPackage?.let(::deletePackageDirectory)
        }
        removed
        }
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

        // Standard packages keep the long instructions out of the cached
        // system prompt. Seed their short manifest index and place each
        // SKILL.md in the same managed package store used by user imports.
        for (seed in BUILTIN_PACKAGE_SEEDS) {
            if (seed.id in seenIds || seed.slug in seenSlugs || rows.size >= MAX_SKILLS) continue
            if (!ensureBuiltinPackage(seed)) continue
            rows += seed.toJson(now)
            seenIds += seed.id
            seenSlugs += seed.slug
            dirty = true
        }

        cleanupOrphanPackagesLocked(rows)

        if (dirty) writeLocked(rows)
        return rows
    }

    private fun ensureBuiltinPackage(seed: BuiltinPackageSeed): Boolean {
        if (!packageRoot.exists() && !packageRoot.mkdirs()) return false
        if (Files.isSymbolicLink(packageRoot.toPath())) return false
        val root = File(packageRoot, seed.slug)
        if (root.isDirectory && !Files.isSymbolicLink(root.toPath()) && File(root, "SKILL.md").isFile) return true
        val staging = File(packageRoot, PACKAGE_STAGE_PREFIX + seed.slug + "-" + UUID.randomUUID())
        return runCatching {
            check(staging.mkdir())
            val output = File(staging, "SKILL.md")
            output.outputStream().use { stream -> appContext.assets.open("skills/" + seed.slug + "/SKILL.md").use { it.copyTo(stream) } }
            Files.move(staging.toPath(), root.toPath(), StandardCopyOption.ATOMIC_MOVE)
            true
        }.getOrElse {
            staging.deleteRecursively()
            false
        }
    }

    private fun normalizeSkill(row: JSONObject, now: Long): JSONObject? {
        val id = row.optString("id").trim().takeIf { it.isNotEmpty() } ?: return null
        val format = row.optString("format").takeIf { it == STANDARD_FORMAT } ?: LEGACY_FORMAT
        val slug = if (format == STANDARD_FORMAT) {
            runCatching { com.dshpocket.agent.core.SkillNamePolicy.normalize(row.optString("slug")) }.getOrNull()
        } else {
            runCatching { SkillSlugPolicy.normalize(row.optString("slug")) }.getOrNull()
        } ?: return null
        val title = row.optString("title").trim().takeIf { it.isNotEmpty() } ?: return null
        val prompt = row.optString("prompt").trim().takeIf { it.isNotEmpty() } ?: return null
        val description = row.optString("description").trim().take(if (format == STANDARD_FORMAT) 1024 else 160)
        val name = row.optString("name").trim().takeIf { it.isNotEmpty() } ?: title.take(60)
        if (format == STANDARD_FORMAT && (runCatching { com.dshpocket.agent.core.SkillNamePolicy.normalize(name) }.getOrNull() != slug || row.optString("packageDir") != slug)) return null
        val scope = normalizeScope(row) ?: return null
        val scopedBuddyId = normalizedBuddyId(row).takeIf { scope == BUDDY_SCOPE }
        if (scope == BUDDY_SCOPE && scopedBuddyId.isNullOrBlank()) return null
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
            .put("source", row.optString("source").takeIf { it in ALLOWED_SOURCES })
            .put("format", format)
            .put("name", name)
            .put("metadata", JSONObject(row.optJSONObject("metadata")?.toString() ?: "{}"))
            .put("packageDir", row.optString("packageDir").takeIf { it == slug && row.optString("format") == STANDARD_FORMAT })
            .put("files", normalizedFiles(row, row.optString("format") == STANDARD_FORMAT))
            .put("scope", scope)
            .put("buddyId", scopedBuddyId ?: JSONObject.NULL)
            .put("enabled", enabled)
            .put("createdAt", createdAt)
            .put("updatedAt", updatedAt)
    }

    private fun normalizedFiles(row: JSONObject, standard: Boolean): JSONArray {
        if (!standard) return JSONArray()
        val values = row.optJSONArray("files") ?: return JSONArray(listOf("SKILL.md"))
        val normalized = sortedSetOf("SKILL.md")
        for (index in 0 until values.length()) {
            val path = runCatching { com.dshpocket.agent.core.SkillPathPolicy.normalizeRelativePath(values.optString(index)) }.getOrNull()
                ?: continue
            normalized += path
        }
        return JSONArray(normalized)
    }

    private fun normalizeScope(row: JSONObject): String? {
        return when (row.optString("scope")) {
            "", "null", GLOBAL_SCOPE -> GLOBAL_SCOPE
            BUDDY_SCOPE -> BUDDY_SCOPE.takeIf { !normalizedBuddyId(row).isNullOrBlank() }
            else -> null
        }
    }

    private fun normalizedBuddyId(row: JSONObject): String? = row.optString("buddyId")
        .trim()
        .takeIf { it.isNotEmpty() && it != "null" && row.optString("scope") == BUDDY_SCOPE }

    private fun canSee(row: JSONObject, buddyId: String?): Boolean = when (normalizeScope(row)) {
        GLOBAL_SCOPE -> true
        BUDDY_SCOPE -> buddyId != null && normalizedBuddyId(row) == buddyId
        else -> false
    }

    private fun readPackageFile(row: JSONObject, rawPath: String): String = String(readPackageBytes(row, rawPath), Charsets.UTF_8)

    private fun readPackageBytes(row: JSONObject, rawPath: String): ByteArray {
        val relativePath = com.dshpocket.agent.core.SkillPathPolicy.normalizeRelativePath(rawPath)
        val packageDir = row.optString("packageDir")
        require(packageDir == row.optString("slug")) { "skill package is unavailable" }
        require(!Files.isSymbolicLink(packageRoot.toPath())) { "skill package is unavailable" }
        val root = File(packageRoot, packageDir)
        require(!Files.isSymbolicLink(root.toPath()) && root.isDirectory) { "skill package is unavailable" }
        val canonicalRoot = root.canonicalFile.toPath()
        var current = root
        for (part in relativePath.split('/')) {
            current = File(current, part)
            require(!Files.isSymbolicLink(current.toPath())) { "symbolic links are not readable" }
        }
        val canonicalFile = current.canonicalFile.toPath()
        require(canonicalFile.startsWith(canonicalRoot) && current.isFile) { "skill file was not found" }
        require(current.length() <= MAX_SKILL_READ_BYTES) { "skill file is too large to read" }
        return current.readBytes()
    }

    private fun installedPackageBytes(rows: List<JSONObject>): Long {
        var total = 0L
        for (row in rows.filter { it.optString("format") == STANDARD_FORMAT }) {
            val files = row.optJSONArray("files") ?: throw IllegalArgumentException("skill package file list is missing")
            for (index in 0 until files.length()) {
                val bytes = readPackageBytes(row, files.getString(index))
                total += bytes.size
                require(total <= MAX_INSTALLED_PACKAGE_BYTES) { "installed skills storage limit exceeded" }
            }
        }
        return total
    }

    private fun writePackageFiles(root: File, packageFiles: JSONObject) {
        val keys = packageFiles.keys().asSequence().toList().sorted()
        for (rawPath in keys) {
            val path = com.dshpocket.agent.core.SkillPathPolicy.normalizeRelativePath(rawPath)
            val bytes = android.util.Base64.decode(packageFiles.getString(rawPath), android.util.Base64.DEFAULT)
            val target = File(root, path)
            require(target.canonicalFile.toPath().startsWith(root.canonicalFile.toPath())) { "invalid skill package path" }
            target.parentFile?.mkdirs()
            target.outputStream().use { it.write(bytes) }
        }
    }

    private fun deletePackageDirectory(packageDir: String) {
        if (!packageRoot.isDirectory || Files.isSymbolicLink(packageRoot.toPath())) return
        val target = File(packageRoot, packageDir)
        if (target.canonicalFile.parentFile == packageRoot.canonicalFile && !Files.isSymbolicLink(target.toPath())) {
            target.deleteRecursively()
        }
    }

    private fun cleanupInterruptedPackageOperations() {
        val parent = packageRoot.parentFile ?: return
        if (!parent.isDirectory || Files.isSymbolicLink(parent.toPath())) return
        val stagedRoots = parent.listFiles { child -> child.name.startsWith(PACKAGE_RESTORE_STAGE_PREFIX) }.orEmpty()
            .filterNot { Files.isSymbolicLink(it.toPath()) }
        stagedRoots.forEach { it.deleteRecursively() }
        val previousRoots = parent.listFiles { child -> child.name.startsWith(PACKAGE_RESTORE_OLD_PREFIX) }.orEmpty()
            .filterNot { Files.isSymbolicLink(it.toPath()) }
        if (!packageRoot.exists() && !Files.isSymbolicLink(packageRoot.toPath())) {
            previousRoots.maxByOrNull { it.lastModified() }?.let { previous ->
                runCatching { Files.move(previous.toPath(), packageRoot.toPath(), StandardCopyOption.ATOMIC_MOVE) }
            }
        }
        previousRoots.filter { it.exists() }.forEach { it.deleteRecursively() }
        if (!packageRoot.isDirectory || Files.isSymbolicLink(packageRoot.toPath())) return
        packageRoot.listFiles { child -> child.name.startsWith(PACKAGE_STAGE_PREFIX) }.orEmpty()
            .filterNot { Files.isSymbolicLink(it.toPath()) }
            .forEach { it.deleteRecursively() }
    }

    private fun cleanupOrphanPackagesLocked(rows: List<JSONObject>) {
        if (!packageRoot.isDirectory || Files.isSymbolicLink(packageRoot.toPath())) return
        val registered = rows.filter { it.optString("format") == STANDARD_FORMAT }
            .mapNotNullTo(hashSetOf()) { it.optString("packageDir").takeIf { value -> value.isNotBlank() } }
        packageRoot.listFiles().orEmpty()
            .filterNot { Files.isSymbolicLink(it.toPath()) }
            .filter { it.name.startsWith(PACKAGE_STAGE_PREFIX) || it.name !in registered }
            .forEach { it.deleteRecursively() }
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

    internal fun exportCustomForBackup(): JSONArray = synchronized(storageLock) { exportCustomForBackupLocked() }

    private fun exportCustomForBackupLocked(): JSONArray {
        val rows = loadAndSeedLocked().filterNot { it.optBoolean("builtin", false) }
        require(installedPackageBytes(rows) <= MAX_INSTALLED_PACKAGE_BYTES) { "installed skills storage limit exceeded" }
        return JSONArray().apply {
            for (row in rows) {
                val copy = JSONObject(row.toString())
                if (copy.optString("format") == STANDARD_FORMAT) {
                    val packageFiles = JSONObject()
                    val fileNames = copy.optJSONArray("files") ?: JSONArray()
                    for (index in 0 until fileNames.length()) {
                        val path = com.dshpocket.agent.core.SkillPathPolicy.normalizeRelativePath(fileNames.getString(index))
                        val bytes = readPackageBytes(copy, path)
                        packageFiles.put(path, android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
                    }
                    copy.put("packageFiles", packageFiles)
                }
                put(copy)
            }
        }
    }

    internal fun validateBackup(rows: List<JSONObject>): List<JSONObject> = synchronized(storageLock) { validateBackupLocked(rows) }

    private fun validateBackupLocked(rows: List<JSONObject>): List<JSONObject> {
        require(rows.size <= MAX_SKILLS) { "skill limit reached" }
        val seenIds = hashSetOf<String>()
        val seenSlugs = hashSetOf<String>()
        var allPackageBytes = 0L
        return rows.map { input ->
            val id = input.optString("id").trim()
            require(id.isNotEmpty() && seenIds.add(id)) { "duplicate or empty skill id" }
            val format = input.optString("format").takeIf { it.isNotEmpty() && it != "null" } ?: LEGACY_FORMAT
            require(format == LEGACY_FORMAT || format == STANDARD_FORMAT) { "invalid skill format" }
            val rawSlug = input.optString("slug")
            val slug = if (format == STANDARD_FORMAT) {
                com.dshpocket.agent.core.SkillNamePolicy.normalize(rawSlug)
            } else {
                SkillSlugPolicy.normalize(rawSlug)
            }
            require(seenSlugs.add(slug)) { "duplicate skill name" }
            val scope = input.optString("scope").takeIf { it.isNotEmpty() && it != "null" } ?: GLOBAL_SCOPE
            require(scope == GLOBAL_SCOPE || scope == BUDDY_SCOPE) { "invalid skill scope" }
            if (scope == BUDDY_SCOPE) require(input.optString("buddyId").trim().isNotEmpty() && input.optString("buddyId") != "null") {
                "buddy-scoped skills must name a buddy"
            }
            val normalized = requireNotNull(normalizeSkill(input, System.currentTimeMillis())) { "invalid skill data" }
            val copy = JSONObject(normalized.toString())
            if (format == STANDARD_FORMAT) {
                val packageFilesInput = input.optJSONObject("packageFiles")
                    ?: throw IllegalArgumentException("skill backup is missing package files")
                require(packageFilesInput.length() in 1..MAX_PACKAGE_FILES) { "skill package entry limit exceeded" }
                val packageFiles = JSONObject()
                var packageBytes = 0L
                val keys = packageFilesInput.keys().asSequence().toList().sorted()
                for (rawPath in keys) {
                    val path = com.dshpocket.agent.core.SkillPathPolicy.normalizeRelativePath(rawPath)
                    val encoded = packageFilesInput.optString(rawPath)
                    val bytes = try {
                        android.util.Base64.decode(encoded, android.util.Base64.DEFAULT)
                    } catch (error: IllegalArgumentException) {
                        throw IllegalArgumentException("invalid skill backup file", error)
                    }
                    require(bytes.size <= MAX_PACKAGE_FILE_BYTES) { "skill package file is too large" }
                    packageBytes += bytes.size
                    allPackageBytes += bytes.size
                    require(packageBytes <= MAX_PACKAGE_TOTAL_BYTES && allPackageBytes <= MAX_INSTALLED_PACKAGE_BYTES) {
                        "skill backup package budget exceeded"
                    }
                    packageFiles.put(path, android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
                }
                require(packageFiles.has("SKILL.md")) { "skill backup is missing SKILL.md" }
                val markdown = String(android.util.Base64.decode(packageFiles.getString("SKILL.md"), android.util.Base64.DEFAULT), Charsets.UTF_8)
                val manifest = com.dshpocket.agent.core.SkillManifestParser.parse(markdown)
                require(manifest.name == slug && manifest.description == input.optString("description")) {
                    "skill backup metadata does not match SKILL.md"
                }
                copy.put("name", manifest.name)
                    .put("description", manifest.description)
                    .put("metadata", JSONObject(manifest.metadata))
                    .put("format", STANDARD_FORMAT)
                    .put("packageDir", slug)
                    .put("files", JSONArray(keys.map { com.dshpocket.agent.core.SkillPathPolicy.normalizeRelativePath(it) }.sorted()))
                    .put("packageFiles", packageFiles)
            } else {
                require(!input.has("packageFiles")) { "legacy skill backup cannot contain package files" }
                copy.put("format", LEGACY_FORMAT)
            }
            copy
        }
    }

    internal fun restoreCustom(rows: List<JSONObject>) = synchronized(storageLock) {
        val validated = validateBackup(rows)
        val persistedRows = validated.map { row -> JSONObject(row.toString()).also { it.remove("packageFiles") } }
        val parent = packageRoot.parentFile ?: throw IllegalStateException("invalid skill storage path")
        require(!Files.isSymbolicLink(packageRoot.toPath())) { "invalid skill storage path" }
        val stagingRoot = File(parent, ".agent-skill-packages-stage-${UUID.randomUUID()}")
        val previousRoot = File(parent, ".agent-skill-packages-old-${UUID.randomUUID()}")
        require(stagingRoot.mkdir()) { "could not stage skill package restore" }
        try {
            for (row in validated.filter { it.optString("format") == STANDARD_FORMAT }) {
                val packageDir = File(stagingRoot, row.getString("packageDir"))
                require(packageDir.mkdir()) { "could not restore skill package" }
                writePackageFiles(packageDir, row.getJSONObject("packageFiles"))
            }
            val hadOldRoot = packageRoot.exists()
            if (hadOldRoot) Files.move(packageRoot.toPath(), previousRoot.toPath(), StandardCopyOption.ATOMIC_MOVE)
            try {
                Files.move(stagingRoot.toPath(), packageRoot.toPath(), StandardCopyOption.ATOMIC_MOVE)
                writeLocked(persistedRows.map { requireNotNull(normalizeSkill(it, System.currentTimeMillis())) })
            } catch (error: Exception) {
                packageRoot.deleteRecursively()
                if (hadOldRoot && previousRoot.exists()) Files.move(previousRoot.toPath(), packageRoot.toPath(), StandardCopyOption.ATOMIC_MOVE)
                throw error
            }
            check(previousRoot.deleteRecursively() || !previousRoot.exists()) { "could not remove previous skill packages" }
        } finally {
            stagingRoot.deleteRecursively()
        }
    }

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

    private data class BuiltinPackageSeed(
        val id: String,
        val slug: String,
        val description: String,
        val category: String = "phone",
        val metadata: Map<String, String> = emptyMap(),
    ) {
        fun toJson(now: Long): JSONObject = JSONObject()
            .put("id", id)
            .put("slug", slug)
            .put("name", slug)
            .put("title", slug)
            .put("description", description)
            .put("prompt", "Use the /$slug skill.")
            .put("category", category)
            .put("toolHints", JSONArray())
            .put("builtin", true)
            .put("format", STANDARD_FORMAT)
            .put("metadata", JSONObject(metadata))
            .put("packageDir", slug)
            .put("files", JSONArray(listOf("SKILL.md")))
            .put("source", "local")
            .put("scope", GLOBAL_SCOPE)
            .put("buddyId", JSONObject.NULL)
            .put("enabled", true)
            .put("createdAt", now)
            .put("updatedAt", now)
    }

    companion object {
        private val STORE_LOCKS = ConcurrentHashMap<String, Any>()
        private const val SKILLS_FILE = "agent-skills.json"
        private const val PACKAGE_DIRECTORY = "agent-skill-packages"
        private const val PACKAGE_STAGE_PREFIX = ".skill-stage-"
        private const val PACKAGE_RESTORE_STAGE_PREFIX = ".agent-skill-packages-stage-"
        private const val PACKAGE_RESTORE_OLD_PREFIX = ".agent-skill-packages-old-"
        private const val MAX_SKILLS = 40
        private const val MAX_PACKAGE_FILES = 128
        private const val MAX_PACKAGE_FILE_BYTES = 512 * 1024
        private const val MAX_PACKAGE_TOTAL_BYTES = 4L * 1024 * 1024
        private const val MAX_INSTALLED_PACKAGE_BYTES = 8L * 1024 * 1024
        private const val MAX_SKILL_READ_BYTES = 512L * 1024
        private const val DEFAULT_CATEGORY = "custom"
        private const val STANDARD_FORMAT = "standard"
        private const val LEGACY_FORMAT = "legacy"
        private const val GLOBAL_SCOPE = "global"
        private const val BUDDY_SCOPE = "buddy"
        private val ALLOWED_SOURCES = setOf("demonstrated", "local", "zip", "github")
        private val VALID_CATEGORIES = setOf("daily", "note", "phone", "custom")

        private val BUILTIN_PACKAGE_SEEDS = listOf(
            BuiltinPackageSeed(
                id = "builtin-xhs-research",
                slug = "xhs-research",
                description = "深度整理图文社区帖子，逐篇阅读正文和高赞评论后输出可核验的实用结论",
                metadata = mapOf("trigger" to "小红书;图文帖子;种草;攻略;经验搜集", "disclosure" to "on-demand"),
            ),
            BuiltinPackageSeed(
                id = "builtin-short-video-digest",
                slug = "short-video-digest",
                description = "边看短视频边记录画面、字幕、作者和评论重点，按主题生成可读摘要",
                metadata = mapOf("trigger" to "短视频;视频流;刷视频;字幕;视频总结", "disclosure" to "on-demand"),
            ),
            BuiltinPackageSeed(
                id = "builtin-cross-compare",
                slug = "cross-compare",
                description = "跨平台核对型号、配置、到手价、优缺点和避坑点，产出透明的比较结论",
                metadata = mapOf("trigger" to "比价;选购;评测;多平台;参数对比;查资料", "disclosure" to "on-demand"),
            ),
            BuiltinPackageSeed(
                id = "builtin-structured-notes",
                slug = "structured-notes",
                description = "将多屏素材、帖子、聊天记录或网页资料去重提炼为带结论和行动项的结构化文档",
                metadata = mapOf("trigger" to "整理笔记;结构化;汇总资料;会议记录;素材归档", "disclosure" to "on-demand"),
            ),
            // R27.9.8 本机系统助手 MCP：教 Rurea 把系统特权与免 Key 实时查资料
            // 交给本机系统助手，深度跨 App 与文档交付仍自己做。
            BuiltinPackageSeed(
                id = "builtin-system-assistant-mcp",
                slug = "system-assistant-mcp",
                description = "把米家控家居、深层系统开关、小爱捷径和免 Key 国内实时查资料交给本机系统助手，深度跨 App 逛帖与文档交付仍由 Rurea 自己完成",
                metadata = mapOf(
                    "trigger" to "智能家居;米家;开空调;开灯;手电筒;热点;省电模式;蓝牙;NFC;闹钟;捷径;实时查资料;今天天气;新闻;政策",
                    "disclosure" to "on-demand",
                ),
            ),
        )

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
