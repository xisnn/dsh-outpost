package com.dshpocket.agent.core

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.Paths
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermission
import java.nio.file.SimpleFileVisitor
import java.nio.file.FileVisitResult
import java.nio.file.attribute.BasicFileAttributes
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.zip.ZipFile
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/** Metadata for an optional Linux user-space package. The base APK contains no package bytes. */
data class SandboxPackManifest(
    val id: String,
    val version: String,
    val abi: String,
    val sha256: String,
    val sizeBytes: Long,
    val downloadUrl: String? = null,
    val entrypoint: String = "/usr/bin/proot",
    val rootfs: String = "rootfs",
) {
    init {
        require(id.matches(Regex("[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}"))) { "invalid pack id" }
        require(version.isNotBlank() && version.length <= 64 && version.none(Char::isISOControl)) { "invalid pack version" }
        require(abi in SandboxPackPolicy.SUPPORTED_ABIS) { "unsupported ABI" }
        require(sha256.matches(Regex("(?i)[0-9a-f]{64}"))) { "invalid SHA-256" }
        require(sizeBytes in 1..SandboxPackPolicy.MAX_PACK_BYTES) { "invalid pack size" }
        require(entrypoint.startsWith("/") && !entrypoint.contains("..") && entrypoint.none(Char::isISOControl)) { "invalid entrypoint" }
        require(rootfs.matches(Regex("[A-Za-z0-9._/-]{1,160}")) && !rootfs.startsWith("/") && !rootfs.contains("..")) { "invalid rootfs" }
        if (downloadUrl != null) {
            val uri = URI(downloadUrl)
            require(uri.scheme in setOf("http", "https") && !uri.host.isNullOrBlank() && uri.userInfo == null) {
                "invalid downloadUrl"
            }
        }
    }

    fun toJsonString(): String = buildString {
        append('{')
        append("\"id\":").append(jsonQuote(id))
        append(",\"version\":").append(jsonQuote(version))
        append(",\"abi\":").append(jsonQuote(abi))
        append(",\"sha256\":").append(jsonQuote(sha256.lowercase(Locale.ROOT)))
        append(",\"sizeBytes\":").append(sizeBytes)
        if (downloadUrl != null) append(",\"downloadUrl\":").append(jsonQuote(downloadUrl))
        append(",\"entrypoint\":").append(jsonQuote(entrypoint))
        append(",\"rootfs\":").append(jsonQuote(rootfs))
        append('}')
    }

    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        fun parse(raw: String): SandboxPackManifest {
            require(raw.length <= 65_536) { "manifest too large" }
            val obj = json.parseToJsonElement(raw).jsonObject
            return fromJsonObject(obj)
        }

        fun parseCatalog(raw: String): List<SandboxPackManifest> {
            require(raw.length <= 131_072) { "manifest catalog too large" }
            val root = json.parseToJsonElement(raw)
            return when (root) {
                is JsonArray -> root.map { fromJsonObject(it.jsonObject) }
                is JsonObject -> {
                    val packs = root["packs"] ?: root["manifests"]
                    if (packs != null) packs.jsonArray.map { fromJsonObject(it.jsonObject) }
                    else listOf(fromJsonObject(root))
                }
                else -> throw IllegalArgumentException("invalid manifest catalog")
            }
        }

        private fun fromJsonObject(obj: JsonObject): SandboxPackManifest {
            fun str(key: String) = obj[key]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val id = str("id")
            val version = str("version")
            val abi = str("abi")
            val sha256 = str("sha256")
            val sizeBytes = obj["sizeBytes"]?.jsonPrimitive?.longOrNull ?: throw IllegalArgumentException("sizeBytes required")
            val downloadUrl = str("downloadUrl").takeIf { it.isNotEmpty() }
            val entrypoint = str("entrypoint").ifEmpty { "/usr/bin/proot" }
            val rootfs = str("rootfs").ifEmpty { "rootfs" }
            return SandboxPackManifest(id, version, abi, sha256, sizeBytes, downloadUrl, entrypoint, rootfs)
        }
    }
}

data class SandboxPackStatus(
    val installed: Boolean,
    val id: String? = null,
    val version: String? = null,
    val abi: String,
    val usedBytes: Long = 0L,
    val root: String? = null,
) {
    val code: String get() = if (installed) SandboxPackPolicy.SANDBOX_READY else SandboxPackPolicy.SANDBOX_NOT_INSTALLED
}

/** Standard PRoot + Alpine minirootfs launch descriptor (mounts, env, cwd and tmpdir). */
data class SandboxLaunchSpec(
    val argv: List<String>,
    val env: Map<String, String>,
    val mounts: List<String>,
    val workDir: String,
    val tmpDir: Path,
    val rootfsDir: Path,
    val networkAllowed: Boolean,
    val readOnlyGuest: Boolean = false,
)

data class SandboxSkillMount(val slug: String, val files: Map<String, ByteArray>)

/** Pure validation and launch policy shared by the JVM and Android adapters. */
object SandboxPackPolicy {
    const val ISOLATION_UNAVAILABLE = "SANDBOX_ISOLATION_UNAVAILABLE"
    val SUPPORTED_ABIS: Set<String> = setOf("arm64-v8a", "x86_64")
    val TIMEOUT_PROFILES_MS: Map<String, Long> = mapOf(
        "short" to 30_000L,
        "standard" to 120_000L,
        "long" to 600_000L,
    )
    const val MAX_PACK_BYTES: Long = 768L * 1024L * 1024L
    const val MAX_EXEC_TIMEOUT_MS: Long = 600_000L
    const val MAX_OUTPUT_BYTES: Int = 256 * 1024

    const val SANDBOX_READY = "SANDBOX_READY"
    const val SANDBOX_NOT_INSTALLED = "SANDBOX_NOT_INSTALLED"
    const val SOUL_PATH_DENIED = "SOUL_PATH_DENIED"
    const val SANDBOX_POLICY_DENIED = "SANDBOX_POLICY_DENIED"
    const val SANDBOX_NETWORK_DENIED = "SANDBOX_NETWORK_DENIED"
    const val UNATTENDED_NETWORK_DENIED = "UNATTENDED_NETWORK_DENIED"
    const val SANDBOX_TIMEOUT = "SANDBOX_TIMEOUT"
    const val RUREA_PAUSED = "RUREA_PAUSED"

    private val SOUL_COMMAND_PATTERN = Regex(
        """(?i)(?:^|[\s/'":;=(\[\{`])(?:soul\.md|soul\*|persona[/\\]soul)""",
    )
    private val PRIVATE_PATH_PATTERN = Regex(
        """(?i)(?:^|[\s/'":;=(\[\{`])(?:shared_prefs|keystore|keychain|no_backup|databases|sandbox-packs|generated-files\.json|agent-runs|agent-threads|files[/\\]persona)(?:$|[\s/'":;)\]\}`])""",
    )
    private val TRAVERSAL_OR_SYS_PATTERN = Regex(
        """(?:^|[\s/'":;=(\[\{`])(?:\.\.(?:$|[/\\\s'":;)\]\}`])|/data/data\b|/data/user\b|/proc(?:\b|/)|/sys(?:\b|/)|/dev/(?!null(?:$|[\s'":;)\]\}`>&|]))|(?:/dev)(?:$|[\s'":;)\]\}`]))""",
    )
    private val PRIVILEGE_CMD_PATTERN = Regex(
        """(?i)(?:^|[\s;&|(`])(su|sudo|doas|pkexec|mount|umount|chroot|pivot_root|unshare|nsenter|setcap|insmod|modprobe|rmmod|sysctl)(?:$|[\s;&|)`])""",
    )
    private val NETWORK_CMD_PATTERN = Regex(
        """(?i)(?:(?:^|[\s;&|(`])(?:curl|wget|nc|netcat|ncat|ssh|scp|sftp|socat|ping|ping6|telnet|ftp|tftp|nslookup|dig|host|whois|rsync)(?:$|[\s;&|)`])|/dev/(?:tcp|udp)/|\b(?:apk\s+add|pip3?\s+install|npm\s+install|urllib\.request|http\.client|socket\.create_connection)\b)""",
    )

    fun timeoutLimitMs(profile: String?): Long = TIMEOUT_PROFILES_MS[profile?.trim()?.lowercase(Locale.ROOT)] ?: 120_000L

    fun resolveManifest(manifests: Iterable<SandboxPackManifest>, abi: String): SandboxPackManifest? =
        manifests.firstOrNull { it.abi == abi }

    fun requireSupportedAbi(abi: String): String = abi.trim().also { require(it in SUPPORTED_ABIS) { "unsupported ABI: $it" } }

    /** A guest may edit its root. Only the workspace persists between invocations. */
    fun privateRoot(install: Path, pack: SandboxPackManifest, target: Path): Path {
        val source = install.resolve(pack.rootfs).normalize()
        val copy = target.resolve(pack.rootfs).normalize()
        require(copy.startsWith(target) && source.startsWith(install) && !Files.isSymbolicLink(source))
        Files.walk(source).use { entries -> entries.forEach { path ->
            val dest = copy.resolve(source.relativize(path))
            when {
                Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS) -> Files.createDirectories(dest)
                Files.isSymbolicLink(path) -> Files.createSymbolicLink(dest, Files.readSymbolicLink(path))
                Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) -> {
                    Files.copy(path, dest, LinkOption.NOFOLLOW_LINKS)
                    if (Files.isExecutable(path)) check(dest.toFile().setExecutable(true, true))
                }
                else -> error(ISOLATION_UNAVAILABLE)
            }
        } }
        return target
    }

    fun removeTree(path: Path): Long {
        var bytes = 0L
        if (Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) {
            val dir = path.toFile()
            if (!dir.canRead()) check(dir.setReadable(true, true))
            if (!dir.canWrite()) check(dir.setWritable(true, true))
            if (!dir.canExecute()) check(dir.setExecutable(true, true))
            Files.newDirectoryStream(path).use { entries -> entries.forEach { bytes += removeTree(it) } }
        } else if (Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) {
            bytes = Files.size(path)
        }
        Files.deleteIfExists(path)
        return bytes
    }

    fun checkArchivePath(name: String, isDirectory: Boolean = false): String {
        require(name.isNotBlank() && name.length <= 512 && !name.contains('\u0000')) { "invalid archive path" }
        val raw = name.replace('\\', '/')
        val normalized = if (isDirectory || raw.endsWith('/')) raw.trimEnd('/') else raw
        require(normalized.isNotBlank()) { "invalid archive path" }
        require(!normalized.startsWith("/") && !Regex("^[A-Za-z]:").containsMatchIn(normalized)) { "Zip-Slip path" }
        val parts = normalized.split('/')
        require(parts.none { it.isEmpty() || it == "." || it == ".." }) { "Zip-Slip path" }
        return parts.joinToString("/")
    }

    fun checkWorkspacePath(path: String): String {
        if (SoulPersonaPolicy.reserved(path) || referencesSoul(path)) throw IllegalArgumentException(SOUL_PATH_DENIED)
        val normalized = path.replace('\\', '/')
        require(normalized.isNotBlank() && !normalized.contains('\u0000') && !normalized.startsWith("/") && !Regex("^[A-Za-z]:").containsMatchIn(normalized)) {
            SANDBOX_POLICY_DENIED
        }
        val parts = normalized.split('/')
        require(parts.none { it.isEmpty() || it == "." || it == ".." }) { SANDBOX_POLICY_DENIED }
        val forbidden = setOf("shared_prefs", "keystore", "keychain", "no_backup", "databases", "data", "persona", "sandbox-packs")
        require(parts.none { it.lowercase(Locale.ROOT) in forbidden }) { SANDBOX_POLICY_DENIED }
        return parts.joinToString("/")
    }

    fun referencesSoul(command: String): Boolean =
        SoulPersonaPolicy.reserved(command) || SOUL_COMMAND_PATTERN.containsMatchIn(command)

    fun attemptsNetwork(command: String): Boolean = NETWORK_CMD_PATTERN.containsMatchIn(command)

    fun validateCommand(command: String, networkAllowed: Boolean, unattended: Boolean): String? {
        val trimmed = command.trim()
        if (trimmed.isEmpty() || trimmed.length > 16_384 || trimmed.contains('\u0000')) return SANDBOX_POLICY_DENIED
        if (referencesSoul(trimmed)) return SOUL_PATH_DENIED
        if (PRIVATE_PATH_PATTERN.containsMatchIn(trimmed)) return SANDBOX_POLICY_DENIED
        if (TRAVERSAL_OR_SYS_PATTERN.containsMatchIn(trimmed)) return SANDBOX_POLICY_DENIED
        if (PRIVILEGE_CMD_PATTERN.containsMatchIn(trimmed)) return SANDBOX_POLICY_DENIED
        if (unattended && networkAllowed) return UNATTENDED_NETWORK_DENIED
        if (networkAllowed || attemptsNetwork(trimmed)) return SANDBOX_NETWORK_DENIED
        return null
    }

    fun launchSpec(
        manifest: SandboxPackManifest,
        root: Path,
        workspace: Path,
        command: List<String>,
        networkAllowed: Boolean,
        tempDir: Path = root.resolve("tmp"),
        readOnlyGuest: Boolean = false,
    ): SandboxLaunchSpec {
        require(!networkAllowed) { SANDBOX_NETWORK_DENIED }
        require(command.isNotEmpty()) { "empty sandbox command" }
        require(Files.isDirectory(root) && Files.isDirectory(workspace)) { SANDBOX_POLICY_DENIED }
        val rootfs = root.resolve(manifest.rootfs).normalize()
        require(rootfs.startsWith(root) && Files.isDirectory(rootfs)) { SANDBOX_POLICY_DENIED }
        Files.createDirectories(tempDir)
        val mounts = mutableListOf(
            "$workspace:/workspace",
            "$tempDir:/tmp",
        )
        for (name in listOf("null", "zero", "random", "urandom", "tty", "ptmx", "pts")) {
            val device = "/dev/$name"
            if (Files.exists(Paths.get(device))) mounts += "$device:$device"
        }
        val args = mutableListOf("--kill-on-exit", "-r", rootfs.toString(), "-w", "/workspace")
        mounts.forEach { args += listOf("-b", it) }
        args += command
        val env = mapOf(
            "PATH" to "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "HOME" to "/workspace", "TMPDIR" to "/tmp", "LANG" to "C.UTF-8", "TZ" to "UTC",
            "PROOT_TMP_DIR" to tempDir.toString(),
        )
        return SandboxLaunchSpec(args, env, mounts, "/workspace", tempDir, rootfs, networkAllowed, readOnlyGuest)
    }

    /** Copies visible skill packages into the per-run guest before it is sealed. */
    fun snapshotSkills(rootfs: Path, mounts: List<SandboxSkillMount>): Boolean {
        if (mounts.isEmpty()) return false
        require(mounts.size <= MAX_MOUNTED_SKILLS) { SANDBOX_POLICY_DENIED }
        require(Files.isDirectory(rootfs, LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(rootfs)) { SANDBOX_POLICY_DENIED }
        val targetRoot = rootfs.resolve("skills")
        if (Files.exists(targetRoot, LinkOption.NOFOLLOW_LINKS)) {
            require(Files.isDirectory(targetRoot, LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(targetRoot)) { SANDBOX_POLICY_DENIED }
            Files.newDirectoryStream(targetRoot).use { require(!it.iterator().hasNext()) { SANDBOX_POLICY_DENIED } }
        } else {
            Files.createDirectory(targetRoot)
        }

        val seen = HashSet<String>()
        var totalBytes = 0L
        var fileCount = 0
        for (mount in mounts) {
            val slug = SkillNamePolicy.normalize(mount.slug)
            require(slug == mount.slug && seen.add(slug)) { SANDBOX_POLICY_DENIED }
            require(mount.files.containsKey("SKILL.md") && mount.files.size in 1..MAX_FILES_PER_SKILL) { SANDBOX_POLICY_DENIED }
            val frontmatter = decodeSkillMarkdown(mount.files.getValue("SKILL.md"))
            require(SkillManifestParser.parse(frontmatter).name == slug) { SANDBOX_POLICY_DENIED }
            val destination = targetRoot.resolve(slug)
            Files.createDirectory(destination)
            val seenPaths = HashSet<String>()
            for ((rawPath, content) in mount.files.toSortedMap()) {
                val relative = SkillPathPolicy.normalizeRelativePath(rawPath)
                require(seenPaths.add(relative.lowercase(Locale.ROOT))) { SANDBOX_POLICY_DENIED }
                require(content.size.toLong() <= MAX_MOUNTED_SKILL_FILE_BYTES) { SANDBOX_POLICY_DENIED }
                totalBytes += content.size
                fileCount += 1
                require(totalBytes <= MAX_MOUNTED_SKILL_BYTES && fileCount <= MAX_MOUNTED_SKILL_FILES) { SANDBOX_POLICY_DENIED }
                val output = destination.resolve(relative)
                Files.createDirectories(output.parent)
                Files.write(output, content.copyOf())
                if (relative.startsWith("scripts/")) check(output.toFile().setExecutable(true, true))
            }
        }
        return true
    }

    /** Removes write permission from the complete private root without following links. */
    fun sealGuestReadOnly(rootfs: Path) {
        require(rootfs.isAbsolute && rootfs.normalize() == rootfs &&
            Files.isDirectory(rootfs, LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(rootfs)) { SANDBOX_POLICY_DENIED }
        Files.walkFileTree(rootfs, object : SimpleFileVisitor<Path>() {
            override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
                if (Files.isSymbolicLink(file)) return FileVisitResult.CONTINUE
                require(attrs.isRegularFile || attrs.isDirectory) { SANDBOX_POLICY_DENIED }
                makeReadOnly(file)
                return FileVisitResult.CONTINUE
            }

            override fun postVisitDirectory(dir: Path, error: java.io.IOException?): FileVisitResult {
                if (error != null) throw error
                require(!Files.isSymbolicLink(dir)) { SANDBOX_POLICY_DENIED }
                makeReadOnly(dir)
                return FileVisitResult.CONTINUE
            }
        })
    }

    private fun decodeSkillMarkdown(bytes: ByteArray): String = try {
        Charsets.UTF_8.newDecoder()
            .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
            .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
            .decode(java.nio.ByteBuffer.wrap(bytes)).toString()
    } catch (error: java.nio.charset.CharacterCodingException) {
        throw IllegalArgumentException(SANDBOX_POLICY_DENIED, error)
    }

    private fun makeReadOnly(path: Path) {
        val permissions = try { Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS) }
            catch (e: UnsupportedOperationException) { throw IllegalStateException(SANDBOX_POLICY_DENIED, e) }
        Files.setPosixFilePermissions(path, permissions - WRITE_PERMISSIONS)
        check(Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS).none { it in WRITE_PERMISSIONS }) { SANDBOX_POLICY_DENIED }
    }

    private val WRITE_PERMISSIONS = setOf(
        PosixFilePermission.OWNER_WRITE,
        PosixFilePermission.GROUP_WRITE,
        PosixFilePermission.OTHERS_WRITE,
    )

    private const val MAX_MOUNTED_SKILLS = 40
    private const val MAX_FILES_PER_SKILL = 128
    private const val MAX_MOUNTED_SKILL_FILE_BYTES = 512L * 1024L
    private const val MAX_MOUNTED_SKILL_BYTES = 8L * 1024L * 1024L
    private const val MAX_MOUNTED_SKILL_FILES = MAX_MOUNTED_SKILLS * MAX_FILES_PER_SKILL


}

/** Installs optional packs into an app-private directory and never mutates the source. */
class LinuxSandboxPackManager(
    private val installRoot: Path,
    private val deviceAbi: String,
    private val maxBytes: Long = SandboxPackPolicy.MAX_PACK_BYTES,
    private val createDeviceLinks: Boolean = false,
) {
    private var manifest: SandboxPackManifest? = null
    private var running = false

    @Synchronized internal fun acquireExecution(): Boolean {
        if (running) return false
        running = true
        return true
    }

    @Synchronized internal fun releaseExecution() { running = false }

    fun <T> withExecution(action: () -> T): T {
        check(acquireExecution()) { "SANDBOX_BUSY" }
        return try { action() } finally { releaseExecution() }
    }
    @Volatile private var activeConnection: HttpURLConnection? = null

    init {
        SandboxPackPolicy.requireSupportedAbi(deviceAbi)
        Files.createDirectories(installRoot)
        cleanupStagingLeftovers()
        loadInstalledManifest()
    }

    @Synchronized fun status(): SandboxPackStatus {
        val m = manifest ?: return SandboxPackStatus(false, abi = deviceAbi, usedBytes = 0L)
        val dir = installRoot.resolve(m.id).normalize()
        if (!Files.isDirectory(dir)) {
            manifest = null
            return SandboxPackStatus(false, abi = deviceAbi, usedBytes = 0L)
        }
        return SandboxPackStatus(true, m.id, m.version, m.abi, directorySize(installRoot), dir.toString())
    }

    @Synchronized fun installedManifest(): SandboxPackManifest? = manifest

    fun abortActiveDownload() {
        runCatching { activeConnection?.disconnect() }
    }

    @Synchronized fun installFromZip(
        zip: Path,
        expected: SandboxPackManifest,
        onProgress: (Long, Long) -> Unit = { _, _ -> },
    ): SandboxPackStatus {
        check(!running) { "SANDBOX_BUSY" }
        require(expected.abi == deviceAbi) { "PACK_ABI_MISMATCH: expected ${expected.abi}, device $deviceAbi" }
        require(Files.isRegularFile(zip)) { "PACK_NOT_FOUND" }
        val stagingParent = installRoot.parent ?: installRoot
        Files.createDirectories(installRoot)
        val staged = Files.createTempDirectory(stagingParent, "sandbox-stage-")
        try {
            val actualBytes = Files.size(zip)
            require(actualBytes in 1..maxBytes && actualBytes <= expected.sizeBytes) { "PACK_SIZE_LIMIT" }
            val actualDigest = sha256(zip)
            require(actualDigest == expected.sha256.lowercase(Locale.ROOT)) { "PACK_SHA256_MISMATCH" }
            extractZip(zip, staged, expected.sizeBytes, onProgress)
            val rootfsDir = staged.resolve(expected.rootfs).normalize()
            require(rootfsDir.startsWith(staged) && Files.isDirectory(rootfsDir)) { "PACK_ROOTFS_MISSING" }
            val modes = staged.resolve("rootfs-executables.json")
            if (Files.exists(modes)) {
                require(Files.size(modes) <= 2L * 1024 * 1024) { "PACK_MODE_LIMIT" }
                Json.parseToJsonElement(Files.readAllBytes(modes).toString(Charsets.UTF_8)).jsonArray.forEach { value ->
                    val file = rootfsDir.resolve(SandboxPackPolicy.checkArchivePath(value.jsonPrimitive.content))
                    require(Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) && file.toFile().setExecutable(true, true)) { "PACK_MODE_INVALID" }
                }
                Files.delete(modes)
            }
            if (createDeviceLinks || Files.exists(staged.resolve("rootfs-links.json"))) installRootfsLinks(staged, rootfsDir)
            val target = installRoot.resolve(expected.id).normalize()
            require(target.parent == installRoot) { SandboxPackPolicy.SANDBOX_POLICY_DENIED }
            Files.write(staged.resolve(".manifest"), manifestText(expected).toByteArray(Charsets.UTF_8))
            val old = manifest?.let { installRoot.resolve(it.id) }
            val backup = old?.let { installRoot.resolve("." + it.fileName + ".previous-" + UUID.randomUUID()) }
            if (old != null && backup != null) moveDirectory(old, backup)
            try {
                moveDirectory(staged, target)
            } catch (failure: Exception) {
                if (old != null && backup != null) moveDirectory(backup, old)
                throw failure
            }
            if (backup != null) deleteRecursively(backup)
            manifest = expected
            return status().copy(root = target.toString())
        } catch (error: Throwable) {
            deleteRecursively(staged)
            throw error
        }
    }

    fun importSaf(
        uri: InputStream,
        expected: SandboxPackManifest,
        onProgress: (Long, Long) -> Unit = { _, _ -> },
    ): SandboxPackStatus {
        val temporary = Files.createTempFile(installRoot.parent ?: installRoot, "sandbox-import-", ".zip")
        try {
            var total = 0L
            uri.use { input ->
                Files.newOutputStream(temporary).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        require(total <= maxBytes && total <= expected.sizeBytes) { "PACK_SIZE_LIMIT" }
                        output.write(buffer, 0, count)
                        onProgress(total, expected.sizeBytes)
                    }
                }
            }
            return installFromZip(temporary, expected, onProgress)
        } finally {
            Files.deleteIfExists(temporary)
        }
    }

    fun download(
        uri: URI,
        expected: SandboxPackManifest,
        onProgress: (Long, Long) -> Unit = { _, _ -> },
        cancelled: () -> Boolean = { false },
    ): SandboxPackStatus {
        require(uri.scheme in setOf("http", "https") && !uri.host.isNullOrBlank() && uri.userInfo == null) {
            "HTTP_DOWNLOAD_REQUIRED"
        }
        require(expected.downloadUrl == null || expected.downloadUrl == uri.toString()) { "PACK_URL_MISMATCH" }
        val connection = (uri.toURL().openConnection() as? HttpURLConnection) ?: error("HTTP_DOWNLOAD_REQUIRED")
        activeConnection = connection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15_000
        connection.readTimeout = 30_000
        connection.requestMethod = "GET"
        val temporary = Files.createTempFile(installRoot.parent ?: installRoot, "sandbox-download-", ".zip")
        try {
            if (cancelled()) throw InterruptedException("PACK_DOWNLOAD_CANCELLED")
            connection.connect()
            require(connection.responseCode in 200..299) { "PACK_DOWNLOAD_HTTP_${connection.responseCode}" }
            val length = connection.contentLengthLong.takeIf { it >= 0 } ?: expected.sizeBytes
            require(length <= maxBytes && length <= expected.sizeBytes) { "PACK_SIZE_LIMIT" }
            BufferedInputStream(connection.inputStream).use { input ->
                Files.newOutputStream(temporary).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        if (cancelled()) throw InterruptedException("PACK_DOWNLOAD_CANCELLED")
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        require(total <= maxBytes && total <= expected.sizeBytes) { "PACK_SIZE_LIMIT" }
                        output.write(buffer, 0, count)
                        onProgress(total, length)
                    }
                }
            }
            if (cancelled()) throw InterruptedException("PACK_DOWNLOAD_CANCELLED")
            return installFromZip(temporary, expected, onProgress)
        } finally {
            if (activeConnection === connection) activeConnection = null
            runCatching { connection.disconnect() }
            Files.deleteIfExists(temporary)
        }
    }

    @Synchronized fun uninstall(): Long {
        check(!running) { "SANDBOX_BUSY" }
        val bytes = Files.newDirectoryStream(installRoot).use { entries -> entries.sumOf(SandboxPackPolicy::removeTree) }
        manifest = null
        cleanupStagingLeftovers()
        return bytes
    }


    private fun cleanupStagingLeftovers() {
        val parent = installRoot.parent ?: return
        if (!Files.isDirectory(parent)) return
        runCatching {
            Files.list(parent).use { stream ->
                stream.toList().forEach { path ->
                    val name = path.fileName?.toString().orEmpty()
                    if (name.startsWith("sandbox-stage-") || name.startsWith("sandbox-download-") || name.startsWith("sandbox-import-")) {
                        deleteRecursively(path)
                    }
                }
            }
        }
    }

    private fun loadInstalledManifest() {
        if (!Files.isDirectory(installRoot)) return
        val dirs = Files.list(installRoot).use { it.toList() }
        val active = dirs.firstOrNull { Files.isDirectory(it) && !it.fileName.toString().startsWith(".") }
        val previous = dirs.filter { Files.isDirectory(it) && it.fileName.toString().matches(Regex("[.][A-Za-z0-9_-][A-Za-z0-9._-]*[.]previous-[a-f0-9-]+")) }
        val dir = active ?: previous.singleOrNull()?.let { backup ->
            val target = installRoot.resolve(backup.fileName.toString().removePrefix(".").substringBeforeLast(".previous-"))
            moveDirectory(backup, target)
            target
        } ?: return
        val file = dir.resolve(".manifest")
        if (!Files.isRegularFile(file)) return
        val values = String(Files.readAllBytes(file), Charsets.UTF_8).split('\n').associate { it.substringBefore('=') to it.substringAfter('=', "") }
        manifest = runCatching {
            SandboxPackManifest(
                id = values["id"]!!,
                version = values["version"]!!,
                abi = values["abi"]!!,
                sha256 = values["sha256"]!!,
                sizeBytes = values["sizeBytes"]!!.toLong(),
                downloadUrl = values["downloadUrl"]?.ifBlank { null },
                entrypoint = values["entrypoint"] ?: "/usr/bin/proot",
                rootfs = values["rootfs"] ?: "rootfs",
            )
        }.getOrNull()?.takeIf { it.id == dir.fileName.toString() && it.abi == deviceAbi }
        if (manifest != null && active != null) previous.forEach(::deleteRecursively)
    }

    private fun extractZip(zip: Path, destination: Path, declaredSize: Long, onProgress: (Long, Long) -> Unit) {
        var written = 0L
        val unpackedLimit = minOf(maxBytes, maxOf(declaredSize * 16L, 8L * 1024L * 1024L))
        ZipFile(zip.toFile()).use { archive ->
            require(archive.size() in 1..65_536) { "PACK_ENTRY_LIMIT" }
            archive.entries().asSequence().forEach { entry ->
                val safeName = SandboxPackPolicy.checkArchivePath(entry.name, entry.isDirectory)
                val output = destination.resolve(safeName).normalize()
                require(output.startsWith(destination)) { "Zip-Slip path" }
                if (entry.isDirectory) {
                    Files.createDirectories(output)
                } else {
                    Files.createDirectories(output.parent)
                    archive.getInputStream(entry).use { input ->
                        Files.newOutputStream(output).use { out ->
                            val buffer = ByteArray(64 * 1024)
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                written += count
                                require(written <= unpackedLimit) { "PACK_UNPACKED_SIZE_LIMIT" }
                                out.write(buffer, 0, count)
                                onProgress(written, declaredSize)
                            }
                        }
                    }
                    if (safeName.contains("/bin/") || safeName.startsWith("bin/") || safeName.contains("/sbin/")) {
                        runCatching { output.toFile().setExecutable(true, true) }
                    }
                }
            }
        }
    }

    private fun installRootfsLinks(staged: Path, rootfs: Path) {
        val metadata = staged.resolve("rootfs-links.json")
        val links = linkedMapOf<String, String>()
        if (Files.exists(metadata)) {
            require(Files.size(metadata) <= 2L * 1024 * 1024) { "PACK_LINK_LIMIT" }
            Json.parseToJsonElement(Files.readAllBytes(metadata).toString(Charsets.UTF_8)).jsonObject.forEach { (name, target) ->
                links[name] = target.jsonPrimitive.content
            }
            Files.delete(metadata)
        }
        val devices = mapOf("fd" to "/proc/self/fd", "stdin" to "/proc/self/fd/0", "stdout" to "/proc/self/fd/1", "stderr" to "/proc/self/fd/2")
        devices.forEach { (name, target) -> links["dev/$name"] = target }
        for (name in listOf("dev/pts", "tmp", "workspace")) Files.createDirectories(rootfs.resolve(name))
        for (name in listOf("null", "zero", "random", "urandom", "tty", "ptmx")) {
            val path = rootfs.resolve("dev/$name")
            if (Files.notExists(path)) Files.createFile(path)
            require(Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) { "PACK_DEVICE_INVALID" }
        }
        require(links.size <= 65536) { "PACK_LINK_LIMIT" }
        // All parent directories must be real directories created during extraction.
        // Install links last. Relative targets keep host-side lookups within this root.
        val entries = links.map { (name, target) ->
            val link = rootfs.resolve(SandboxPackPolicy.checkArchivePath(name))
            require(target.isNotBlank() && target.length <= 512 && !target.contains('\\') && !target.contains(':')) { "PACK_LINK_TARGET" }
            val destination = if (target.startsWith('/')) rootfs.resolve(target.trimStart('/')) else link.parent.resolve(target)
            val normalized = destination.normalize()
            require(normalized.startsWith(rootfs) && normalized != link) { "PACK_LINK_TARGET" }
            link to (link.parent.relativize(normalized).takeIf { it.toString().isNotEmpty() } ?: Paths.get("."))
        }
        // A path occupied by a parent directory cannot subsequently become a link.
        entries.forEach { (link, _) -> Files.createDirectories(link.parent) }
        entries.forEach { (link, target) -> Files.createSymbolicLink(link, target) }
    }

    private fun moveDirectory(source: Path, target: Path) {
        try {
            Files.move(source, target, StandardCopyOption.ATOMIC_MOVE)
        } catch (_: Throwable) {
            Files.move(source, target, StandardCopyOption.REPLACE_EXISTING)
        }
    }

    private fun manifestText(m: SandboxPackManifest) = listOf(
        "id=${m.id}",
        "version=${m.version}",
        "abi=${m.abi}",
        "sha256=${m.sha256.lowercase(Locale.ROOT)}",
        "sizeBytes=${m.sizeBytes}",
        "downloadUrl=${m.downloadUrl.orEmpty()}",
        "entrypoint=${m.entrypoint}",
        "rootfs=${m.rootfs}",
    ).joinToString("\n")

    private fun sha256(path: Path): String {
        val digest = MessageDigest.getInstance("SHA-256")
        Files.newInputStream(path).use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun directorySize(path: Path): Long =
        if (Files.notExists(path)) 0L
        else Files.walk(path).use { stream ->
            stream.filter { Files.isRegularFile(it, LinkOption.NOFOLLOW_LINKS) }.mapToLong { Files.size(it) }.sum()
        }

    private fun deleteRecursively(path: Path) {
        SandboxPackPolicy.removeTree(path)
    }
}

data class SandboxExecRequest(
    val command: String,
    val timeoutMs: Long = 30_000L,
    val networkAllowed: Boolean = false,
    val unattended: Boolean = false,
    val skillMounts: List<SandboxSkillMount> = emptyList(),
)

data class SandboxExecResult(
    val status: ToolStatus,
    val code: String,
    val exitCode: Int? = null,
    val stdout: String = "",
    val stderr: String = "",
    val durationMs: Long = 0L,
    val truncated: Boolean = false,
    val producedFiles: List<String> = emptyList(),
)

/** Executes through the installed pack only, with bounded streams, workspace output tracking and process-tree cleanup. */
class LinuxSandboxExecutor(
    private val manager: LinuxSandboxPackManager,
    private val workspace: Path,
    private val tempRoot: Path? = null,
    private val paused: () -> Boolean = { false },
    private val onOutputs: (List<String>) -> Unit = {},
    private val outputPrefix: String? = "",
    private val backendReady: () -> Boolean = { true },
    private val onProcessLifecycle: (Process?) -> Unit = {},
    private val openBridge: ((Path, SandboxExecRequest) -> SandboxRunBridge)? = null,
    private val processFactory: ((SandboxLaunchSpec, SandboxExecRequest, Path) -> Process)? = null,
) {
    fun execute(request: SandboxExecRequest): SandboxExecResult {
        val started = System.nanoTime()
        if (paused()) {
            return SandboxExecResult(ToolStatus.DENIED, SandboxPackPolicy.RUREA_PAUSED, durationMs = elapsed(started))
        }
        val denial = SandboxPackPolicy.validateCommand(request.command, request.networkAllowed, request.unattended)
        if (denial != null) {
            return SandboxExecResult(ToolStatus.DENIED, denial, durationMs = elapsed(started))
        }
        val status = manager.status()
        if (!status.installed) {
            return SandboxExecResult(ToolStatus.ERROR, SandboxPackPolicy.SANDBOX_NOT_INSTALLED, durationMs = elapsed(started))
        }
        val launch = processFactory ?: return SandboxExecResult(ToolStatus.DENIED, SandboxPackPolicy.ISOLATION_UNAVAILABLE)
        if (!manager.acquireExecution()) return SandboxExecResult(ToolStatus.DENIED, "SANDBOX_BUSY")
        try {
            // Verify the installed pack while replacement and uninstall are excluded.
            if (!backendReady()) return SandboxExecResult(ToolStatus.DENIED, SandboxPackPolicy.ISOLATION_UNAVAILABLE)
            return executeInstalled(request, started, launch)
        } catch (e: Exception) {
            return SandboxExecResult(ToolStatus.ERROR, SandboxPackPolicy.ISOLATION_UNAVAILABLE, stderr = e.message.orEmpty())
        } finally { manager.releaseExecution() }
    }

    private fun executeInstalled(request: SandboxExecRequest, started: Long, launch: (SandboxLaunchSpec, SandboxExecRequest, Path) -> Process): SandboxExecResult {
        val status = manager.status()
        val manifest = manager.installedManifest()
            ?: return SandboxExecResult(ToolStatus.ERROR, SandboxPackPolicy.SANDBOX_NOT_INSTALLED, durationMs = elapsed(started))
        val root = Paths.get(status.root!!)
        Files.createDirectories(workspace)
        val parent = tempRoot ?: root.resolve("tmp")
        Files.createDirectories(parent)
        val tmpDir = Files.createTempDirectory(parent, "run-")
        try {
            return openBridge?.invoke(workspace, request).use { bridge ->
                val guest = SandboxPackPolicy.privateRoot(root, manifest, tmpDir.resolve("guest"))
                val guestRootfs = guest.resolve(manifest.rootfs).normalize()
                require(guestRootfs.startsWith(guest) && Files.isDirectory(guestRootfs, LinkOption.NOFOLLOW_LINKS)) {
                    SandboxPackPolicy.SANDBOX_POLICY_DENIED
                }
                val readOnlyGuest = SandboxPackPolicy.snapshotSkills(guestRootfs, request.skillMounts)
                if (readOnlyGuest) SandboxPackPolicy.sealGuestReadOnly(guestRootfs.resolve("skills").normalize())
                executeProcess(request, started, launch, manifest, guest, tmpDir.resolve("tmp"), bridge, readOnlyGuest)
            }
        } finally {
            SandboxPackPolicy.removeTree(tmpDir)
        }
    }

    private fun executeProcess(request: SandboxExecRequest, started: Long, launch: (SandboxLaunchSpec, SandboxExecRequest, Path) -> Process,
                               manifest: SandboxPackManifest, root: Path, tmpDir: Path, bridge: SandboxRunBridge?,
                               readOnlyGuest: Boolean): SandboxExecResult {
        val spec = SandboxPackPolicy.launchSpec(
            manifest = manifest,
            root = root,
            workspace = workspace,
            command = listOf("/bin/sh", "-c", request.command),
            networkAllowed = request.networkAllowed,
            tempDir = tmpDir,
            readOnlyGuest = readOnlyGuest,
        )
        val beforeSnapshot = snapshotWorkspace(workspace)
        val process = launch(if (bridge == null) spec else spec.copy(env = spec.env + bridge.environment), request, workspace)
        onProcessLifecycle(process)
        val maxTimeout = request.timeoutMs.coerceIn(1L, SandboxPackPolicy.MAX_EXEC_TIMEOUT_MS)
        val stdout = BoundedReader(process.inputStream, SandboxPackPolicy.MAX_OUTPUT_BYTES)
        val stderr = BoundedReader(process.errorStream, SandboxPackPolicy.MAX_OUTPUT_BYTES)
        val outThread = Thread { stdout.read() }.apply { isDaemon = true; start() }
        val errThread = Thread { stderr.read() }.apply { isDaemon = true; start() }
        try {
            val deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(maxTimeout)
            var finished = false
            var interruptedByPause = false
            while (true) {
                if (paused()) {
                    interruptedByPause = true
                    break
                }
                val remainingMs = TimeUnit.NANOSECONDS.toMillis(deadlineNs - System.nanoTime())
                if (remainingMs <= 0L) break
                val slice = minOf(remainingMs, 100L)
                if (process.waitFor(slice, TimeUnit.MILLISECONDS)) {
                    finished = true
                    break
                }
            }
            bridge?.finishGuest()
            if (!finished) {
                destroyTree(process)
                outThread.join(1_000)
                errThread.join(1_000)
                val code = if (interruptedByPause) SandboxPackPolicy.RUREA_PAUSED else SandboxPackPolicy.SANDBOX_TIMEOUT
                val resultStatus = if (interruptedByPause) ToolStatus.DENIED else ToolStatus.ERROR
                return SandboxExecResult(
                    status = resultStatus,
                    code = code,
                    stdout = stdout.text(),
                    stderr = stderr.text(),
                    durationMs = elapsed(started),
                    truncated = stdout.truncated || stderr.truncated,
                )
            }
            outThread.join(1_000)
            errThread.join(1_000)
            val exit = process.exitValue()
            val produced = if (exit == 0 && !paused()) {
                val explicit = bridge?.registeredFiles().orEmpty()
                val changed = diffWorkspace(beforeSnapshot, snapshotWorkspace(workspace)).mapNotNull { relative ->
                    runCatching { bridge?.publishChanged(relative) }.getOrNull() ?: outputPrefix?.plus(relative)
                }
                (explicit + changed).distinct()
            } else emptyList()
            if (produced.isNotEmpty()) runCatching { onOutputs(produced) }
            return SandboxExecResult(
                status = if (exit == 0) ToolStatus.OK else ToolStatus.ERROR,
                code = when (exit) { 0 -> "SANDBOX_OK"; 124 -> SandboxPackPolicy.SANDBOX_TIMEOUT; 125 -> SandboxPackPolicy.ISOLATION_UNAVAILABLE; else -> "SANDBOX_EXIT_$exit" },
                exitCode = exit,
                stdout = stdout.text(),
                stderr = stderr.text(),
                durationMs = elapsed(started),
                truncated = stdout.truncated || stderr.truncated,
                producedFiles = produced,
            )
        } finally {
            if (runCatching { process.isAlive }.getOrDefault(false)) destroyTree(process)
            runCatching { process.outputStream.close() }
            runCatching { process.inputStream.close() }
            runCatching { process.errorStream.close() }
            onProcessLifecycle(null)
        }
    }

    private fun destroyTree(process: Process) {
        // The native supervisor owns all descendants and exits after reaping them.
        process.destroy()
        process.waitFor()
    }

    private fun snapshotWorkspace(root: Path): Map<String, Pair<Long, Long>> {
        if (!Files.isDirectory(root)) return emptyMap()
        val result = linkedMapOf<String, Pair<Long, Long>>()
        runCatching {
            Files.walk(root).use { stream ->
                stream.filter { Files.isRegularFile(it, LinkOption.NOFOLLOW_LINKS) }.forEach { file ->
                    val relative = root.relativize(file).joinToString("/")
                    val parts = relative.split('/')
                    if (parts.all { it.isNotBlank() && !it.startsWith('.') } && !SoulPersonaPolicy.reserved(relative)) {
                        result[relative] = Files.size(file) to Files.getLastModifiedTime(file).toMillis()
                    }
                }
            }
        }
        return result
    }

    private fun diffWorkspace(
        before: Map<String, Pair<Long, Long>>,
        after: Map<String, Pair<Long, Long>>,
    ): List<String> = after.entries
        .filter { (path, meta) -> before[path] != meta }
        .map { it.key }
        .sorted()

    private fun elapsed(started: Long) = (System.nanoTime() - started) / 1_000_000L

    private class BoundedReader(private val stream: InputStream, private val max: Int) {
        private val bytes = ByteArrayOutputStream()
        @Volatile var truncated = false

        fun read() {
            runCatching {
                stream.use { input ->
                    val buffer = ByteArray(8192)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        val take = minOf(n, max - bytes.size())
                        if (take > 0) bytes.write(buffer, 0, take)
                        if (take < n) truncated = true
                    }
                }
            }
        }

        fun text() = bytes.toString(Charsets.UTF_8)
    }
}

class SandboxStatusTool(
    private val manager: LinuxSandboxPackManager,
    private val networkAllowed: () -> Boolean = { false },
    private val timeoutProfile: () -> String = { "standard" },
    private val executionAvailable: () -> Boolean = { false },
) : AgentTool {
    override val risk = ToolRisk.READ
    override val spec = ToolSpec("sandbox_status", "Show optional local Linux sandbox installation state, ABI, disk usage and guardrails.")
    override fun execute(call: ToolCall): ToolOutput =
        ToolOutput(ToolStatus.OK, sandboxStatusJson(manager.status(), networkAllowed(), timeoutProfile(), executionAvailable()))
}

class SandboxExecTool(
    private val executor: LinuxSandboxExecutor,
    private val timeoutLimitMs: () -> Long = { 120_000L },
    private val unattended: Boolean = false,
    private val onExecuted: (String, SandboxExecResult) -> OfficeDeliverable? = { _, _ -> null },
    private val skillMounts: () -> List<SandboxSkillMount> = { emptyList() },
) : AgentTool {
    override val risk = ToolRisk.WRITE
    override val spec = ToolSpec(
        "sandbox_exec",
        "Execute a command inside the isolated local Linux sandbox workspace (/workspace only). The kernel blocks IP networking. SOUL.md and app-private directories are strictly denied.",
        mapOf(
            "type" to "object",
            "properties" to mapOf(
                "command" to mapOf("type" to "string", "description" to "Shell command to run inside /workspace."),
                "timeoutMs" to mapOf("type" to "integer", "description" to "Optional timeout in milliseconds, clamped by sandbox profile."),
                "networkAllowed" to mapOf("type" to "boolean", "description" to "Must be false. This sandbox runs offline."),
            ),
            "required" to listOf("command"),
        ),
    )

    override fun execute(call: ToolCall): ToolOutput {
        val command = call.arguments["command"] as? String ?: return ToolOutput(ToolStatus.ERROR, "command must be a string")
        val requestedTimeout = (call.arguments["timeoutMs"] as? Number)?.toLong() ?: timeoutLimitMs()
        val effectiveTimeout = minOf(requestedTimeout.coerceAtLeast(1L), timeoutLimitMs().coerceAtLeast(1L))
        val requestedNetwork = call.arguments["networkAllowed"] as? Boolean ?: false
        val result = executor.execute(SandboxExecRequest(
            command = command,
            timeoutMs = effectiveTimeout,
            networkAllowed = requestedNetwork,
            unattended = unattended,
            skillMounts = skillMounts(),
        ))
        val deliverable = runCatching { onExecuted(command, result) }.getOrNull()
        return ToolOutput(result.status, sandboxExecJson(result), deliverable = deliverable)
    }
}

fun sandboxStatusJson(
    status: SandboxPackStatus,
    networkAllowed: Boolean = false,
    timeoutProfile: String = "standard",
    executionAvailable: Boolean = false,
): String = buildString {
    append('{')
    append("\"code\":").append(jsonQuote(if (status.installed && !executionAvailable) SandboxPackPolicy.ISOLATION_UNAVAILABLE else status.code))
    append(",\"executionAvailable\":").append(status.installed && executionAvailable)
    append(",\"installed\":").append(status.installed)
    append(",\"abi\":").append(jsonQuote(status.abi))
    append(",\"usedBytes\":").append(status.usedBytes)
    append(",\"networkAllowed\":").append(networkAllowed)
    append(",\"timeoutProfile\":").append(jsonQuote(timeoutProfile))
    status.id?.let { append(",\"id\":").append(jsonQuote(it)) }
    status.version?.let { append(",\"version\":").append(jsonQuote(it)) }
    if (!status.installed) {
        append(",\"guidance\":").append(jsonQuote("本地 Linux 沙箱扩展包尚未安装，请在设置 -> 本地 Linux 沙箱中按需下载或从本地文件导入。"))
    }
    append('}')
}

fun sandboxExecJson(result: SandboxExecResult): String = buildString {
    append('{')
    append("\"code\":").append(jsonQuote(result.code))
    result.exitCode?.let { append(",\"exitCode\":").append(it) }
    append(",\"stdout\":").append(jsonQuote(result.stdout))
    append(",\"stderr\":").append(jsonQuote(result.stderr))
    append(",\"durationMs\":").append(result.durationMs)
    append(",\"truncated\":").append(result.truncated)
    append(",\"producedFiles\":[")
    result.producedFiles.forEachIndexed { idx, path ->
        if (idx > 0) append(',')
        append(jsonQuote(path))
    }
    append("]}")
}

private fun jsonQuote(value: String): String = buildString(value.length + 2) {
    append('\"')
    value.forEach { char ->
        when (char) {
            '\\' -> append("\\\\")
            '\"' -> append("\\\"")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> if (char.code < 0x20) append("\\u%04x".format(char.code)) else append(char)
        }
    }
    append('\"')
}
