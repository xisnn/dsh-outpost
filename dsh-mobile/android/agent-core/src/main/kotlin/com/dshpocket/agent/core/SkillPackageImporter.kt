package com.dshpocket.agent.core

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLDecoder
import java.nio.ByteBuffer
import java.nio.charset.Charset
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.util.Locale
import java.util.zip.CRC32
import java.util.zip.ZipFile
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/** A validated package ready for storage by the app's atomic skill repository. */
data class SkillPackageImportResult(
    val slug: String,
    val name: String,
    val description: String,
    val skillMarkdown: String,
    val files: Map<String, ByteArray>,
    val source: String?,
    val buddyId: String?,
)

data class SkillPackageImportLimits(
    val maxArchiveBytes: Long = 8L * 1024 * 1024,
    val maxFileBytes: Long = 512L * 1024,
    val maxExpandedBytes: Long = 4L * 1024 * 1024,
    val maxEntries: Int = 128,
    val maxArchiveEntries: Int = 256,
    val maxRemoteTreeEntries: Int = 65_536,
    val maxRemoteIndexBytes: Long = 8L * 1024 * 1024,
) {
    init {
        require(maxArchiveBytes in 1..(128L * 1024 * 1024))
        require(maxFileBytes in 1..maxExpandedBytes)
        require(maxExpandedBytes in maxFileBytes..(256L * 1024 * 1024))
        require(maxEntries in 1..8192)
        require(maxArchiveEntries in maxEntries..8192)
        require(maxRemoteTreeEntries in 1..131_072)
        require(maxRemoteIndexBytes in 1..(32L * 1024 * 1024))
    }
}

/** API and raw content roots can point at a controlled loopback service for offline checks. */
data class SkillPackageRemoteEndpoints(
    val apiBase: String = "https://api.github.com",
    val rawBase: String = "https://raw.githubusercontent.com",
) {
    init {
        validateEndpoint(apiBase)
        validateEndpoint(rawBase)
    }

    companion object {
        private fun validateEndpoint(raw: String) {
            val uri = URI(raw)
            val host = uri.host?.lowercase(Locale.ROOT).orEmpty()
            require(uri.userInfo == null && uri.query == null && uri.fragment == null &&
                uri.path.orEmpty().split('/').none { it == "." || it == ".." || '\\' in it }) {
                "invalid skill remote endpoint"
            }
            val loopbackHttp = uri.scheme == "http" &&
                (host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]")
            require(uri.scheme == "https" || loopbackHttp) { "skill remote endpoint must use HTTPS or loopback HTTP" }
            require(host.isNotBlank()) { "invalid skill remote endpoint" }
        }
    }
}

fun interface SkillPackageFetcher {
    fun get(uri: URI, maxBytes: Long): ByteArray
}

/** Validates local packages and resolves supported repository links without writing them to storage. */
class SkillPackageImporter(
    private val limits: SkillPackageImportLimits = SkillPackageImportLimits(),
    private val endpoints: SkillPackageRemoteEndpoints = SkillPackageRemoteEndpoints(),
    private val fetcher: SkillPackageFetcher = SkillPackageFetcher { uri, maxBytes -> fetchRemote(uri, maxBytes) },
) {
    fun importFromMarkdown(
        input: InputStream,
        fileName: String = "SKILL.md",
        buddyId: String? = null,
    ): SkillPackageImportResult {
        require(fileName.substringAfterLast('/').equals("SKILL.md", ignoreCase = true)) { "SKILL_FILE_REQUIRED" }
        val bytes = input.use { readBounded(it, limits.maxFileBytes) }
        val markdown = decodeUtf8(bytes)
        val manifest = SkillManifestParser.parse(markdown)
        val canonicalMarkdown = markdown.toByteArray(StandardCharsets.UTF_8)
        return SkillPackageImportResult(
            slug = SkillNamePolicy.normalize(manifest.name),
            name = manifest.name,
            description = manifest.description,
            skillMarkdown = markdown,
            files = linkedMapOf("SKILL.md" to canonicalMarkdown),
            source = null,
            buddyId = normalizeBuddyId(buddyId),
        )
    }

    fun previewMarkdown(input: InputStream, fileName: String = "SKILL.md"): SkillPackageImportResult =
        importFromMarkdown(input, fileName)

    fun importFromZip(input: InputStream, buddyId: String? = null): SkillPackageImportResult {
        val archiveBytes = input.use { readBounded(it, limits.maxArchiveBytes) }
        require(archiveBytes.isNotEmpty()) { "SKILL_ARCHIVE_EMPTY" }
        val centralEntries = inspectCentralDirectory(archiveBytes)
        val temporary = Files.createTempFile("skill-import-", ".zip")
        try {
            Files.write(temporary, archiveBytes)
            return ZipFile(temporary.toFile()).use { zip ->
                val entries = zip.entries().asSequence().toList()
                require(entries.size == centralEntries.size && entries.size in 1..limits.maxArchiveEntries) { "SKILL_ENTRY_LIMIT" }
                val included = linkedMapOf<String, ByteArray>()
                val skillPaths = mutableListOf<String>()
                val validatedPaths = HashSet<String>()
                val filePaths = HashSet<String>()
                val directoryPaths = HashSet<String>()
                var expanded = 0L
                for ((index, entry) in entries.withIndex()) {
                    val central = centralEntries[index]
                    require(entry.name == central.name) { "SKILL_ARCHIVE_NAME_MISMATCH" }
                    require(!central.isLink && !central.isSpecial) { "SKILL_ARCHIVE_LINK_REJECTED" }
                    val path = normalizeArchivePath(entry.name, entry.isDirectory)
                    require(entry.size in 0..limits.maxFileBytes) { "SKILL_FILE_SIZE_LIMIT" }
                    require(entry.compressedSize >= 0 && entry.crc >= 0) { "SKILL_ARCHIVE_METADATA_INVALID" }
                    val content = readZipEntry(zip, entry, limits.maxFileBytes)
                    expanded += content.size
                    require(expanded <= limits.maxExpandedBytes) { "SKILL_EXPANDED_SIZE_LIMIT" }
                    validateArchivePathCollisions(path, entry.isDirectory, validatedPaths, filePaths, directoryPaths)
                    if (entry.isDirectory) {
                        require(content.isEmpty()) { "SKILL_ARCHIVE_DIRECTORY_CONTENT" }
                        continue
                    }
                    if (path.substringAfterLast('/').equals("SKILL.md", ignoreCase = true)) {
                        require(path.substringAfterLast('/') == "SKILL.md") { "SKILL_FILE_CASE_INVALID" }
                        skillPaths += path
                    }
                    included[path] = content
                }
                require(skillPaths.size == 1) { if (skillPaths.isEmpty()) "SKILL_MD_MISSING" else "SKILL_MD_AMBIGUOUS" }
                val skillPath = skillPaths.single()
                val prefix = skillPath.substringBeforeLast('/', "")
                val selected = linkedMapOf<String, ByteArray>()
                for ((path, content) in included) {
                    if (prefix.isNotEmpty() && !path.startsWith("$prefix/")) continue
                    val relative = if (prefix.isEmpty()) path else path.removePrefix("$prefix/")
                    if (SkillPathPolicy.isSupportedPackagePath(relative)) selected[relative] = content
                }
                require(selected.containsKey("SKILL.md")) { "SKILL_MD_MISSING" }
                packageResult(selected, source = null, buddyId = buddyId)
            }
        } finally {
            Files.deleteIfExists(temporary)
        }
    }

    fun previewZip(input: InputStream): SkillPackageImportResult = importFromZip(input)

    fun importFromUrl(url: String, buddyId: String? = null): SkillPackageImportResult {
        val source = parseGitHubSource(url)
        val (resolvedRef, resolvedPath, tree) = resolveTree(source)
        val resolvedSource = source.copy(ref = resolvedRef, requestedPath = resolvedPath)
        val skillEntries = tree.filter { entry ->
            entry.type == "blob" && entry.path.substringAfterLast('/') == "SKILL.md" &&
                (resolvedSource.requestedPath.isEmpty() || entry.path == resolvedSource.requestedPath || entry.path.startsWith("${resolvedSource.requestedPath}/"))
        }
        val selectedSkill = if (source.isRawSkill) {
            skillEntries.singleOrNull { it.path == resolvedSource.requestedPath } ?: throw IllegalArgumentException("SKILL_REMOTE_FILE_NOT_FOUND")
        } else {
            require(skillEntries.size == 1) { if (skillEntries.isEmpty()) "SKILL_MD_MISSING" else "SKILL_MD_AMBIGUOUS" }
            skillEntries.single()
        }
        val packagePrefix = selectedSkill.path.substringBeforeLast('/', "")
        fun inPackage(entry: RemoteTreeEntry): Boolean {
            if (packagePrefix.isNotEmpty() && entry.path != packagePrefix && !entry.path.startsWith("$packagePrefix/")) return false
            val relative = if (packagePrefix.isEmpty()) entry.path else entry.path.removePrefix("$packagePrefix/")
            return relative == "SKILL.md" || SkillPathPolicy.isSupportedPackagePath(relative)
        }
        val packageFiles = tree.filter { it.type == "blob" && inPackage(it) }
        val packageNodes = tree.filter(::inPackage)
        require(packageNodes.size <= limits.maxArchiveEntries) { "SKILL_ENTRY_LIMIT" }
        require(packageNodes.none { it.mode in setOf("120000", "160000") || it.type == "commit" }) { "SKILL_ARCHIVE_LINK_REJECTED" }

        val selected = linkedMapOf<String, ByteArray>()
        var total = 0L
        for (entry in packageFiles.sortedBy { it.path }) {
            val relative = if (packagePrefix.isEmpty()) entry.path else entry.path.removePrefix("$packagePrefix/")
            if (!SkillPathPolicy.isSupportedPackagePath(relative)) continue
            require(entry.size != null && entry.size in 0..limits.maxFileBytes) { "SKILL_FILE_SIZE_LIMIT" }
            val bytes = fetchFile(resolvedSource, entry)
            require(bytes.size.toLong() <= limits.maxFileBytes) { "SKILL_FILE_SIZE_LIMIT" }
            require(bytes.size.toLong() == entry.size && gitBlobSha(bytes).equals(entry.sha, ignoreCase = true)) {
                "SKILL_REMOTE_BLOB_MISMATCH"
            }
            total += bytes.size
            require(total <= limits.maxExpandedBytes) { "SKILL_EXPANDED_SIZE_LIMIT" }
            selected[relative] = bytes
        }
        require(selected.containsKey("SKILL.md")) { "SKILL_MD_MISSING" }
        return packageResult(selected, source = url.trim(), buddyId = buddyId)
    }

    fun previewUrl(url: String): SkillPackageImportResult = importFromUrl(url)

    private fun packageResult(
        selected: Map<String, ByteArray>,
        source: String?,
        buddyId: String?,
    ): SkillPackageImportResult {
        val markdownBytes = requireNotNull(selected["SKILL.md"]) { "SKILL_MD_MISSING" }
        val markdown = decodeUtf8(markdownBytes)
        val manifest = SkillManifestParser.parse(markdown)
        val canonicalFiles = linkedMapOf<String, ByteArray>()
        for ((rawPath, bytes) in selected) {
            val path = SkillPathPolicy.normalizeRelativePath(rawPath)
            require(bytes.size.toLong() <= limits.maxFileBytes) { "SKILL_FILE_SIZE_LIMIT" }
            canonicalFiles[path] = bytes.copyOf()
        }
        require(canonicalFiles.size <= limits.maxEntries) { "SKILL_ENTRY_LIMIT" }
        return SkillPackageImportResult(
            slug = SkillNamePolicy.normalize(manifest.name),
            name = manifest.name,
            description = manifest.description,
            skillMarkdown = markdown,
            files = canonicalFiles,
            source = source,
            buddyId = normalizeBuddyId(buddyId),
        )
    }

    private fun normalizeBuddyId(value: String?): String? = value?.trim()?.also {
        require(it.isNotEmpty() && it.length <= 128 && it.none(Char::isISOControl)) { "SKILL_BUDDY_ID_INVALID" }
    }

    private fun fetchFile(source: GitHubSkillSource, entry: RemoteTreeEntry): ByteArray {
        val rawBase = URI(endpoints.rawBase.trimEnd('/'))
        val pathSegments = listOf(source.owner, source.repo) + source.ref.split('/') + entry.path.split('/')
        val uri = appendPath(rawBase, pathSegments)
        return fetcher.get(uri, limits.maxFileBytes)
    }

    private fun resolveTree(source: GitHubSkillSource): Triple<String, String, List<RemoteTreeEntry>> {
        var lastError: Exception? = null
        val candidates = if (source.bareRepository) {
            listOf(defaultBranch(source) to "")
        } else {
            source.refCandidates.indices.reversed().map { index -> source.refCandidates[index] to source.pathCandidates[index] }
        }
        for ((ref, requestedPath) in candidates) {
            val apiBase = URI(endpoints.apiBase.trimEnd('/'))
            val treeUri = appendPath(apiBase, listOf("repos", source.owner, source.repo, "git", "trees", ref))
                .let { URI(it.toString() + "?recursive=1") }
            val response = try {
                fetcher.get(treeUri, limits.maxRemoteIndexBytes)
            } catch (error: Exception) {
                lastError = error
                continue
            }
            val tree = parseTree(response)
            val hasCandidate = if (source.isRawSkill) tree.any { it.path == requestedPath && it.type == "blob" }
            else tree.any { it.type == "blob" && it.path.substringAfterLast('/') == "SKILL.md" &&
                (requestedPath.isEmpty() || it.path == requestedPath || it.path.startsWith("$requestedPath/")) }
            if (hasCandidate) return Triple(ref, requestedPath, tree)
        }
        throw IllegalArgumentException(lastError?.message ?: "SKILL_REMOTE_TREE_NOT_FOUND")
    }

    private fun parseTree(bytes: ByteArray): List<RemoteTreeEntry> {
        require(bytes.size.toLong() <= limits.maxRemoteIndexBytes) { "SKILL_REMOTE_INDEX_LIMIT" }
        val root = Json.parseToJsonElement(decodeUtf8(bytes)).jsonObject
        val treeSha = root["sha"]?.jsonPrimitive?.content.orEmpty()
        require(treeSha.matches(GIT_SHA)) { "SKILL_REMOTE_TREE_INVALID" }
        require(root["truncated"]?.jsonPrimitive?.content == "false") { "SKILL_REMOTE_TREE_TRUNCATED" }
        val rows = root["tree"]?.jsonArray ?: throw IllegalArgumentException("SKILL_REMOTE_TREE_INVALID")
        require(rows.size <= limits.maxRemoteTreeEntries) { "SKILL_ENTRY_LIMIT" }
        val entries = rows.map { value ->
            val row = value.jsonObject
            val path = normalizeArchivePath(row["path"]?.jsonPrimitive?.content.orEmpty())
            val type = row["type"]?.jsonPrimitive?.content.orEmpty()
            val mode = row["mode"]?.jsonPrimitive?.content.orEmpty()
            val sha = row["sha"]?.jsonPrimitive?.content.orEmpty()
            val size = row["size"]?.jsonPrimitive?.longOrNull
            require(type in setOf("blob", "tree", "commit")) { "SKILL_REMOTE_TREE_INVALID" }
            require(sha.matches(GIT_SHA)) { "SKILL_REMOTE_TREE_INVALID" }
            require(mode in setOf("040000", "100644", "100755", "120000", "160000")) { "SKILL_REMOTE_TREE_INVALID" }
            require((mode == "040000" && type == "tree") || (mode == "160000" && type == "commit") ||
                (mode in setOf("100644", "100755", "120000") && type == "blob")) { "SKILL_REMOTE_TREE_INVALID" }
            if (type == "blob") require(size != null && size >= 0) { "SKILL_REMOTE_TREE_INVALID" }
            RemoteTreeEntry(path, type, mode, sha, size)
        }
        require(entries.map { it.path }.distinct().size == entries.size) { "SKILL_REMOTE_TREE_DUPLICATE" }
        verifyTreeHashes(treeSha, entries)
        return entries
    }

    private fun verifyTreeHashes(rootSha: String, entries: List<RemoteTreeEntry>) {
        val directories = entries.filter { it.type == "tree" }.associateBy { it.path }
        val childrenByParent = entries.groupBy { it.path.substringBeforeLast('/', "") }
        for (entry in entries) {
            val parent = entry.path.substringBeforeLast('/', "")
            require(parent.isEmpty() || directories.containsKey(parent)) { "SKILL_REMOTE_TREE_INVALID" }
        }
        for (treePath in (directories.keys + "").sortedByDescending { it.count { char -> char == '/' } }) {
            val children = childrenByParent[treePath].orEmpty()
            val body = ByteArrayOutputStream()
            val ordered = children.sortedWith { left, right -> compareTreeEntryOrder(left, right) }
            for (entry in ordered) {
                val name = entry.path.substringAfterLast('/')
                // The REST API pads directory modes to six digits. Git objects use plain octal.
                body.write(entry.mode.trimStart('0').toByteArray(StandardCharsets.US_ASCII))
                body.write(' '.code)
                body.write(name.toByteArray(StandardCharsets.UTF_8))
                body.write(0)
                body.write(hexToBytes(entry.sha))
            }
            val expected = if (treePath.isEmpty()) rootSha else requireNotNull(directories[treePath]).sha
            require(gitObjectSha("tree", body.toByteArray()).equals(expected, ignoreCase = true)) {
                "SKILL_REMOTE_TREE_SHA_MISMATCH"
            }
        }
    }

    private fun compareTreeEntryOrder(left: RemoteTreeEntry, right: RemoteTreeEntry): Int {
        fun key(entry: RemoteTreeEntry): ByteArray {
            val name = entry.path.substringAfterLast('/').toByteArray(StandardCharsets.UTF_8)
            return name + byteArrayOf(if (entry.type == "tree") '/'.code.toByte() else 0)
        }
        val a = key(left)
        val b = key(right)
        for (index in 0 until minOf(a.size, b.size)) {
            val difference = (a[index].toInt() and 0xff) - (b[index].toInt() and 0xff)
            if (difference != 0) return difference
        }
        return a.size - b.size
    }

    private fun gitObjectSha(type: String, content: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-1")
        digest.update("$type ${content.size}\u0000".toByteArray(StandardCharsets.US_ASCII))
        digest.update(content)
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun hexToBytes(raw: String): ByteArray {
        require(raw.length == 40 && raw.all { it.digitToIntOrNull(16) != null }) { "SKILL_REMOTE_TREE_INVALID" }
        return ByteArray(20) { index -> raw.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
    }

    private fun defaultBranch(source: GitHubSkillSource): String {
        val apiBase = URI(endpoints.apiBase.trimEnd('/'))
        val response = fetcher.get(appendPath(apiBase, listOf("repos", source.owner, source.repo)), limits.maxRemoteIndexBytes)
        val branch = Json.parseToJsonElement(decodeUtf8(response)).jsonObject["default_branch"]?.jsonPrimitive?.content.orEmpty()
        require(branch.isNotBlank() && branch.length <= 256 && branch.none(Char::isISOControl)) { "SKILL_REMOTE_DEFAULT_BRANCH_INVALID" }
        return branch
    }

    private fun gitBlobSha(bytes: ByteArray): String {
        return gitObjectSha("blob", bytes)
    }

    private fun parseGitHubSource(raw: String): GitHubSkillSource {
        val uri = URI(raw.trim())
        require(uri.scheme == "https" && uri.userInfo == null && uri.query == null && uri.fragment == null) {
            "SKILL_REMOTE_URL_INVALID"
        }
        val segments = uri.path.split('/').filter { it.isNotEmpty() }.map { decodePathSegment(it) }
        val host = uri.host?.lowercase(Locale.ROOT).orEmpty()
        val isRawHost = host == "raw.githubusercontent.com"
        require(host == "github.com" || isRawHost) { "SKILL_REMOTE_HOST_REJECTED" }
        require(segments.size >= 2) { "SKILL_REMOTE_URL_INVALID" }
        val owner = segments[0]
        val repo = segments[1].removeSuffix(".git")
        require(owner.matches(REPO_COMPONENT) && repo.matches(REPO_COMPONENT)) { "SKILL_REMOTE_URL_INVALID" }
        if (!isRawHost && segments.size == 2) {
            return GitHubSkillSource(owner, repo, "", "", false, emptyList(), emptyList(), bareRepository = true)
        }
        require(segments.size >= 4) { "SKILL_REMOTE_URL_INVALID" }
        val kind: String
        val afterMarker: List<String>
        if (isRawHost) {
            kind = "raw"
            afterMarker = segments.drop(2)
        } else {
            kind = segments[2]
            require(kind in setOf("tree", "blob", "raw")) { "SKILL_REMOTE_URL_INVALID" }
            afterMarker = segments.drop(3)
        }
        require(afterMarker.isNotEmpty()) { "SKILL_REMOTE_URL_INVALID" }
        val isRawSkill = kind != "tree"
        if (isRawSkill) require(afterMarker.last() == "SKILL.md") { "SKILL_REMOTE_FILE_REQUIRED" }
        val refCandidates = mutableListOf<String>()
        val pathCandidates = mutableListOf<String>()
        for (split in afterMarker.size downTo 1) {
            val ref = afterMarker.take(split).joinToString("/")
            if (ref.length > 256 || ref.any(Char::isISOControl)) continue
            refCandidates += ref
            pathCandidates += afterMarker.drop(split).joinToString("/")
        }
        require(refCandidates.isNotEmpty()) { "SKILL_REMOTE_URL_INVALID" }
        val firstPath = pathCandidates.last()
        if (isRawSkill) require(firstPath.isNotEmpty() && normalizeArchivePath(firstPath) == firstPath) { "SKILL_REMOTE_URL_INVALID" }
        if (firstPath.isNotEmpty()) normalizeArchivePath(firstPath)
        return GitHubSkillSource(owner, repo, refCandidates.last(), firstPath, isRawSkill, refCandidates, pathCandidates)
    }

    private fun appendPath(base: URI, parts: List<String>): URI {
        val suffix = parts.joinToString("/") { encodePathSegment(it) }
        return URI(base.toString().trimEnd('/') + "/" + suffix)
    }

    private fun decodePathSegment(value: String): String = URLDecoder.decode(value.replace("+", "%2B"), "UTF-8")

    private fun encodePathSegment(value: String): String = buildString {
        for (byte in value.toByteArray(StandardCharsets.UTF_8)) {
            val number = byte.toInt() and 0xff
            if (number in 'a'.code..'z'.code || number in 'A'.code..'Z'.code || number in '0'.code..'9'.code || number in listOf('-'.code, '_'.code, '.'.code, '~'.code)) {
                append(number.toChar())
            } else {
                append('%').append(number.toString(16).uppercase(Locale.ROOT).padStart(2, '0'))
            }
        }
    }

    private data class GitHubSkillSource(
        val owner: String,
        val repo: String,
        val ref: String,
        val requestedPath: String,
        val isRawSkill: Boolean,
        val refCandidates: List<String>,
        val pathCandidates: List<String>,
        val bareRepository: Boolean = false,
    )

    private data class RemoteTreeEntry(
        val path: String,
        val type: String,
        val mode: String,
        val sha: String,
        val size: Long?,
    )

    private fun readBounded(input: InputStream, maxBytes: Long): ByteArray {
        val output = ByteArrayOutputStream(minOf(maxBytes, 64 * 1024).toInt())
        val buffer = ByteArray(16 * 1024)
        var total = 0L
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            require(total <= maxBytes) { "SKILL_INPUT_SIZE_LIMIT" }
            output.write(buffer, 0, count)
        }
        return output.toByteArray()
    }

    private fun decodeUtf8(bytes: ByteArray): String = try {
        StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(bytes)).toString()
    } catch (error: CharacterCodingException) {
        throw IllegalArgumentException("SKILL_UTF8_INVALID", error)
    }

    private fun readZipEntry(zip: ZipFile, entry: java.util.zip.ZipEntry, maxBytes: Long): ByteArray {
        val output = ByteArrayOutputStream(minOf(entry.size, 64 * 1024L).toInt())
        val crc = CRC32()
        var total = 0L
        try {
            zip.getInputStream(entry).use { input ->
                val buffer = ByteArray(16 * 1024)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    require(total <= maxBytes) { "SKILL_FILE_SIZE_LIMIT" }
                    output.write(buffer, 0, count)
                    crc.update(buffer, 0, count)
                }
            }
        } catch (error: java.util.zip.ZipException) {
            throw IllegalArgumentException("SKILL_ARCHIVE_CRC_INVALID", error)
        }
        require(total == entry.size && crc.value == entry.crc) { "SKILL_ARCHIVE_CRC_INVALID" }
        return output.toByteArray()
    }

    private fun normalizeArchivePath(raw: String, directory: Boolean = false): String {
        require(raw.isNotBlank() && raw.length <= 512 && '\u0000' !in raw && '\\' !in raw) { "SKILL_ARCHIVE_PATH_INVALID" }
        val value = if (directory || raw.endsWith('/')) raw.trimEnd('/') else raw
        require(value.isNotEmpty() && !value.startsWith('/') && !Regex("^[A-Za-z]:").containsMatchIn(value)) { "SKILL_ARCHIVE_PATH_INVALID" }
        val segments = value.split('/')
        require(segments.none { it.isEmpty() || it == "." || it == ".." }) { "SKILL_ARCHIVE_PATH_INVALID" }
        return segments.joinToString("/")
    }

    private fun validateArchivePathCollisions(
        path: String,
        directory: Boolean,
        validatedPaths: MutableSet<String>,
        filePaths: MutableSet<String>,
        directoryPaths: MutableSet<String>,
    ) {
        val folded = path.lowercase(Locale.ROOT)
        require(validatedPaths.add(folded)) { "SKILL_ARCHIVE_DUPLICATE_PATH" }
        if (directory) {
            require(folded !in filePaths) { "SKILL_ARCHIVE_PATH_COLLISION" }
            directoryPaths += folded
        } else {
            require(folded !in directoryPaths && filePaths.none { it.startsWith("$folded/") }) {
                "SKILL_ARCHIVE_PATH_COLLISION"
            }
        }
        var parent = folded.substringBeforeLast('/', "")
        while (parent.isNotEmpty()) {
            require(parent !in filePaths) { "SKILL_ARCHIVE_PATH_COLLISION" }
            parent = parent.substringBeforeLast('/', "")
        }
        filePaths += folded
    }

    private fun inspectCentralDirectory(bytes: ByteArray): List<CentralEntry> {
        val minimum = maxOf(0, bytes.size - 65_557)
        var eocd = -1
        for (index in bytes.size - 22 downTo minimum) {
            if (u32(bytes, index) == EOCD_SIGNATURE) { eocd = index; break }
        }
        require(eocd >= 0) { "SKILL_ARCHIVE_INVALID" }
        val disk = u16(bytes, eocd + 4)
        val centralDisk = u16(bytes, eocd + 6)
        val diskCount = u16(bytes, eocd + 8)
        val entryCount = u16(bytes, eocd + 10)
        val centralSize = u32(bytes, eocd + 12)
        val centralOffset = u32(bytes, eocd + 16)
        val commentLength = u16(bytes, eocd + 20)
        require(disk == 0 && centralDisk == 0 && diskCount == entryCount && entryCount in 1..limits.maxArchiveEntries) { "SKILL_ENTRY_LIMIT" }
        require(entryCount != 0xffff && centralSize != UINT_MAX && centralOffset != UINT_MAX) { "SKILL_ARCHIVE_ZIP64_REJECTED" }
        require(eocd + 22 + commentLength == bytes.size && centralOffset + centralSize == eocd.toLong()) { "SKILL_ARCHIVE_INVALID" }
        val entries = ArrayList<CentralEntry>(entryCount)
        var cursor = centralOffset.toInt()
        repeat(entryCount) {
            require(cursor + 46 <= bytes.size && u32(bytes, cursor) == CENTRAL_SIGNATURE) { "SKILL_ARCHIVE_INVALID" }
            val madeBy = u16(bytes, cursor + 4) ushr 8
            val flags = u16(bytes, cursor + 8)
            val method = u16(bytes, cursor + 10)
            val nameLength = u16(bytes, cursor + 28)
            val extraLength = u16(bytes, cursor + 30)
            val commentSize = u16(bytes, cursor + 32)
            val externalAttributes = u32(bytes, cursor + 38)
            require(flags and 1 == 0 && method in setOf(0, 8)) { "SKILL_ARCHIVE_METHOD_REJECTED" }
            val afterName = cursor + 46 + nameLength
            val next = afterName + extraLength + commentSize
            require(next <= bytes.size) { "SKILL_ARCHIVE_INVALID" }
            val charset = if (flags and (1 shl 11) != 0) StandardCharsets.UTF_8 else Charset.forName("CP437")
            val name = charset.newDecoder().onMalformedInput(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes, cursor + 46, nameLength)).toString()
            val unixMode = ((externalAttributes ushr 16) and 0xffff).toInt()
            val modeType = unixMode and 0xf000
            val isLink = madeBy == 3 && modeType == 0xa000
            val isSpecial = madeBy == 3 && modeType != 0 && modeType !in setOf(0x8000, 0x4000, 0xa000)
            entries += CentralEntry(name, isLink, isSpecial)
            cursor = next
        }
        require(cursor.toLong() == centralOffset + centralSize) { "SKILL_ARCHIVE_INVALID" }
        return entries
    }

    private fun u16(bytes: ByteArray, offset: Int): Int {
        require(offset >= 0 && offset + 2 <= bytes.size) { "SKILL_ARCHIVE_INVALID" }
        return (bytes[offset].toInt() and 0xff) or ((bytes[offset + 1].toInt() and 0xff) shl 8)
    }

    private fun u32(bytes: ByteArray, offset: Int): Long {
        require(offset >= 0 && offset + 4 <= bytes.size) { "SKILL_ARCHIVE_INVALID" }
        return (bytes[offset].toLong() and 0xff) or
            ((bytes[offset + 1].toLong() and 0xff) shl 8) or
            ((bytes[offset + 2].toLong() and 0xff) shl 16) or
            ((bytes[offset + 3].toLong() and 0xff) shl 24)
    }

    private data class CentralEntry(val name: String, val isLink: Boolean, val isSpecial: Boolean)

    private companion object {
        private const val EOCD_SIGNATURE = 0x06054b50L
        private const val CENTRAL_SIGNATURE = 0x02014b50L
        private const val UINT_MAX = 0xffff_ffffL
        private val REPO_COMPONENT = Regex("^[A-Za-z0-9_.-]{1,100}$")
        private val GIT_SHA = Regex("(?i)^[0-9a-f]{40}$")

        fun fetchRemote(uri: URI, maxBytes: Long): ByteArray {
            require(uri.scheme == "https" || isLoopbackHttp(uri)) { "SKILL_REMOTE_SCHEME_REJECTED" }
            require(uri.userInfo == null) { "SKILL_REMOTE_URL_INVALID" }
            val connection = uri.toURL().openConnection() as? HttpURLConnection ?: error("SKILL_REMOTE_HTTP_REQUIRED")
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 8_000
            connection.readTimeout = 12_000
            connection.requestMethod = "GET"
            connection.setRequestProperty("Accept", "application/vnd.github+json, application/json, text/plain, */*")
            connection.setRequestProperty("User-Agent", "Skill-Package-Importer")
            try {
                connection.connect()
                require(connection.responseCode == HttpURLConnection.HTTP_OK) { "SKILL_REMOTE_HTTP_${connection.responseCode}" }
                val size = connection.contentLengthLong
                require(size < 0 || size <= maxBytes) { "SKILL_REMOTE_SIZE_LIMIT" }
                return connection.inputStream.use { readStreamBounded(it, maxBytes) }
            } finally {
                connection.disconnect()
            }
        }

        private fun readStreamBounded(input: InputStream, maxBytes: Long): ByteArray {
            val output = ByteArrayOutputStream(minOf(maxBytes, 64 * 1024).toInt())
            val buffer = ByteArray(16 * 1024)
            var total = 0L
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                total += count
                require(total <= maxBytes) { "SKILL_REMOTE_SIZE_LIMIT" }
                output.write(buffer, 0, count)
            }
            return output.toByteArray()
        }

        private fun isLoopbackHttp(uri: URI): Boolean {
            val host = uri.host?.lowercase(Locale.ROOT).orEmpty()
            return uri.scheme == "http" && host in setOf("localhost", "127.0.0.1", "::1", "[::1]")
        }
    }

}
