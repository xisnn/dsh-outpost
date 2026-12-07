package com.dshpocket.agent

import android.app.Activity
import android.content.Intent
import android.net.Uri
import com.dshpocket.agent.core.SandboxPackManifest
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** React Native bridge for the optional app-private Linux sandbox pack. */
class LinuxSandboxModule(private val react: ReactApplicationContext) : ReactContextBaseJavaModule(react) {
    override fun getName(): String = "RureaSandbox"

    private val worker = Executors.newSingleThreadExecutor()
    private val cancelled = AtomicBoolean(false)
    private val sandbox by lazy { AndroidLinuxSandbox.get(react) }
    private var picker: Pair<SandboxPackManifest, Promise>? = null

    @ReactMethod
    fun status(promise: Promise) = worker.execute {
        runCatching { sandbox.statusJson().toString() }
            .onSuccess(promise::resolve)
            .onFailure { promise.reject("SANDBOX_STATUS", it.message, it) }
    }

    @ReactMethod
    fun cancel() {
        cancelled.set(true)
        sandbox.manager.abortActiveDownload()
    }

    /** Stable aliases used by the settings surface. */
    @ReactMethod fun sandboxStatus(promise: Promise) = status(promise)

    @ReactMethod fun sandboxOpenTerminal(palette: ReadableMap, dark: Boolean, promise: Promise) = worker.execute {
        runCatching {
            check(!sandbox.isPaused()) { "RUREA_PAUSED" }
            check(sandbox.manager.installedManifest() != null) { "SANDBOX_NOT_INSTALLED" }
            check(sandbox.executionAvailable()) { "SANDBOX_ISOLATION_UNAVAILABLE" }
            val activity = requireNotNull(react.currentActivity)
            val intent = Intent(activity, SandboxTerminalActivity::class.java).putExtra("dark", dark).addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION)
            for (name in listOf("bg", "card", "ink", "secondary", "brand", "onBrand", "danger")) {
                val value = palette.getString(name) ?: continue
                if (value.matches(Regex("#[0-9a-fA-F]{6}"))) intent.putExtra(name, value)
            }
            activity.runOnUiThread { runCatching { activity.startActivity(intent) }.onSuccess { promise.resolve(true) }
                .onFailure { promise.reject("SANDBOX_TERMINAL", it.message, it) } }
        }.onFailure { promise.reject("SANDBOX_TERMINAL", it.message, it) }
        Unit
    }

    @ReactMethod
    fun sandboxCancelDownload(promise: Promise) {
        cancelled.set(true)
        sandbox.manager.abortActiveDownload()
        promise.resolve(true)
    }

    @ReactMethod
    fun sandboxUninstallPack(promise: Promise) = uninstall(promise)

    @ReactMethod
    fun sandboxResetBuiltIn(promise: Promise) = worker.execute {
        runCatching { sandbox.resetBuiltIn().toString() }
            .onSuccess(promise::resolve)
            .onFailure { promise.reject("SANDBOX_RESET", it.message, it) }
    }

    @ReactMethod
    fun sandboxSetNetworkAllowed(enabled: Boolean, promise: Promise) = worker.execute {
        runCatching { sandbox.setNetworkAllowed(enabled).toString() }
            .onSuccess(promise::resolve)
            .onFailure { promise.reject("SANDBOX_SETTINGS", it.message, it) }
    }

    @ReactMethod
    fun sandboxSetTimeoutProfile(profile: String, promise: Promise) = worker.execute {
        runCatching { sandbox.setTimeoutProfile(profile).toString() }
            .onSuccess(promise::resolve)
            .onFailure { promise.reject("SANDBOX_SETTINGS", it.message, it) }
    }

    @ReactMethod
    fun sandboxLogs(promise: Promise) {
        promise.resolve(sandbox.logsJson())
    }

    @ReactMethod
    fun sandboxSelfTest(promise: Promise) = worker.execute {
        runCatching { sandbox.selfTest().toString() }
            .onSuccess(promise::resolve)
            .onFailure { promise.reject("SANDBOX_SELF_TEST", it.message, it) }
    }

    @ReactMethod
    fun uninstall(promise: Promise) = worker.execute {
        runCatching { sandbox.uninstall().toString() }
            .onSuccess(promise::resolve)
            .onFailure { promise.reject("SANDBOX_UNINSTALL", it.message, it) }
    }

    @ReactMethod
    fun installPack(rawManifest: String, local: Boolean, promise: Promise) {
        cancelled.set(false)
        if (local) {
            worker.execute {
                val parsed = runCatching { sandbox.resolveManifest(rawManifest) }.getOrElse {
                    promise.reject("SANDBOX_MANIFEST", it.message ?: "invalid sandbox manifest", it)
                    return@execute
                }
                val activity = react.currentActivity
                if (activity == null) {
                    promise.reject("SANDBOX_PICKER", "activity unavailable")
                    return@execute
                }
                picker = parsed to promise
                activity.runOnUiThread {
                    runCatching {
                        activity.startActivityForResult(
                            Intent(Intent.ACTION_OPEN_DOCUMENT)
                                .addCategory(Intent.CATEGORY_OPENABLE)
                                .setType("application/zip"),
                            REQUEST_PICK,
                        )
                    }.onFailure { err ->
                        picker = null
                        promise.reject("SANDBOX_PICKER", err.message, err)
                    }
                }
            }
            return
        }
        worker.execute {
            runCatching {
                val parsed = sandbox.resolveManifest(rawManifest)
                val url = parsed.downloadUrl ?: throw IllegalArgumentException("SANDBOX_DOWNLOAD_URL_REQUIRED")
                sandbox.manager.download(
                    uri = URI(url),
                    expected = parsed,
                    onProgress = { bytes, total -> emitProgress(bytes, total) },
                    cancelled = { cancelled.get() },
                )
                sandbox.verifyInstalled().toString()
            }.onSuccess(promise::resolve)
                .onFailure { promise.reject("SANDBOX_INSTALL", it.message, it) }
        }
    }

    @ReactMethod
    fun sandboxDownloadPack(rawManifest: String?, promise: Promise) {
        val raw = rawManifest?.takeIf { it.isNotBlank() } ?: sandbox.manifestSource()
        if (raw.isNullOrBlank()) {
            promise.reject("SANDBOX_MANIFEST_REQUIRED", "请先填写扩展包清单地址或 JSON")
            return
        }
        installPack(raw, false, promise)
    }

    @ReactMethod
    fun sandboxImportPack(rawManifest: String?, promise: Promise) {
        val raw = rawManifest?.takeIf { it.isNotBlank() } ?: sandbox.manifestSource()
        if (raw.isNullOrBlank()) {
            promise.reject("SANDBOX_MANIFEST_REQUIRED", "请先填写扩展包清单（含预期 SHA-256）")
            return
        }
        installPack(raw, true, promise)
    }

    @ReactMethod
    fun sandboxImportPackUri(uriString: String, rawManifest: String?, promise: Promise) = worker.execute {
        runCatching {
            val parsed = sandbox.resolveManifest(rawManifest)
            val uri = Uri.parse(uriString)
            val input = requireNotNull(react.contentResolver.openInputStream(react.externalDocument(uri))) { "无法读取所选文件" }
            sandbox.manager.importSaf(input, parsed) { bytes, total -> emitProgress(bytes, total) }
            sandbox.verifyInstalled().toString()
        }.onSuccess(promise::resolve)
            .onFailure { promise.reject("SANDBOX_IMPORT", it.message, it) }
    }

    @ReactMethod
    fun sandboxConfigurePack(rawManifest: String, promise: Promise) = worker.execute {
        runCatching { sandbox.saveManifestSource(rawManifest).toString() }
            .onSuccess(promise::resolve)
            .onFailure { promise.reject("SANDBOX_MANIFEST", it.message, it) }
    }

    @ReactMethod
    fun exec(command: String, timeoutMs: Double, networkAllowed: Boolean, unattended: Boolean, promise: Promise) =
        promise.reject("SANDBOX_EXEC_APPROVAL_REQUIRED", "请通过当前对话的沙箱工具提交命令，以应用审批设置。")

    @ReactMethod
    fun sandboxExec(command: String, timeoutMs: Double, networkAllowed: Boolean, unattended: Boolean, promise: Promise) =
        exec(command, timeoutMs, networkAllowed, unattended, promise)

    private fun emitProgress(bytes: Long, total: Long) {
        runCatching {
            react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(
                    "rureaSandboxProgress",
                    Arguments.createMap().apply {
                        putDouble("bytes", bytes.toDouble())
                        putDouble("total", total.toDouble())
                    },
                )
        }
    }

    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != REQUEST_PICK) return
            val selected = picker ?: return
            picker = null
            if (resultCode != Activity.RESULT_OK || data?.data == null) {
                selected.second.reject("SANDBOX_IMPORT_CANCELLED", "已取消选择文件")
                return
            }
            val uri: Uri = data.data!!
            worker.execute {
                runCatching {
                    val input = requireNotNull(react.contentResolver.openInputStream(react.externalDocument(uri))) { "无法读取所选文件" }
                    sandbox.manager.importSaf(input, selected.first) { bytes, total -> emitProgress(bytes, total) }
                    sandbox.verifyInstalled().toString()
                }.onSuccess(selected.second::resolve)
                    .onFailure { selected.second.reject("SANDBOX_IMPORT", it.message, it) }
            }
        }
    }

    init {
        react.addActivityEventListener(listener)
    }

    override fun invalidate() {
        react.removeActivityEventListener(listener)
        sandbox.manager.abortActiveDownload()
        worker.shutdownNow()
        super.invalidate()
    }

    companion object {
        private const val REQUEST_PICK = 25409
    }
}

class LinuxSandboxPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(LinuxSandboxModule(context))
    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
