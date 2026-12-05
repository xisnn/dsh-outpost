package com.dshpocket.agent

import android.content.Context
import android.os.Build
import com.dshpocket.agent.core.LinuxSandboxExecutor
import com.dshpocket.agent.core.LinuxSandboxPackManager
import com.dshpocket.agent.core.SandboxExecRequest
import com.dshpocket.agent.core.SandboxExecResult
import com.dshpocket.agent.core.SandboxPackManifest
import com.dshpocket.agent.core.SandboxPackPolicy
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
                    process.inputStream.bufferedReader().readLines().containsAll(listOf("runner ok", "seccomp ok"))
            } finally { if (process.isAlive) process.destroy() }
        }.getOrDefault(false)
    }

    private val installationStamp by lazy {
        app.packageManager.getPackageInfo(app.packageName, 0).lastUpdateTime.toString() + "/" + Build.FINGERPRINT
    }

    private fun verificationKey(pack: SandboxPackManifest): String =
        listOf(installationStamp, pack.id, pack.version, pack.abi, pack.rootfs, pack.sha256).joinToString("|")

    fun executionAvailable(): Boolean {
        val pack = manager.installedManifest() ?: return false
        return nativeReady && prefs.getString(KEY_VERIFIED, null) == verificationKey(pack)
    }

    fun verifyInstalled(): JSONObject {
        selfTest()
        return statusJson()
    }

    init { logsJson() }

    fun isPaused(): Boolean = AgentSettingsStore(app).paused()

    fun isNetworkAllowed(): Boolean = prefs.getBoolean(KEY_NETWORK_ALLOWED, false)

    fun setNetworkAllowed(enabled: Boolean): JSONObject {
        prefs.edit().putBoolean(KEY_NETWORK_ALLOWED, enabled).apply()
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
            manifestSource()?.let { put("manifestSource", it) }
            status.id?.let { put("id", it) }
            status.version?.let { put("version", it) }
            status.root?.let { put("root", it) }
        }
    }

    @Synchronized fun logsJson(): String {
        val raw = prefs.getString(KEY_LOGS, "[]") ?: "[]"
        val rows = JSONArray(raw)
        for (index in 0 until rows.length()) rows.getJSONObject(index).put("command", "沙箱任务")
        val clean = rows.toString()
        if (raw != clean) check(prefs.edit().putString(KEY_LOGS, clean).commit())
        return clean
    }

    @Synchronized
    fun recordExecution(result: SandboxExecResult) {
        val rows = runCatching { JSONArray(logsJson()) }.getOrElse { JSONArray() }
        val outputsArray = JSONArray().apply { result.producedFiles.forEach { put(it) } }
        val row = JSONObject()
            .put("id", "${System.currentTimeMillis()}-${result.durationMs}")
            .put("command", "沙箱任务")
            .put("exitCode", result.exitCode ?: JSONObject.NULL)
            .put("durationMs", result.durationMs)
            .put("createdAt", System.currentTimeMillis())
            .put("outputs", outputsArray)
            .put("errorCode", result.code.takeIf { result.status != ToolStatus.OK } ?: JSONObject.NULL)
        val next = JSONArray().put(row)
        for (i in 0 until minOf(rows.length(), 31)) next.put(rows.get(i))
        prefs.edit().putString(KEY_LOGS, next.toString()).apply()
    }

    fun executor(
        sessionId: String = "sandbox-management",
        additionalPaused: () -> Boolean = { false },
        onOutputs: (List<String>) -> Unit = {},
    ): LinuxSandboxExecutor = buildExecutor(sessionId, additionalPaused, onOutputs, ::executionAvailable)

    private fun buildExecutor(sessionId: String, additionalPaused: () -> Boolean, onOutputs: (List<String>) -> Unit,
                              ready: () -> Boolean): LinuxSandboxExecutor {
        val prefix = "sandbox/" + UUID.nameUUIDFromBytes(sessionId.toByteArray(Charsets.UTF_8)) + "/"
        return LinuxSandboxExecutor(
            manager = manager,
            workspace = Workspace(workspaceRoot).resolve(prefix),
            tempRoot = tempRoot,
            paused = { isPaused() || additionalPaused() },
            onOutputs = onOutputs,
            outputPrefix = prefix,
            backendReady = ready,
            processFactory = { spec, request, directory ->
                val seconds = (request.timeoutMs.coerceIn(1L, SandboxPackPolicy.MAX_EXEC_TIMEOUT_MS) + 999) / 1000
                val argv = listOf(runner.absolutePath, "--timeout", seconds.toString(), "--net",
                    if (request.networkAllowed) "on" else "off", "--", proot.absolutePath) + spec.argv
                ProcessBuilder(argv).directory(directory.toFile()).apply {
                    environment().clear()
                    environment().putAll(spec.env)
                    environment()["PROOT_LOADER"] = loader.absolutePath
                }.start()
            },
        )
    }

    fun selfTest(): JSONObject {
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
        recordExecution(result)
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
        prefs.edit().remove(KEY_LOGS).remove(KEY_VERIFIED).commit()
        return statusJson()
    }

    companion object {
        private const val PREFS = "rurea-sandbox"
        private const val KEY_NETWORK_ALLOWED = "networkAllowed"
        private const val KEY_TIMEOUT_PROFILE = "timeoutProfile"
        private const val KEY_MANIFEST = "manifest"
        private const val KEY_VERIFIED = "verifiedNativePack"
        private const val KEY_LOGS = "logs"
        @Volatile private var instance: AndroidLinuxSandbox? = null

        fun get(context: Context): AndroidLinuxSandbox =
            instance ?: synchronized(this) {
                instance ?: AndroidLinuxSandbox(context.applicationContext).also { instance = it }
            }
    }
}
