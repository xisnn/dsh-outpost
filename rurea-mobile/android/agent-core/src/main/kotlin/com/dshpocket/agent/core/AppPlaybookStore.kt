package com.dshpocket.agent.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import java.io.File
import java.io.IOException

/** Local storage with its own version, independent of the agent run/memory migration manifest. */
class AppPlaybookStore(directory: File, private val clock: () -> Long = System::currentTimeMillis) {
    private val booksFile = File(directory, "app-playbooks.json")
    private val catalogFile = File(directory, "app-catalog-custom.json")

    fun list(installedApps: List<AppCatalog.InstalledApp> = emptyList()): List<AppPlaybook> = synchronized(fileLock) {
        val current = readBooks()
        val versions = installedApps.associate { it.packageName to it.appVersion }
        val books = current.books.mapValues { (pkg, book) ->
            val installedVersion = AppPlaybookInput.appVersion(versions[pkg])
            if (book.appVersion != null && installedVersion != null && book.appVersion != installedVersion) {
                book.copy(stale = true)
            } else book
        }
        if (books != current.books) writeBooks(current.catalogGeneration, books)
        effectiveBooks(installedApps, books).values.sortedWith(
            compareByDescending<AppPlaybook> { it.pinned }.thenByDescending { it.updatedAt }.thenBy { it.packageName },
        )
    }

    fun get(packageName: String): AppPlaybook? = synchronized(fileLock) {
        AppPlaybookInput.requireAllowedPackage(packageName)
        readBooks().books[packageName]
    }

    fun getInstalled(app: AppCatalog.InstalledApp): AppPlaybook? =
        checkVersionStaleness(app.packageName, app.appVersion) ?: AppPlaybookSeeds.forInstalled(app)

    private fun effectiveBooks(installedApps: List<AppCatalog.InstalledApp>, saved: Map<String, AppPlaybook>) =
        installedApps.mapNotNull(AppPlaybookSeeds::forInstalled).associateBy(AppPlaybook::packageName) + saved

    // appVersion continues to describe the version whose instructions were verified.
    @Suppress("UNUSED_PARAMETER")
    fun markStale(packageName: String, observedVersion: String? = null): AppPlaybook? = synchronized(fileLock) {
        AppPlaybookInput.requireAllowedPackage(packageName)
        val current = readBooks()
        val book = current.books[packageName] ?: return@synchronized null
        markStale(current, book)
    }

    /** Return the current book, reflecting a version mismatch immediately when both versions are known. */
    fun checkVersionStaleness(packageName: String, installedVersion: String?): AppPlaybook? = synchronized(fileLock) {
        AppPlaybookInput.requireAllowedPackage(packageName)
        val current = readBooks()
        val book = current.books[packageName] ?: return@synchronized null
        val installed = AppPlaybookInput.appVersion(installedVersion)
        if (book.appVersion != null && installed != null && book.appVersion != installed) {
            markStale(current, book)
        } else {
            book
        }
    }

    private fun markStale(current: Books, book: AppPlaybook): AppPlaybook {
        if (book.stale) return book
        val updated = book.copy(stale = true)
        writeBooks(current.catalogGeneration, current.books + (book.packageName to updated))
        return updated
    }

    fun searchCatalog(query: String?, installedApps: List<AppCatalog.InstalledApp>, limit: Int = AppCatalog.DEFAULT_LIMIT): List<AppCatalog.Match> {
        val (books, catalog) = synchronized(fileLock) {
            val state = readBooks()
            effectiveBooks(installedApps, state.books) to readCatalog(state)
        }
        return AppCatalog.searchCatalog(query, installedApps, catalog, books, limit)
    }

    fun save(app: AppCatalog.InstalledApp, patch: AppPlaybookPatch, source: AppPlaybook.Source): AppPlaybook = synchronized(fileLock) {
        AppPlaybookInput.requireAllowedPackage(app.packageName)
        require(source != AppPlaybook.Source.BUILTIN)
        val current = readBooks()
        val saved = current.books[app.packageName]
        val seed = AppPlaybookSeeds.forInstalled(app)
        val old = saved ?: seed.takeIf { source == AppPlaybook.Source.USER }
        if (source == AppPlaybook.Source.AUTO && old?.pinned == true) {
            throw AppPlaybookDenied("PLAYBOOK_PINNED: 此手册已锁定，请在应用手册页手动修改或解锁")
        }
        if (source == AppPlaybook.Source.AUTO && saved?.source == AppPlaybook.Source.USER) {
            throw AppPlaybookDenied("PLAYBOOK_USER_OWNED: 请先移除手动编辑的手册，再重新学习")
        }
        require(saved != null || current.books.size < MAX_BOOKS) { "PLAYBOOK_CAPACITY: 手册已达 $MAX_BOOKS 份，请先删除旧手册" }
        val summary = patch.summary?.let(AppPlaybookInput::summary) ?: old?.summary.orEmpty()
        val entryHints = patch.entryHints?.let(AppPlaybookInput::notes)
        val pitfalls = patch.pitfalls?.let(AppPlaybookInput::notes)
        // Preserve legacy links when the user edits unrelated fields. Execution still revalidates each link.
        val shortcuts = patch.shortcuts?.takeUnless { it == old?.shortcuts }?.let(AppPlaybookInput::shortcuts)
        val keywords = patch.keywords?.let(AppPlaybookInput::keywords)
        val now = clock()
        val book = AppPlaybook(
            packageName = app.packageName,
            appName = AppPlaybookInput.appName(app.label).ifEmpty { app.packageName },
            appVersion = AppPlaybookInput.appVersion(app.appVersion) ?: old?.appVersion,
            summary = summary,
            entryHints = merge(old?.entryHints.orEmpty(), entryHints, source, AppPlaybookInput.MAX_NOTES),
            pitfalls = merge(old?.pitfalls.orEmpty(), pitfalls, source, AppPlaybookInput.MAX_NOTES),
            shortcuts = shortcuts ?: (old ?: seed)?.shortcuts.orEmpty(),
            pinned = old?.pinned ?: false,
            stale = false,
            source = source,
            updatedAt = now,
            keywords = merge(old?.keywords.orEmpty(), keywords, source, AppPlaybookInput.MAX_KEYWORDS),
            steps = patch.steps?.let { PlaybookRule.list(it.map(PlaybookRule::fields)) } ?: old?.steps.orEmpty(),
        )
        require(book.summary.isNotEmpty() || book.entryHints.isNotEmpty() || book.pitfalls.isNotEmpty() ||
            book.shortcuts.isNotEmpty() || book.keywords.isNotEmpty() || book.steps.isNotEmpty()
        ) { "EMPTY_PLAYBOOK: 请填写能力描述、关键词、入口路标或避坑笔记" }
        commit(current, current.books + (app.packageName to book))
        book
    }

    fun addDemonstratedSteps(byApp: Map<AppCatalog.InstalledApp, List<PlaybookRule>>) = synchronized(fileLock) {
        if (byApp.isEmpty()) return@synchronized
        val current = readBooks()
        val updated = current.books.toMutableMap()
        for ((app, rules) in byApp) {
            AppPlaybookInput.requireAllowedPackage(app.packageName)
            val old = updated[app.packageName] ?: AppPlaybookSeeds.forInstalled(app) ?: AppPlaybook(app.packageName,
                AppPlaybookInput.appName(app.label), AppPlaybookInput.appVersion(app.appVersion), "", emptyList(), emptyList(), emptyList(),
                false, false, AppPlaybook.Source.USER, clock())
            val combined = (old.steps + rules).distinctBy { it.name }
            updated[app.packageName] = old.copy(steps = PlaybookRule.list(combined.map { it.fields() }), updatedAt = clock())
        }
        require(updated.size <= MAX_BOOKS) { "应用手册已满" }
        commit(current, updated)
    }

    internal enum class RunUpdate { SAVED, MARKED_STALE }

    internal fun applyRunEvidence(
        app: AppCatalog.InstalledApp,
        bookUpdatedAt: Long?,
        hints: List<String>,
        needsRecovery: Boolean,
    ): RunUpdate? = synchronized(fileLock) {
        val current = get(app.packageName)
        // A manual edit or deletion during the run takes precedence over its evidence.
        if (current?.updatedAt != bookUpdatedAt) return@synchronized null
        val installed = AppPlaybookInput.appVersion(app.appVersion)
        val changed = current == null || current.stale || needsRecovery ||
            (installed != null && installed != current.appVersion) || !current.entryHints.containsAll(hints)
        if (hints.isNotEmpty() && changed && current?.pinned != true) {
            val patch = AppPlaybookPatch(
                // Newly verified routes must stay visible in the bounded prompt after an app update.
                entryHints = (hints + current?.entryHints.orEmpty()).distinct().take(AppPlaybookInput.MAX_NOTES),
                pitfalls = if (needsRecovery) {
                    (listOf("界面与手册不一致时，先重新确认当前控件") + current?.pitfalls.orEmpty())
                        .distinct().take(AppPlaybookInput.MAX_NOTES)
                } else null,
            )
            val identity = app.copy(label = current?.appName ?: app.label)
            if (runCatching { save(identity, patch, AppPlaybook.Source.AUTO) }.isSuccess) return@synchronized RunUpdate.SAVED
        }
        if (needsRecovery && current?.stale == false) {
            markStale(app.packageName, app.appVersion)
            RunUpdate.MARKED_STALE
        } else {
            null
        }
    }

    fun delete(packageName: String): Boolean = synchronized(fileLock) {
        AppPlaybookInput.validatePackage(packageName)
        val current = readBooks()
        if (packageName !in current.books) return@synchronized false
        commit(current, current.books - packageName)
        true
    }

    fun setPinned(packageName: String, pinned: Boolean, installed: AppCatalog.InstalledApp? = null): AppPlaybook = synchronized(fileLock) {
        AppPlaybookInput.requireAllowedPackage(packageName)
        val current = readBooks()
        val saved = current.books[packageName]
        val seed = installed?.takeIf { it.packageName == packageName }?.let(AppPlaybookSeeds::forInstalled)
        val old = requireNotNull(saved ?: seed) { "PLAYBOOK_NOT_FOUND: 找不到此应用的手册" }
        if (old.pinned == pinned) return@synchronized old
        val updated = old.copy(
            pinned = pinned, updatedAt = clock(),
            source = if (saved == null) AppPlaybook.Source.USER else old.source,
        )
        if (saved == null) {
            require(current.books.size < MAX_BOOKS) { "PLAYBOOK_CAPACITY: 手册已满" }
            commit(current, current.books + (packageName to updated))
        } else {
            writeBooks(current.catalogGeneration, current.books + (packageName to updated))
        }
        updated
    }

    private fun merge(old: List<String>, incoming: List<String>?, source: AppPlaybook.Source, limit: Int): List<String> {
        if (incoming == null) return old
        if (source == AppPlaybook.Source.USER) return incoming
        return ((old - incoming.toSet()) + incoming).takeLast(limit)
    }

    private data class Books(val catalogGeneration: Long, val books: Map<String, AppPlaybook>)

    private fun readBooks(): Books {
        val json = readFile(booksFile) ?: return Books(0, emptyMap())
        return decode {
            val generation = json.required("catalogGeneration").jsonPrimitive.long
            val books = json.required("entries").jsonArray.map { parseBook(it.jsonObject) }
            require(books.size <= MAX_BOOKS && books.distinctBy { it.packageName }.size == books.size)
            Books(generation, books.associateBy { it.packageName })
        }
    }

    private fun readCatalog(state: Books): Map<String, AppCatalog.Entry> {
        val json = readFile(catalogFile)
        return decode {
            if (json == null || json.required("generation").jsonPrimitive.long != state.catalogGeneration) {
                return@decode state.books.mapValues { entryFromBook(it.value) }
            }
            val entries = json.required("entries").jsonArray.map { parseEntry(it.jsonObject) }
            require(entries.size <= MAX_BOOKS && entries.distinctBy { it.packageName }.size == entries.size)
            entries.associateBy { it.packageName }
        }
    }

    private fun entryFromBook(book: AppPlaybook) = AppCatalog.Entry(
        book.packageName, book.appName, AppCatalog.builtinEntries[book.packageName]?.category.orEmpty(),
        book.summary, book.keywords,
        if (book.source == AppPlaybook.Source.USER) AppCatalog.Source.USER else AppCatalog.Source.LEARNED,
        updatedAt = book.updatedAt,
    )

    private fun commit(current: Books, books: Map<String, AppPlaybook>) {
        // Check the catalog's schema before replacing it. The playbook rename commits both changes.
        // If interrupted between renames, rebuild the visible catalog from the committed playbooks.
        readFile(catalogFile)
        val nextGeneration = current.catalogGeneration + 1
        writeFile(catalogFile, catalogSnapshot(nextGeneration, books.values.map(::entryFromBook)))
        writeBooks(nextGeneration, books)
    }

    private fun writeBooks(generation: Long, books: Map<String, AppPlaybook>) = writeFile(booksFile, buildJsonObject {
        put("catalogGeneration", generation)
        put("entries", JsonArray(books.values.map(AppPlaybook::toJson)))
    })

    private fun catalogSnapshot(generation: Long, entries: List<AppCatalog.Entry>) = buildJsonObject {
        put("generation", generation)
        put("entries", JsonArray(entries.map { entry ->
            buildJsonObject {
                put("packageName", entry.packageName)
                put("label", entry.label)
                put("category", entry.category)
                put("summary", entry.summary)
                put("keywords", JsonArray(entry.keywords.map(::JsonPrimitive)))
                put("source", entry.source.wire)
                put("updatedAt", entry.updatedAt)
            }
        }))
    }

    private fun parseBook(json: JsonObject): AppPlaybook {
        val packageName = json.string("packageName")
        AppPlaybookInput.requireAllowedPackage(packageName)
        return AppPlaybook(
            packageName, AppPlaybookInput.appName(json.string("appName")),
            AppPlaybookInput.appVersion(json.required("appVersion").jsonPrimitive.contentOrNull),
            AppPlaybookInput.summary(json.string("summary")),
            AppPlaybookInput.notes(json.strings("entryHints")), AppPlaybookInput.notes(json.strings("pitfalls")),
            AppPlaybookInput.shortcuts(json.strings("shortcuts"), legacy = true),
            json.required("pinned").jsonPrimitive.boolean, json.required("stale").jsonPrimitive.boolean,
            AppPlaybook.Source.entries.first { it.wire == json.string("source") },
            json.required("updatedAt").jsonPrimitive.long,
            AppPlaybookInput.keywords(json.strings("keywords")),
            json["steps"]?.jsonArray?.map { PlaybookRule.decode(it.jsonObject) }.orEmpty(),
        )
    }

    private fun parseEntry(json: JsonObject): AppCatalog.Entry {
        val packageName = json.string("packageName")
        AppPlaybookInput.requireAllowedPackage(packageName)
        val source = AppCatalog.Source.entries.first { it.wire == json.string("source") }
        require(source != AppCatalog.Source.BUILTIN)
        return AppCatalog.Entry(
            packageName, AppPlaybookInput.appName(json.string("label")),
            AppCatalog.builtinEntries[packageName]?.category.orEmpty(),
            AppPlaybookInput.summary(json.string("summary")), AppPlaybookInput.keywords(json.strings("keywords")),
            source, updatedAt = json.required("updatedAt").jsonPrimitive.long,
        )
    }

    private fun readFile(file: File): JsonObject? {
        if (!file.exists()) return null
        if (!file.isFile || file.length() > MAX_FILE_BYTES) throw IOException("PLAYBOOK_STORAGE_INVALID: 应用手册数据无法读取")
        val json = decode { Json.parseToJsonElement(file.readText()).jsonObject }
        val version = decode { json.required("version").jsonPrimitive.int }
        if (version != VERSION) throw IOException("PLAYBOOK_STORAGE_VERSION: 当前版本无法读取应用手册数据")
        return json
    }

    private fun writeFile(file: File, data: JsonObject) {
        val bytes = (JsonObject(data + ("version" to JsonPrimitive(VERSION))).toString() + "\n").toByteArray()
        check(bytes.size <= MAX_FILE_BYTES) { "PLAYBOOK_CAPACITY: 手册存储已满" }
        StorageMigrator.atomicWriteBytes(file.toPath(), bytes, tempPrefix = ".app-playbook-", requireAtomicMove = true)
    }

    private inline fun <T> decode(block: () -> T): T = try {
        block()
    } catch (_: Exception) {
        // Keep the original file for recovery. Do not expose untrusted JSON or credentials in errors.
        throw IOException("PLAYBOOK_STORAGE_INVALID: 应用手册数据无法读取")
    }

    private fun JsonObject.required(key: String) = getValue(key)
    private fun JsonObject.string(key: String) = required(key).jsonPrimitive.let { require(it.isString); it.content }
    private fun JsonObject.strings(key: String) = required(key).jsonArray.map { element ->
        element.jsonPrimitive.let { require(it.isString); it.content }
    }

    private companion object {
        const val VERSION = 1
        const val MAX_BOOKS = 256
        const val MAX_FILE_BYTES = 8 * 1024 * 1024
        val fileLock = Any()
    }
}
