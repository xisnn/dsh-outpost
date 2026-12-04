package com.dshpocket.agent

import android.content.Context
import android.os.Build
import com.dshpocket.agent.core.LinuxSandboxExecutor
import com.dshpocket.agent.core.LinuxSandboxPackManager
import com.dshpocket.agent.core.SandboxExecRequest
import com.dshpocket.agent.core.SandboxExecResult
import com.dshpocket.agent.core.SandboxLaunchSpec
import com.dshpocket.agent.core.SandboxPackManifest
import com.dshpocket.agent.core.SandboxPackPolicy
import com.dshpocket.agent.core.ToolStatus
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.io.PushbackInputStream
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Files
import java.nio.file.Path
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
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
    private val activeProcesses = Collections.newSetFromMap(ConcurrentHashMap<Process, Boolean>())

    val deviceAbi: String =
        Build.SUPPORTED_ABIS.firstOrNull { it in SandboxPackPolicy.SUPPORTED_ABIS } ?: "x86_64"

    val workspaceRoot: Path = File(app.filesDir, "agent-workspace").toPath()
    val installRoot: Path = File(app.filesDir, "sandbox-packs").toPath()
    val tempRoot: Path = File(app.cacheDir, "rurea-sandbox-tmp").toPath()

    val manager: LinuxSandboxPackManager = LinuxSandboxPackManager(installRoot, deviceAbi)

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
            require(uri.scheme in setOf("http", "https") && !uri.host.isNullOrBlank() && uri.userInfo == null) {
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
        require(uri.scheme in setOf("http", "https") && !uri.host.isNullOrBlank() && uri.userInfo == null) {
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
        return JSONObject().apply {
            put("installed", status.installed)
            put("code", status.code)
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

    fun logsJson(): String = prefs.getString(KEY_LOGS, "[]") ?: "[]"

    @Synchronized
    fun recordExecution(command: String, result: SandboxExecResult) {
        val rows = runCatching { JSONArray(prefs.getString(KEY_LOGS, "[]")) }.getOrElse { JSONArray() }
        val outputsArray = JSONArray().apply { result.producedFiles.forEach { put(it) } }
        val row = JSONObject()
            .put("id", "${System.currentTimeMillis()}-${result.durationMs}")
            .put("command", command.take(4096))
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
        additionalPaused: () -> Boolean = { false },
        onOutputs: (List<String>) -> Unit = {},
    ): LinuxSandboxExecutor = LinuxSandboxExecutor(
        manager = manager,
        workspace = workspaceRoot,
        tempRoot = tempRoot,
        paused = { isPaused() || additionalPaused() },
        onOutputs = onOutputs,
        onProcessLifecycle = { proc ->
            if (proc != null) activeProcesses.add(proc) else activeProcesses.removeIf { !it.isAlive }
        },
        processFactory = { spec, request, ws -> startAndroidProcess(spec, request, ws) },
    )

    fun selfTest(): JSONObject {
        val status = manager.status()
        if (!status.installed) {
            return JSONObject()
                .put("ok", false)
                .put("code", SandboxPackPolicy.SANDBOX_NOT_INSTALLED)
                .put("abi", status.abi)
        }
        val cmd = "printf 'SANDBOX_SELF_TEST_OK\\n'; pwd"
        val result = executor().execute(
            SandboxExecRequest(command = cmd, timeoutMs = 10_000L, networkAllowed = false, unattended = false),
        )
        recordExecution(cmd, result)
        return JSONObject()
            .put("ok", result.status == ToolStatus.OK && result.stdout.contains("SANDBOX_SELF_TEST_OK"))
            .put("code", result.code)
            .put("abi", status.abi)
            .put("exitCode", result.exitCode ?: JSONObject.NULL)
            .put("stdout", result.stdout)
            .put("stderr", result.stderr)
            .put("durationMs", result.durationMs)
    }

    fun uninstall(): JSONObject {
        abortRunningProcesses()
        manager.uninstall()
        deleteRecursively(tempRoot)
        prefs.edit().remove(KEY_LOGS).apply()
        return statusJson()
    }

    fun abortRunningProcesses() {
        val snapshot = activeProcesses.toList()
        for (proc in snapshot) {
            runCatching { proc.outputStream.close() }
            runCatching { proc.destroy() }
            runCatching { proc.destroyForcibly() }
            activeProcesses.remove(proc)
        }
    }

    private fun startAndroidProcess(
        spec: SandboxLaunchSpec,
        request: SandboxExecRequest,
        workspace: Path,
    ): Process {
        Files.createDirectories(workspace)
        Files.createDirectories(spec.tmpDir)
        val nativeDir = app.applicationInfo.nativeLibraryDir
        val runner = File(nativeDir, "libdsh-runtime-runner.so")
        val proot = File(nativeDir, "libproot.so")
        val prootLoader = File(nativeDir, "libproot-loader.so")
        val rootfsShell = spec.rootfsDir.resolve("bin/sh").toFile()

        // Prefer full PRoot + Alpine minirootfs when libproot.so and an ELF /bin/sh are present.
        if (runner.isFile && proot.isFile && prootLoader.isFile && rootfsShell.isFile && isElfBinary(rootfsShell)) {
            val argv = mutableListOf(
                runner.absolutePath,
                proot.absolutePath,
                "--kill-on-exit",
                "--link2symlink",
                "-L",
                "-0",
                "-r", spec.rootfsDir.toString(),
                "-b", "$workspace:/workspace",
                "-b", "${spec.tmpDir}:/tmp",
            )
            if (!request.networkAllowed) {
                val emptyResolv = spec.tmpDir.resolve("resolv.conf.offline")
                if (Files.notExists(emptyResolv)) Files.write(emptyResolv, "# offline sandbox\n".toByteArray(Charsets.UTF_8))
                argv += listOf("-b", "$emptyResolv:/etc/resolv.conf")
            }
            argv += listOf("-w", "/workspace", "--", "/bin/sh", "-c", request.command)
            val builder = ProcessBuilder(argv).directory(workspace.toFile())
            builder.environment().clear()
            builder.environment().putAll(spec.env)
            builder.environment()["LD_LIBRARY_PATH"] = nativeDir
            builder.environment()["PROOT_LOADER"] = prootLoader.absolutePath
            builder.environment()["PROOT_TMP_DIR"] = spec.tmpDir.toString()
            return RunnerOwnerStrippingProcess(builder.start())
        }

        // Android 10+ W^X safe path: isolate in /workspace via libdsh-runtime-runner.so (subreaper + setsid) + /system/bin/sh.
        val adaptedCommand = WORKSPACE_TOKEN_REGEX.replace(request.command) { "\$RUREA_WORKSPACE" }
        val wrapped = "cd \"\$RUREA_WORKSPACE\" && $adaptedCommand"
        val useRunner = runner.isFile
        val argv = if (useRunner) {
            listOf(runner.absolutePath, "/system/bin/sh", "-c", wrapped)
        } else {
            listOf("/system/bin/sh", "-c", wrapped)
        }
        val builder = ProcessBuilder(argv).directory(workspace.toFile())
        builder.environment().clear()
        builder.environment()["PATH"] = "${spec.rootfsDir}/bin:/system/bin"
        builder.environment()["HOME"] = workspace.toString()
        builder.environment()["PWD"] = workspace.toString()
        builder.environment()["TMPDIR"] = spec.tmpDir.toString()
        builder.environment()["LANG"] = "C.UTF-8"
        builder.environment()["RUREA_WORKSPACE"] = workspace.toString()
        builder.environment()["RUREA_ROOTFS"] = spec.rootfsDir.toString()
        builder.environment()["RUREA_SANDBOX_NET"] = if (request.networkAllowed) "online" else "offline"
        if (!request.networkAllowed) {
            builder.environment()["RES_OPTIONS"] = "attempts:0 timeout:0"
        }
        val started = builder.start()
        return if (useRunner) RunnerOwnerStrippingProcess(started) else started
    }

    private fun isElfBinary(file: File): Boolean = runCatching {
        file.inputStream().use { input ->
            val magic = ByteArray(4)
            input.read(magic) == 4 &&
                magic[0] == 0x7f.toByte() &&
                magic[1] == 'E'.code.toByte() &&
                magic[2] == 'L'.code.toByte() &&
                magic[3] == 'F'.code.toByte()
        }
    }.getOrDefault(false)

    private fun deleteRecursively(path: Path) {
        if (Files.notExists(path)) return
        runCatching {
            Files.walk(path).use { stream ->
                stream.sorted(Comparator.reverseOrder()).forEach { Files.deleteIfExists(it) }
            }
        }
    }

    /** Strips the single leading `OUTPOST_OWNER <pid>\n` header emitted by libdsh-runtime-runner.so. */
    private class RunnerOwnerStrippingProcess(private val delegate: Process) : Process() {
        private val cleanedStdout: InputStream = HeaderStrippingStream(delegate.inputStream)

        override fun getOutputStream(): OutputStream = delegate.outputStream
        override fun getInputStream(): InputStream = cleanedStdout
        override fun getErrorStream(): InputStream = delegate.errorStream
        override fun waitFor(): Int = delegate.waitFor()
        override fun waitFor(timeout: Long, unit: TimeUnit): Boolean = delegate.waitFor(timeout, unit)
        override fun exitValue(): Int = delegate.exitValue()
        override fun isAlive(): Boolean = delegate.isAlive
        override fun destroy() {
            runCatching { delegate.outputStream.close() }
            delegate.destroy()
        }
        override fun destroyForcibly(): Process {
            runCatching { delegate.outputStream.close() }
            delegate.destroyForcibly()
            return this
        }
    }

    private class HeaderStrippingStream(source: InputStream) : InputStream() {
        private val stream = PushbackInputStream(source, 96)
        private var headerChecked = false

        private fun checkHeader() {
            if (headerChecked) return
            headerChecked = true
            val buf = ByteArray(64)
            var count = 0
            while (count < buf.size) {
                val b = stream.read()
                if (b < 0) break
                buf[count++] = b.toByte()
                if (b == '\n'.code) break
            }
            if (count == 0) return
            val line = String(buf, 0, count, Charsets.UTF_8)
            if (!OWNER_HEADER_REGEX.matches(line)) {
                stream.unread(buf, 0, count)
            }
        }

        override fun read(): Int {
            checkHeader()
            return stream.read()
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            checkHeader()
            return stream.read(b, off, len)
        }

        override fun close() {
            stream.close()
        }
    }

    companion object {
        private const val PREFS = "rurea-sandbox"
        private const val KEY_NETWORK_ALLOWED = "networkAllowed"
        private const val KEY_TIMEOUT_PROFILE = "timeoutProfile"
        private const val KEY_MANIFEST = "manifest"
        private const val KEY_LOGS = "logs"
        private val OWNER_HEADER_REGEX = Regex("^OUTPOST_OWNER [1-9][0-9]{0,9}\\r?\\n$")
        private val WORKSPACE_TOKEN_REGEX = Regex("(?<![A-Za-z0-9_.-])/workspace(?=$|[/\\s'\"`;|&)>])")

        @Volatile private var instance: AndroidLinuxSandbox? = null

        fun get(context: Context): AndroidLinuxSandbox =
            instance ?: synchronized(this) {
                instance ?: AndroidLinuxSandbox(context.applicationContext).also { instance = it }
            }
    }
}
