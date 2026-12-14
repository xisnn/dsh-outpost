package com.dshpocket.agent

import android.content.Context
import android.os.Build
import com.dshpocket.agent.core.LinuxSandboxExecutor
import com.dshpocket.agent.core.LinuxSandboxPackManager
import com.dshpocket.agent.core.SandboxExecRequest
import com.dshpocket.agent.core.SandboxExecResult
import com.dshpocket.agent.core.SandboxPackManifest
import com.dshpocket.agent.core.SandboxPackPolicy
import com.dshpocket.agent.core.SandboxBridgeGrant
import com.dshpocket.agent.core.SandboxLaunchSpec
import com.dshpocket.agent.core.ToolStatus
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.TimeUnit
import com.dshpocket.agent.core.Workspace
import java.nio.file.Path
import org.json.JSONArray
import org.json.JSONObject

/**
 * Process-wide Android host for the optional local Linux sandbox.
 * Shared by both LinuxSandboxModule (settings UI) and AgentRuntime (model tools)
 * so pack installation, workspace outputs, guardrails, logs and pause state stay in sync.
 */
internal class AndroidLinuxSandbox private constructor(context: Context) {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val builtinInstallLock = Any()

    val deviceAbi: String =
        Build.SUPPORTED_ABIS.firstOrNull { it in SandboxPackPolicy.SUPPORTED_ABIS } ?: "x86_64"

    val workspaceRoot: Path = File(app.filesDir, "agent-workspace").toPath()
    val installRoot: Path = File(app.filesDir, "sandbox-packs").toPath()
    val tempRoot: Path = File(app.cacheDir, "rurea-sandbox-tmp").toPath()

    val manager: LinuxSandboxPackManager = LinuxSandboxPackManager(installRoot, deviceAbi, createDeviceLinks = true)

    private val nativeDir = File(app.applicationInfo.nativeLibraryDir)
    private val runner = File(nativeDir, "librurea_sandbox_runner.so")
    private val proot = File(nativeDir, "libproot.so")
    private val loader = File(nativeDir, "libproot_loader.so")

    private val nativeReady: Boolean by lazy {
        runCatching {
            if (!listOf(runner, proot, loader).all { it.isFile && it.canExecute() }) return@runCatching false
            val builder = ProcessBuilder(runner.absolutePath, "--self-test").redirectErrorStream(true)
            builder.environment().clear()
            val process = builder.start()
            try {
                process.waitFor(8, TimeUnit.SECONDS) && process.exitValue() == 0 &&
                    process.inputStream.bufferedReader().readLines().containsAll(listOf("runner ok", "seccomp ok", "pty ok"))
            } finally { if (process.isAlive) process.destroy() }
        }.getOrDefault(false)
    }

    private val installationStamp by lazy {
        app.packageManager.getPackageInfo(app.packageName, 0).lastUpdateTime.toString() + "/" + Build.FINGERPRINT
    }

    private fun verificationKey(pack: SandboxPackManifest): String =
        listOf(installationStamp, pack.id, pack.version, pack.abi, pack.rootfs, pack.sha256).joinToString("|")

    /** Install and verify the ABI-matched pack shipped in the APK without network or user input. */
    @Synchronized
    private fun ensureBuiltInPack(): Boolean {
        if (prefs.getBoolean(KEY_BUILTIN_OPTED_OUT, false)) return manager.installedManifest() != null
        synchronized(builtinInstallLock) {
            if (prefs.getBoolean(KEY_BUILTIN_OPTED_OUT, false)) return manager.installedManifest() != null
            val current = manager.installedManifest()
            val expectedBuiltIn = builtInManifest()
            val needsBuiltInInstall = current == null ||
                (current.id == BUILTIN_PACK_ID && expectedBuiltIn != null &&
                    (current.sha256 != expectedBuiltIn.sha256 || current.version != expectedBuiltIn.version))
            if (needsBuiltInInstall) {
                val installed = runCatching {
                    val assetRoot = "sandbox-packs/" + deviceAbi
                    val expected = expectedBuiltIn ?: app.assets.open(assetRoot + "/manifest.json").bufferedReader().use {
                        SandboxPackManifest.parse(it.readText())
                    }
                    require(expected.abi == deviceAbi) {
                        "PACK_ABI_MISMATCH: built-in " + expected.abi + ", device " + deviceAbi
                    }
                    require(expected.id == BUILTIN_PACK_ID) { "BUILTIN_PACK_ID_INVALID" }
                    Files.createDirectories(tempRoot)
                    val archive = tempRoot.resolve("builtin-" + expected.abi + "-" + expected.sha256 + ".zip")
                    app.assets.open(assetRoot + "/pack.zip").use { input ->
                        Files.newOutputStream(archive).use { output -> input.copyTo(output) }
                    }
                    try {
                        manager.installFromZip(archive, expected)
                    } finally {
                        Files.deleteIfExists(archive)
                    }
                    prefs.edit().remove(KEY_BUILTIN_ERROR).remove(KEY_VERIFIED).apply()
                    true
                }.getOrElse { error ->
                    prefs.edit().putString(KEY_BUILTIN_ERROR, error.message ?: error.javaClass.simpleName).apply()
                    false
                }
                if (!installed) return false
            }
            val pack = manager.installedManifest() ?: return false
            if (pack.id == BUILTIN_PACK_ID && !isPaused() && prefs.getString(KEY_VERIFIED, null) != verificationKey(pack)) {
                runCatching { runSelfTest(recordLog = false) }
            }
            return true
        }
    }

    fun clearBuiltInOptOut() {
        prefs.edit().remove(KEY_BUILTIN_OPTED_OUT).remove(KEY_BUILTIN_ERROR).apply()
    }

    fun executionAvailable(): Boolean {
        ensureBuiltInPack()
        val pack = manager.installedManifest() ?: return false
        return nativeReady && prefs.getString(KEY_VERIFIED, null) == verificationKey(pack)
    }

    fun verifyInstalled(): JSONObject {
        clearBuiltInOptOut()
        selfTest()
        return statusJson()
    }

    init {
        logsJson()
        // Native module calls are asynchronous. Warm the pack here so the first
        // terminal or model invocation is deterministic and remains offline.
        ensureBuiltInPack()
    }

    fun isPaused(): Boolean = AgentSettingsStore(app).paused()

    fun isNetworkAllowed(): Boolean = false

    fun setNetworkAllowed(enabled: Boolean): JSONObject {
        require(!enabled) { SandboxPackPolicy.SANDBOX_NETWORK_DENIED }
        prefs.edit().remove(KEY_NETWORK_ALLOWED).apply()
        return statusJson()
    }

    fun timeoutProfile(): String = prefs.getString(KEY_TIMEOUT_PROFILE, "standard") ?: "standard"

    fun timeoutLimitMs(): Long = SandboxPackPolicy.timeoutLimitMs(timeoutProfile())

    fun setTimeoutProfile(profile: String): JSONObject {
        require(profile in SandboxPackPolicy.TIMEOUT_PROFILES_MS.keys) { "invalid timeout profile" }
        prefs.edit().putString(KEY_TIMEOUT_PROFILE, profile).apply()
        return statusJson()
    }

    fun manifestSource(): String? = prefs.getString(KEY_MANIFEST, null)?.takeIf { it.isNotBlank() }

    fun saveManifestSource(raw: String): JSONObject {
        val trimmed = raw.trim()
        require(trimmed.isNotEmpty() && trimmed.length <= 65_536) { "invalid sandbox manifest source" }
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
            resolveManifestText(trimmed)
        } else {
            val uri = URI(trimmed)
            require(uri.scheme == "https" && !uri.host.isNullOrBlank() && uri.userInfo == null) {
                "invalid sandbox manifest URL"
            }
        }
        prefs.edit().putString(KEY_MANIFEST, trimmed).apply()
        return statusJson()
    }

    fun resolveManifest(rawInput: String?): SandboxPackManifest {
        val source = rawInput?.trim()?.takeIf { it.isNotEmpty() }
            ?: manifestSource()
            ?: builtInManifest()?.toJsonString()
            ?: throw IllegalArgumentException("SANDBOX_MANIFEST_REQUIRED")
        return if (source.startsWith("{") || source.startsWith("[")) {
            resolveManifestText(source)
        } else {
            resolveManifestText(fetchManifestJson(source))
        }
    }

    private fun resolveManifestText(rawJson: String): SandboxPackManifest {
        val catalog = SandboxPackManifest.parseCatalog(rawJson)
        return SandboxPackPolicy.resolveManifest(catalog, deviceAbi)
            ?: throw IllegalArgumentException("PACK_ABI_MISMATCH: no pack for $deviceAbi")
    }

    private fun builtInManifest(): SandboxPackManifest? = runCatching {
        app.assets.open("sandbox-packs/" + deviceAbi + "/manifest.json").bufferedReader().use {
            SandboxPackManifest.parse(it.readText())
        }
    }.getOrNull()

    private fun fetchManifestJson(url: String): String {
        val uri = URI(url)
        require(uri.scheme == "https" && !uri.host.isNullOrBlank() && uri.userInfo == null) {
            "HTTP_MANIFEST_REQUIRED"
        }
        val conn = (uri.toURL().openConnection() as? HttpURLConnection) ?: error("HTTP_MANIFEST_REQUIRED")
        conn.instanceFollowRedirects = false
        conn.connectTimeout = 10_000
        conn.readTimeout = 15_000
        conn.requestMethod = "GET"
        try {
            conn.connect()
            require(conn.responseCode in 200..299) { "MANIFEST_HTTP_${conn.responseCode}" }
            val out = ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val buf = ByteArray(8192)
                var total = 0
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    total += n
                    require(total <= 65_536) { "MANIFEST_TOO_LARGE" }
                    out.write(buf, 0, n)
                }
            }
            return out.toString(Charsets.UTF_8.name())
        } finally {
            runCatching { conn.disconnect() }
        }
    }

    fun statusJson(): JSONObject {
        ensureBuiltInPack()
        val status = manager.status()
        val available = status.installed && executionAvailable()
        return JSONObject().apply {
            put("installed", status.installed)
            put("code", if (status.installed && !available) SandboxPackPolicy.ISOLATION_UNAVAILABLE else status.code)
            put("executionAvailable", available)
            put("abi", status.abi)
            put("usedBytes", status.usedBytes)
            put("sizeBytes", status.usedBytes)
            put("maxSizeBytes", SandboxPackPolicy.MAX_PACK_BYTES)
            put("networkAllowed", isNetworkAllowed())
            put("timeoutProfile", timeoutProfile())
            put("paused", isPaused())
            put("builtIn", status.id == BUILTIN_PACK_ID)
            prefs.getString(KEY_BUILTIN_ERROR, null)?.let { put("builtInError", it) }
            manifestSource()?.let { put("manifestSource", it) }
            status.id?.let { put("id", it) }
            status.version?.let { put("version", it) }
            status.root?.let { put("root", it) }
        }
    }

    @Synchronized fun logsJson(): String {
        val raw = prefs.getString(KEY_LOGS, "[]") ?: "[]"
        val rows = JSONArray(raw)
        for (index in 0 until rows.length()) {
            val row = rows.getJSONObject(index)
            row.put("command", "沙箱任务")
            (row.remove("outputs") as? JSONArray)?.let { row.put("outputCount", it.length()) }
        }
        val clean = rows.toString()
        if (raw != clean) check(prefs.edit().putString(KEY_LOGS, clean).commit())
        return clean
    }

    @Synchronized
    fun recordExecution(result: SandboxExecResult) {
        val rows = runCatching { JSONArray(logsJson()) }.getOrElse { JSONArray() }
        val row = JSONObject()
            .put("id", "${System.currentTimeMillis()}-${result.durationMs}")
            .put("command", "沙箱任务")
            .put("exitCode", result.exitCode ?: JSONObject.NULL)
            .put("durationMs", result.durationMs)
            .put("createdAt", System.currentTimeMillis())
            .put("outputCount", result.producedFiles.size)
            .put("errorCode", result.code.takeIf { result.status != ToolStatus.OK } ?: JSONObject.NULL)
        val next = JSONArray().put(row)
        for (i in 0 until minOf(rows.length(), 31)) next.put(rows.get(i))
        prefs.edit().putString(KEY_LOGS, next.toString()).apply()
    }

    fun executor(
        sessionId: String = "sandbox-management",
        buddyWorkspace: Path? = null,
        publishedRoot: Path = workspaceRoot,
        additionalPaused: () -> Boolean = { false },
        onOutputs: (List<String>) -> Unit = {},
        onProgress: ((String) -> Unit)? = null,
        onArtifact: ((String) -> Unit)? = null,
    ): LinuxSandboxExecutor {
        ensureBuiltInPack()
        return buildExecutor(sessionId, additionalPaused, onOutputs, ::executionAvailable, onProgress, onArtifact, buddyWorkspace, publishedRoot)
    }

    private fun sessionKey(sessionId: String) = UUID.nameUUIDFromBytes(sessionId.toByteArray(Charsets.UTF_8)).toString()

    private fun startNative(spec: SandboxLaunchSpec, timeout: Long, directory: Path, pty: List<String> = emptyList()): Process {
        val seconds = (timeout.coerceIn(1L, SandboxPackPolicy.MAX_EXEC_TIMEOUT_MS) + 999) / 1000
        require(!spec.networkAllowed) { SandboxPackPolicy.SANDBOX_NETWORK_DENIED }
        val argv = listOf(runner.absolutePath, "--timeout", seconds.toString(), "--max-procs", "256", "--net", "off") +
            (if (spec.readOnlyGuest) listOf("--readonly-guest") else emptyList()) +
            pty + listOf("--", proot.absolutePath) + spec.argv
        return ProcessBuilder(argv).directory(directory.toFile()).apply {
            environment().clear()
            environment().putAll(spec.env)
            environment()["PROOT_LOADER"] = loader.absolutePath
            if (pty.isNotEmpty()) redirectErrorStream(true)
        }.start()
    }

    private fun bridge(sessionId: String, dir: Path, active: () -> Boolean, progress: ((String) -> Unit)?,
                       artifact: ((String) -> Unit)?, libraryRoot: Path = workspaceRoot): AndroidSandboxBridge {
        val delivery = "sandbox-outputs/" + sessionKey(sessionId) + "/" + UUID.randomUUID() + "/"
        lateinit var grant: SandboxBridgeGrant
        grant = SandboxBridgeGrant(active, progress, artifact?.let { publish -> { path ->
            val relative = delivery + path
            val destination = Workspace(libraryRoot).resolve(relative)
            require(!destination.startsWith(dir.toAbsolutePath().normalize())) { "产出登记需要独立的存储目录" }
            snapshotSandboxFile(dir, path, destination, grant::available)
            try { check(grant.available()); publish(relative) } catch (e: Exception) { Files.deleteIfExists(destination); throw e }
            relative
        } })
        return AndroidSandboxBridge(grant)
    }

    private fun buildExecutor(sessionId: String, additionalPaused: () -> Boolean, onOutputs: (List<String>) -> Unit,
                              ready: () -> Boolean, progress: ((String) -> Unit)? = null,
                              artifact: ((String) -> Unit)? = null, buddyWorkspace: Path? = null, publishedRoot: Path = workspaceRoot): LinuxSandboxExecutor {
        val prefix = if (buddyWorkspace == null) "sandbox/" + sessionKey(sessionId) + "/" else ""
        return LinuxSandboxExecutor(
            manager = manager,
            workspace = buddyWorkspace ?: Workspace(workspaceRoot).resolve(prefix),
            tempRoot = tempRoot,
            paused = { isPaused() || additionalPaused() },
            onOutputs = onOutputs,
            outputPrefix = prefix.takeIf { artifact == null },
            backendReady = ready,
            openBridge = { dir, request ->
                val deadline = android.os.SystemClock.elapsedRealtime() + request.timeoutMs.coerceIn(1, SandboxPackPolicy.MAX_EXEC_TIMEOUT_MS)
                bridge(sessionId, dir, { !isPaused() && !additionalPaused() && android.os.SystemClock.elapsedRealtime() < deadline }, progress, artifact, publishedRoot)
            },
            processFactory = { spec, request, dir -> startNative(spec, request.timeoutMs, dir) },
        )
    }

    fun terminal(sessionId: String, columns: Int, rows: Int, closed: () -> Boolean,
                 attach: (Process, File) -> Unit, output: (String) -> Unit, publish: (String) -> Unit): Int {
        ensureBuiltInPack()
        return manager.withExecution {
        check(!isPaused() && !closed()) { SandboxPackPolicy.RUREA_PAUSED }
        val pack = manager.installedManifest() ?: error(SandboxPackPolicy.SANDBOX_NOT_INSTALLED)
        check(executionAvailable()) { SandboxPackPolicy.ISOLATION_UNAVAILABLE }
        val lane = AgentRuntime.get(app, sessionId)
        val dir = if (lane.buddyId == null) Workspace(workspaceRoot).resolve("sandbox/" + sessionKey(sessionId)) else lane.workspace.root
        Files.createDirectories(dir)
        Files.createDirectories(tempRoot)
        val control = Files.createTempDirectory(tempRoot, "terminal-")
        try {
            val size = Files.createFile(control.resolve("size")).toFile()
            val root = installRoot.resolve(pack.id)
            val timeout = timeoutLimitMs()
            val deadline = android.os.SystemClock.elapsedRealtime() + timeout
            val active = { !closed() && !isPaused() && android.os.SystemClock.elapsedRealtime() < deadline }
            val guestRoot = SandboxPackPolicy.privateRoot(root, pack, control.resolve("guest"))
            val guestRootfs = guestRoot.resolve(pack.rootfs).normalize()
            val visibleSkills = lane.visibleSkillPackageMounts(sessionId)
            val readOnlyGuest = SandboxPackPolicy.snapshotSkills(guestRootfs, visibleSkills)
            if (readOnlyGuest) SandboxPackPolicy.sealGuestReadOnly(guestRootfs.resolve("skills").normalize())
            val base = SandboxPackPolicy.launchSpec(pack, guestRoot, dir, listOf("/bin/sh", "-i"), false,
                control.resolve("tmp"), readOnlyGuest = readOnlyGuest)
            bridge(sessionId, dir, active, { output("\r\n$it\r\n") }, publish, lane.outputs.storageFor("sandbox-outputs/").root).use { bridge ->
                val spec = base.copy(env = base.env + bridge.environment + mapOf("TERM" to "dumb", "PS1" to "$ ", "HISTFILE" to "/dev/null"))
                val p = startNative(spec, timeout, dir, listOf("--pty", "--pty-cols", columns.toString(), "--pty-rows", rows.toString(), "--pty-size", size.path))
                try {
                    val reader = Thread {
                        runCatching { p.inputStream.reader(Charsets.UTF_8).use { stream ->
                            val buf = CharArray(2048)
                            while (true) { val n = stream.read(buf); if (n < 0) break; output(String(buf, 0, n)) }
                        } }
                    }.apply { isDaemon = true; start() }
                    if (active()) attach(p, size)
                    while (active() && !p.waitFor(100, TimeUnit.MILLISECONDS)) { /* Check pause and page lifetime. */ }
                    bridge.close()
                    if (p.isAlive) p.destroy()
                    val result = p.waitFor()
                    reader.join()
                    result
                } finally {
                    if (p.isAlive) { p.destroy(); p.waitFor() }
                    p.outputStream.close(); p.inputStream.close(); p.errorStream.close()
                }
            }
        } finally { SandboxPackPolicy.removeTree(control) }
        }
    }

    fun selfTest(): JSONObject {
        ensureBuiltInPack()
        return runSelfTest(recordLog = true)
    }

    private fun runSelfTest(recordLog: Boolean): JSONObject {
        val status = manager.status()
        if (!status.installed) {
            return JSONObject()
                .put("ok", false)
                .put("code", SandboxPackPolicy.SANDBOX_NOT_INSTALLED)
                .put("abi", status.abi)
        }
        val cmd = "printf 'SANDBOX_SELF_TEST_OK\\n'; pwd"
        val pack = manager.installedManifest() ?: return JSONObject().put("ok", false).put("code", SandboxPackPolicy.SANDBOX_NOT_INSTALLED)
        val result = buildExecutor("sandbox-management", { false }, {}, { nativeReady }).execute(
            SandboxExecRequest(command = cmd, timeoutMs = 10_000L, networkAllowed = false, unattended = false),
        )
        val passed = result.status == ToolStatus.OK && result.stdout.lines().take(2) == listOf("SANDBOX_SELF_TEST_OK", "/workspace")
        if (manager.installedManifest() === pack && result.code !in setOf("SANDBOX_BUSY", SandboxPackPolicy.RUREA_PAUSED)) {
            prefs.edit().apply { if (passed) putString(KEY_VERIFIED, verificationKey(pack)) else remove(KEY_VERIFIED) }.commit()
        }
        if (recordLog) recordExecution(result)
        return JSONObject()
            .put("ok", passed)
            .put("code", when {
                passed -> "SANDBOX_SELF_TEST_OK"
                result.status == ToolStatus.OK -> SandboxPackPolicy.ISOLATION_UNAVAILABLE
                else -> result.code
            })
            .put("abi", status.abi)
            .put("exitCode", result.exitCode ?: JSONObject.NULL)
            .put("stdout", result.stdout)
            .put("stderr", result.stderr)
            .put("durationMs", result.durationMs)
    }

    fun uninstall(): JSONObject {
        manager.uninstall()
        SandboxPackPolicy.removeTree(tempRoot)
        prefs.edit().remove(KEY_LOGS).remove(KEY_VERIFIED).putBoolean(KEY_BUILTIN_OPTED_OUT, true).commit()
        return statusJson()
    }

    fun resetBuiltIn(): JSONObject {
        manager.uninstall()
        SandboxPackPolicy.removeTree(tempRoot)
        prefs.edit().remove(KEY_LOGS).remove(KEY_VERIFIED).remove(KEY_BUILTIN_OPTED_OUT).remove(KEY_BUILTIN_ERROR).commit()
        ensureBuiltInPack()
        return statusJson()
    }

    companion object {
        private const val PREFS = "rurea-sandbox"
        private const val KEY_NETWORK_ALLOWED = "networkAllowed"
        private const val KEY_TIMEOUT_PROFILE = "timeoutProfile"
        private const val KEY_MANIFEST = "manifest"
        private const val KEY_VERIFIED = "verifiedNativePack"
        private const val KEY_LOGS = "logs"
        private const val KEY_BUILTIN_ERROR = "builtInError"
        private const val KEY_BUILTIN_OPTED_OUT = "builtInOptedOut"
        private const val BUILTIN_PACK_ID = "alpine-python3"
        @Volatile private var instance: AndroidLinuxSandbox? = null

        fun get(context: Context): AndroidLinuxSandbox =
            instance ?: synchronized(this) {
                instance ?: AndroidLinuxSandbox(context.applicationContext).also { instance = it }
            }
    }
}
