package com.dshpocket.agent.background

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.os.PowerManager
import android.provider.Settings
import android.view.WindowManager
import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.PixelFormat
import android.media.ImageReader
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import com.dshpocket.BuildConfig
import com.dshpocket.agent.OutpostAccessibilityService
import com.dshpocket.agent.PhoneBridge
import com.dshpocket.agent.AgentSettingsStore
import com.dshpocket.agent.BackgroundAudioController
import com.dshpocket.agent.core.AccessibilityKeepalivePolicy
import com.dshpocket.agent.core.AppCatalog
import com.dshpocket.agent.core.AppShortcutPolicy
import com.dshpocket.agent.core.AppAccessPolicy
import com.dshpocket.agent.core.BackgroundDirectInputPolicy
import com.dshpocket.agent.background.adb.AdbClient
import com.dshpocket.agent.background.adb.AdbKey
import com.dshpocket.agent.background.adb.AdbMdnsDiscovery
import com.dshpocket.agent.background.adb.AdbPairingClient
import org.json.JSONObject
import rikka.shizuku.Shizuku
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * App-side owner of the experimental background display.
 *
 * The Surface and all frames stay in this process (ImageReader), while a
 * Shizuku UserService running as shell creates the display and launches the
 * component onto it. The controller is lazy: no Shizuku code runs until the
 * experiment screen asks for status/start.
 */
class BackgroundDisplayController private constructor(
    private val react: Context,
) {
    companion object {
        private const val REQUEST_PERMISSION = 4401
        private const val PREVIEW_WIDTH = 360
        private const val VISION_MAX_SIDE_PX = 1280
        private const val TAG = "DshBackgroundDisplay"
        private const val MAX_RETRIES = 3
        private const val STATUS_REFRESH_MS = 2_500L
        private const val PACKAGE_REFRESH_MS = 30_000L
        private const val REPAIR_RECONNECT_COOLDOWN_MS = 5_000L
        private const val SHIZUKU_PACKAGE = "moe.shizuku.privileged.api"
        private const val MESSAGE_PERMISSION_REVOKED =
            "Shizuku 权限已被撤销，请在 Shizuku 中重新授权"
        private const val MESSAGE_PERMISSION_REQUIRED = "尚未获得 Shizuku 权限，请先授权"
        private val FAILURE_STATES = setOf(
            "unsupported",
            "shizuku_not_running",
            "wireless_setup_required",
            "wireless_connect_required",
            "permission_required",
            "permission_denied",
            "permission_revoked",
            "error",
            "disconnected",
            "stopped",
            "not_running",
        )

        private enum class BackendMode {
            NONE,
            BUILTIN,
            SHIZUKU,
        }

        @Volatile
        private var instance: BackgroundDisplayController? = null

        fun get(react: Context): BackgroundDisplayController =
            instance ?: synchronized(this) {
                instance ?: BackgroundDisplayController(react.applicationContext).also { instance = it }
            }

        internal fun activePairingGuide() = instance?.takeIf { it.pairingGuideActive }

        fun onAccessibilityBindingChanged() {
            val controller = instance ?: return
            controller.requestAccessibilityRepair()
            controller.onAccessibilityOverlayAvailable()
        }

        fun close(react: Context) {
            synchronized(this) {
                instance?.shutdown()
                instance = null
            }
        }

        /** Called by AgentRuntime after the queue drains; no-op if nothing is running. */
        fun stopIfRunning(): JSONObject? = instance?.stop(keepRepair = true)

        /** Used by the overlay approval card to recover a lost display. */
        fun retryIfExists(): JSONObject? = instance?.retryNow()
    }

    private val lock = Any()
    private val frameThread = HandlerThread("dsh-background-frames").apply { start() }
    private val frameHandler = Handler(frameThread.looper)
    private val mainHandler = Handler(android.os.Looper.getMainLooper())
    // Shizuku probes and UserService IPC run on this worker. Keep the bind
    // timeout on the main handler so it can fire even if Binder blocks.
    private val bindThread = HandlerThread("dsh-background-bind").apply { start() }
    private val bindHandler = Handler(bindThread.looper)
    private val daemonExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "dsh-background-daemon").apply { isDaemon = true }
    }
    private val modeStore = BackgroundModeStore(react)
    private val adbKey by lazy { AdbKey(react) }
    private val mdns by lazy { AdbMdnsDiscovery(react, ::onMdnsUpdated) }

    private data class ShizukuStatus(
        val installed: Boolean = false,
        val running: Boolean = false,
        val granted: Boolean = false,
    )

    private data class DeviceStatus(
        val wifiConnected: Boolean = true,
        val notificationsEnabled: Boolean = true,
        val wirelessDebugging: Boolean = false,
    )

    @Volatile private var shizukuStatus = ShizukuStatus()
    @Volatile private var deviceStatus = DeviceStatus()
    @Volatile private var mdnsStatus = AdbMdnsDiscovery.State(false, null, null)
    @Volatile private var closed = false
    private val shizukuRefreshPending = java.util.concurrent.atomic.AtomicBoolean()
    private val deviceRefreshPending = java.util.concurrent.atomic.AtomicBoolean()
    @Volatile private var lastShizukuRefreshMs: Long? = null
    @Volatile private var lastDeviceRefreshMs: Long? = null
    private var lastPackageCheckMs: Long? = null // bind worker only
    private var shizukuInstalled = false // bind worker only

    @Volatile
    private var activeBackend = BackendMode.NONE

    @Volatile
    private var cachedFallbackEndpoint: AdbMdnsDiscovery.Endpoint? = null

    @Volatile
    private var attachedBinder: IBinder? = null

    @Volatile
    private var builtinDeathRecipient: IBinder.DeathRecipient? = null

    @Volatile
    private var lastBuiltinEndpoint: AdbMdnsDiscovery.Endpoint? = null

    @Volatile
    private var tcpKeepaliveActive = false

    @Volatile
    private var pairingGuideActive = false

    @Volatile
    private var lastNotifiedPairingPort = -1

    @Volatile
    internal var pairingCard: BackgroundPairingOverlay? = null
        private set
    private val submittingCode = java.util.concurrent.atomic.AtomicBoolean()
    private var pairingGuideTimeoutRunnable: Runnable? = null
    private var retryAttempts = 0
    private var retryRunnable: Runnable? = null
    private var permissionWatchRunnable: Runnable? = null
    private var bindTimeoutRunnable: Runnable? = null
    private var everConnected = modeStore.everAuthorized()

    private var service: IBackgroundDisplayService? = null
    private var reader: ImageReader? = null
    private var displayId = -1
    private var latestDisplaySize: Pair<Int, Int>? = null
    private var latestFrame: Bitmap? = null
    private var latestVisionFrame: Bitmap? = null
    private var latestVisionTimestampNs = 0L
    private var state = "idle"
    private var error: String? = null
    @Volatile private var startRequested = false
    private var startGeneration = 0L
    private var shizukuConnection: ServiceConnection? = null

    private val serviceArgs = Shizuku.UserServiceArgs(
        ComponentName(react.packageName, BackgroundDisplayUserService::class.java.name),
    )
        .daemon(false)
        .processNameSuffix("background")
        .debuggable(BuildConfig.DEBUG)
        .version(3)

    private val binderReceived = Shizuku.OnBinderReceivedListener {
        refreshShizukuStatus()
        val currentBackend = synchronized(lock) {
            if (activeBackend != BackendMode.BUILTIN &&
                state in setOf("idle", "shizuku_stopped", "shizuku_not_running", "wireless_setup_required")
            ) {
                state = "shizuku_ready"
            }
            activeBackend
        }
        if (currentBackend != BackendMode.BUILTIN && startRequested &&
            synchronized(lock) { state != "starting" } && resolveConnectEndpoint() == null
        ) {
            maybeBind()
            ensurePermissionWatch()
        }
    }

    private val binderDead = Shizuku.OnBinderDeadListener {
        refreshShizukuStatus()
        synchronized(lock) {
            if (activeBackend != BackendMode.SHIZUKU) return@OnBinderDeadListener
            cancelPermissionWatch()
            cancelBindTimeout()
            service = null
            activeBackend = BackendMode.NONE
            state = "shizuku_stopped"
            error = "Shizuku 已停止；启动后会自动恢复"
            closeReaderLocked()
            displayId = -1
            PhoneBridge.clearBackgroundDisplay()
        }
        scheduleRetry("Shizuku 已停止")
    }

    private val permissionResult = Shizuku.OnRequestPermissionResultListener { requestCode, grantResult ->
        if (requestCode != REQUEST_PERMISSION) return@OnRequestPermissionResultListener
        refreshShizukuStatus()
        if (!startRequested || activeBackend == BackendMode.BUILTIN) return@OnRequestPermissionResultListener
        if (grantResult == PackageManager.PERMISSION_GRANTED) {
            synchronized(lock) { error = null }
            retryAttempts = 0
            cancelRetry()
            if (startRequested) maybeBind()
            ensurePermissionWatch()
        } else {
            retryAttempts = 0
            cancelRetry()
            synchronized(lock) {
                state = "permission_denied"
                error = "未获得 Shizuku 权限；可稍后重新授权"
            }
            ensurePermissionWatch()
        }
    }

    private fun newShizukuConnection() = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            bindHandler.post { onShizukuServiceConnected(this, binder) }
        }

        override fun onServiceDisconnected(name: ComponentName) {
            bindHandler.post { onShizukuServiceDisconnected(this) }
        }
    }

    private fun onShizukuServiceConnected(connection: ServiceConnection, binder: IBinder) {
        synchronized(lock) {
            if (shizukuConnection !== connection || activeBackend != BackendMode.SHIZUKU) return
            cancelBindTimeout()
        }
        if (!binder.pingBinder()) {
            fail("UserService binder 无效", IllegalStateException("invalid binder"))
            return
        }
        val current = refreshShizukuStatus()
        if (!current.granted) {
            // A late bind callback after revocation must not create a display.
            if (current.running) markPermissionRevoked()
            return
        }
        val remote = IBackgroundDisplayService.Stub.asInterface(binder)
        synchronized(lock) {
            if (shizukuConnection !== connection || activeBackend != BackendMode.SHIZUKU) return
            service = remote
        }
        runCatching { createDisplay(remote) }.onFailure { fail("后台屏创建失败", it) }
    }

    private fun onShizukuServiceDisconnected(connection: ServiceConnection) {
        if (synchronized(lock) { shizukuConnection !== connection }) return
        val current = refreshShizukuStatus()
        val permissionLost = current.running && !current.granted
        synchronized(lock) {
            if (shizukuConnection !== connection || activeBackend != BackendMode.SHIZUKU) return
            cancelBindTimeout()
            service = null
            activeBackend = BackendMode.NONE
            displayId = -1
            closeReaderLocked()
            state = if (permissionLost) "permission_revoked" else "disconnected"
            error = if (permissionLost) MESSAGE_PERMISSION_REVOKED else "Shizuku UserService 已断开"
            PhoneBridge.clearBackgroundDisplay()
        }
        if (permissionLost) {
            cancelRetry()
            ensurePermissionWatch()
        } else {
            scheduleRetry("Shizuku UserService 已断开")
        }
    }

    init {
        bindHandler.post {
            runCatching {
                Shizuku.addBinderReceivedListenerSticky(binderReceived, bindHandler)
                Shizuku.addBinderDeadListener(binderDead, bindHandler)
                Shizuku.addRequestPermissionResultListener(permissionResult, bindHandler)
                refreshShizukuStatus()
            }.onFailure {
                synchronized(lock) {
                    if (!closed && state == "idle") {
                        state = "error"
                        error = "Shizuku API 初始化失败：${it.message}"
                    }
                }
            }
        }
    }

    fun status(): JSONObject {
        maybeRefreshShizukuAsync()
        maybeRefreshDeviceStatusAsync()
        val mdnsState = mdnsStatus
        val keepaliveEnabled = modeStore.tcpKeepaliveEnabled()
        val resolvedConnect = (mdnsState.connect ?: cachedFallbackEndpoint)
            ?.takeIf { keepaliveEnabled || it.port != 5555 }
        val shizuku = shizukuStatus
        val device = deviceStatus
        val paired = modeStore.builtinPaired()
        val repair = currentRepairStatus(paired)

        return synchronized(lock) {
            val builtinConnected = activeBackend == BackendMode.BUILTIN && service != null
            val permissionGranted = builtinConnected || shizuku.granted
            val backend = when {
                service != null && activeBackend == BackendMode.BUILTIN -> "builtin"
                service != null && activeBackend == BackendMode.SHIZUKU -> "shizuku"
                resolvedConnect != null -> "builtin"
                shizuku.running -> "shizuku"
                else -> "none"
            }
            JSONObject()
                .put("supported", Build.VERSION.SDK_INT >= 31)
                .put("installed", shizuku.installed)
                .put("shizukuRunning", shizuku.running)
                .put("permissionGranted", permissionGranted)
                .put("connected", service != null)
                .put("displayId", displayId)
                .put("frameAvailable", latestFrame != null)
                .put("state", state)
                .put("error", error ?: JSONObject.NULL)
                .put("backend", backend)
                .put("accessibilityRepairStatus", repair.state)
                .put("accessibilityRepairAttempts", repair.attempts)
                .put("builtinAvailable", resolvedConnect != null)
                .put("builtinPaired", paired)
                .put("pairingPort", mdnsState.pairing?.port ?: -1)
                .put("pairingHost", mdnsState.pairing?.host ?: "")
                .put("connectPort", resolvedConnect?.port ?: -1)
                .put("connectHost", resolvedConnect?.host ?: "")
                .put("discovering", mdnsState.discovering)
                .put("wifiConnected", device.wifiConnected)
                .put("tcpKeepaliveEnabled", keepaliveEnabled)
                .put("tcpKeepaliveActive", tcpKeepaliveActive)
                .put("pairingGuideActive", pairingGuideActive)
                .put("notificationsEnabled", device.notificationsEnabled)
                .put("wirelessDebugging", device.wirelessDebugging)
        }
    }

    fun setTcpKeepaliveEnabled(enabled: Boolean): JSONObject {
        modeStore.setTcpKeepaliveEnabled(enabled)
        BackgroundDisplayBinderProvider.syncAccessibilityRepairConfig(react)
        maybeRefreshDeviceStatusAsync()
        return status()
    }

    fun startDiscovery(): JSONObject {
        mdns.start()
        refreshLocalEndpointsAsync()
        return status()
    }

    fun stopDiscovery(): JSONObject {
        if (!pairingGuideActive) {
            mdns.stop()
        }
        return status()
    }

    internal fun detachCard(card: BackgroundPairingOverlay) {
        if (card === pairingCard) pairingCard = null
    }

    // Main thread only. Prefers TYPE_ACCESSIBILITY_OVERLAY first because Android 12+ / HyperOS
    // System Settings sets HIDE_NON_SYSTEM_OVERLAY_WINDOWS and hides TYPE_APPLICATION_OVERLAY,
    // whereas TYPE_ACCESSIBILITY_OVERLAY stays visible & interactive over the pairing dialog.
    internal fun openPairingInput(activity: Activity? = null, expand: Boolean = true): Boolean {
        if (!pairingGuideActive) return false
        val a11yContext = OutpostAccessibilityService.activeOverlayContext()
        val existing = pairingCard
        if (existing != null && a11yContext != null &&
            existing.windowType != WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY
        ) {
            pairingCard = null
            existing.dismiss()
        }
        if (pairingCard == null) {
            fun show(host: Context, windowType: Int = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY) =
                runCatching {
                    BackgroundPairingOverlay(host, this, windowType).apply {
                        show()
                        updatePort(lastNotifiedPairingPort)
                    }
                }.onFailure { err ->
                    Log.w(TAG, "pairing overlay show failed (type=$windowType, act=${host is Activity}): ${err.message}")
                }.getOrNull()

            val canDraw = Build.VERSION.SDK_INT >= 26 && Settings.canDrawOverlays(react)
            pairingCard = when {
                a11yContext != null ->
                    show(a11yContext, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY)
                        ?: if (canDraw) show(react, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY) else null
                canDraw -> show(react, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY)
                else -> null
            } ?: activity?.let { show(it) }
        }
        if (expand) pairingCard?.expand()
        if (activity != null && pairingCard?.context !== activity) activity.finish()
        return pairingCard != null
    }

    private fun onAccessibilityOverlayAvailable() {
        if (!pairingGuideActive || OutpostAccessibilityService.activeOverlayContext() == null) return
        mainHandler.post {
            if (!pairingGuideActive) return@post
            val current = pairingCard
            if (current == null || current.windowType != WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY) {
                openPairingInput(expand = false)
            }
        }
    }

    private fun endPairingGuide() {
        cancelPairingGuideTimeout()
        pairingGuideActive = false
        lastNotifiedPairingPort = -1
        val staleCard = pairingCard
        pairingCard = null
        if (staleCard != null) {
            mainHandler.post { staleCard.dismiss() }
        }
        BackgroundPairingNotification.dismiss(react)
    }

    fun startPairingGuide(): JSONObject {
        val staleCard = pairingCard
        pairingCard = null
        pairingGuideActive = true
        lastNotifiedPairingPort = -1
        schedulePairingGuideTimeout()
        mainHandler.post {
            staleCard?.dismiss()
            openPairingInput(expand = false)
        }
        mdns.start()
        refreshLocalEndpointsAsync()
        val currentPairing = mdns.currentState().pairing
        if (currentPairing != null && currentPairing.port > 0) {
            lastNotifiedPairingPort = currentPairing.port
            mainHandler.post { pairingCard?.updatePort(lastNotifiedPairingPort) }
            BackgroundPairingNotification.showPortReadyForInput(react, currentPairing.port)
        } else {
            BackgroundPairingNotification.showWaitingForDialog(react, isWifiConnected())
        }
        return status()
    }

    fun stopPairingGuide(): JSONObject {
        endPairingGuide()
        return status()
    }

    fun submitNotificationPairCode(rawCode: String, onComplete: (() -> Unit)? = null) {
        if (!pairingGuideActive || !submittingCode.compareAndSet(false, true)) {
            onComplete?.invoke()
            return
        }
        daemonExecutor.execute {
            try {
                if (!pairingGuideActive) return@execute
                // Android may show the pairing dialog before advertising it on the local network.
                // Accept "123456", "123456 37223", or "123456:37223", and fall back to read-only dialog port.
                val parts = rawCode.trim().split(Regex("[\\s:：,，/]+"), limit = 2).filter { it.isNotEmpty() }
                val cleaned = parts.firstOrNull().orEmpty()
                val suppliedPort = parts.getOrNull(1)?.toIntOrNull()?.takeIf { it in 1..65535 }
                val pairingPort = suppliedPort
                    ?: mdns.currentState().pairing?.port
                    ?: lastNotifiedPairingPort.takeIf { it > 0 }
                    ?: OutpostAccessibilityService.readSettingsPairingDialog()?.port
                    ?: -1
                if (cleaned.length != 6 || !cleaned.all { it in '0'..'9' } ||
                    (parts.size > 1 && suppliedPort == null) || pairingPort <= 0) {
                    mainHandler.post { openPairingInput() }
                    BackgroundPairingNotification.showPortReadyForInput(
                        react, pairingPort, "请核对配对码和端口，或点此通知手填",
                    )
                    return@execute
                }

                BackgroundPairingNotification.showSubmitting(react)
                pairWireless(cleaned, pairingPort)

                // Wait briefly for NsdManager / local probe to expose the Wireless Debugging connect port.
                val deadline = android.os.SystemClock.elapsedRealtime() + 2_500L
                var connectEp: AdbMdnsDiscovery.Endpoint? = null
                while (android.os.SystemClock.elapsedRealtime() < deadline) {
                    connectEp = discoverOrProbeConnectEndpoint()
                    if (connectEp != null) break
                    Thread.sleep(150)
                }

                val connectedStatus = connectBuiltin(connectEp?.port ?: -1)
                val ready = connectedStatus.optBoolean("connected") &&
                    connectedStatus.optInt("displayId", -1) > 0
                if (ready || modeStore.builtinPaired()) {
                    endPairingGuide()
                    BackgroundPairingNotification.showSuccess(
                        react,
                        tcpKeepaliveActive = connectedStatus.optBoolean("tcpKeepaliveEnabled") &&
                            connectedStatus.optBoolean("tcpKeepaliveActive"),
                    )
                } else {
                    val errText = if (connectedStatus.isNull("error")) "" else connectedStatus.optString("error")
                    mainHandler.post { pairingCard?.retry() }
                    BackgroundPairingNotification.showPortReadyForInput(
                        react,
                        pairingPort,
                        errText.ifBlank { "配对未完成，请核对当前弹窗上的 6 位配对码重试" },
                    )
                }
            } catch (t: Throwable) {
                if (!pairingGuideActive) return@execute
                mainHandler.post { pairingCard?.retry() }
                BackgroundPairingNotification.showPortReadyForInput(
                    react, lastNotifiedPairingPort, "请核对当前弹窗上的配对码与端口，点此通知手填",
                )
            } finally {
                submittingCode.set(false)
                onComplete?.invoke()
            }
        }
    }

    private fun schedulePairingGuideTimeout() {
        cancelPairingGuideTimeout()
        val runnable = Runnable { if (pairingGuideActive) endPairingGuide() }
        synchronized(lock) { pairingGuideTimeoutRunnable = runnable }
        mainHandler.postDelayed(runnable, 5 * 60_000L)
    }

    private fun cancelPairingGuideTimeout() {
        val runnable = synchronized(lock) {
            val cur = pairingGuideTimeoutRunnable
            pairingGuideTimeoutRunnable = null
            cur
        }
        if (runnable != null) mainHandler.removeCallbacks(runnable)
    }

    private fun isWifiConnected(): Boolean = runCatching {
        val cm = react.getSystemService(ConnectivityManager::class.java) ?: return@runCatching false
        @Suppress("DEPRECATION")
        cm.allNetworks.any { network ->
            cm.getNetworkCapabilities(network)
                ?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
        }
    }.getOrDefault(false)

    private fun areNotificationsAllowed(): Boolean = runCatching {
        val managerEnabled = react.getSystemService(NotificationManager::class.java)
            ?.areNotificationsEnabled() != false
        val postGranted = if (Build.VERSION.SDK_INT >= 33) {
            react.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        managerEnabled && postGranted
    }.getOrDefault(true)

    fun pairWireless(pairCode: String, explicitPort: Int = -1): JSONObject {
        val cleaned = pairCode.filter { it.isDigit() }
        require(cleaned.length == 6) { "请输入 6 位数字无线调试配对码" }

        val mdnsState = mdns.currentState()
        val targetPort = if (explicitPort > 0) explicitPort else (mdnsState.pairing?.port ?: -1)
        check(targetPort > 0) {
            "未检测到无线调试配对端口；请保持系统「使用配对码配对设备」弹窗开启，或手动填写配对端口"
        }
        val targetHost = mdnsState.pairing?.host?.ifBlank { "127.0.0.1" } ?: "127.0.0.1"

        AdbPairingClient(targetHost, targetPort, cleaned, adbKey).start()
        modeStore.setBuiltinPaired(true)
        synchronized(lock) {
            error = null
            if (state in setOf("wireless_setup_required", "wireless_connect_required", "shizuku_not_running", "error")) {
                state = "idle"
            }
        }
        refreshLocalEndpointsBlocking()
        return status()
    }

    fun connectBuiltin(explicitPort: Int = -1): JSONObject {
        require(explicitPort != 5555 || modeStore.tcpKeepaliveEnabled()) {
            "5G 保活已关闭，请使用无线调试连接端口"
        }
        if (Build.VERSION.SDK_INT < 31) {
            synchronized(lock) { state = "unsupported"; error = "需要 Android 12 及以上" }
            return status()
        }
        retryAttempts = 0
        cancelRetry()
        synchronized(lock) {
            startRequested = true
            error = null
        }

        val currentService = synchronized(lock) { service }
        if (currentService != null && synchronized(lock) { activeBackend == BackendMode.BUILTIN }) {
            if (synchronized(lock) { displayId } <= 0) {
                bindHandler.post {
                    runCatching { createDisplay(currentService) }.onFailure { fail("后台屏创建失败", it) }
                }
            }
            return status()
        }

        val endpoint = if (explicitPort > 0) {
            AdbMdnsDiscovery.Endpoint("127.0.0.1", explicitPort, "manual-$explicitPort")
        } else {
            discoverOrProbeConnectEndpoint()
        }
        if (endpoint == null) {
            val wifiOn = isWifiConnected()
            val keepaliveEnabled = modeStore.tcpKeepaliveEnabled()
            synchronized(lock) {
                state = if (modeStore.builtinPaired()) {
                    "wireless_connect_required"
                } else {
                    "wireless_setup_required"
                }
                error = when {
                    !wifiOn && !keepaliveEnabled ->
                        "5G 保活已关闭；请连接 Wi-Fi 并开启系统「无线调试」，也可使用 Shizuku"
                    modeStore.builtinPaired() && !wifiOn ->
                        "当前处于移动数据（未连接 Wi-Fi）且本机 5555 保活尚未激活；请先连一次 Wi-Fi 开启系统「无线调试」，激活后切回 5G 也能继续用"
                    modeStore.builtinPaired() ->
                        "未检测到本地无线调试端口；请打开系统「无线调试」开关或填写连接端口"
                    !wifiOn ->
                        "首次免电脑激活副屏需先连接 Wi-Fi，再点「通知栏配对 · 打开无线调试设置」输入 6 位码；激活后切回 5G 也能继续用"
                    else ->
                        "请点「通知栏配对 · 打开无线调试设置」，在通知栏直接输入系统 6 位配对码完成激活"
                }
            }
            return status()
        }

        maybeBindBuiltin(endpoint)
        return waitForReadyOrFailure(timeoutMs = 8_000L)
    }

    fun start(requestPermission: Boolean = true): JSONObject {
        if (Build.VERSION.SDK_INT < 31) {
            synchronized(lock) { state = "unsupported"; error = "需要 Android 12 及以上" }
            return status()
        }
        synchronized(lock) {
            if (closed || state == "starting" || state == "binding") return status()
            retryAttempts = 0
            cancelRetry()
            startRequested = true
            error = null
            if (service == null) state = "starting"
            val generation = startGeneration
            bindHandler.post { startOnWorker(requestPermission, generation) }
        }
        return status()
    }

    private fun isCurrentStart(generation: Long): Boolean = synchronized(lock) {
        startRequested && !closed && startGeneration == generation
    }

    private fun startOnWorker(requestPermission: Boolean, generation: Long) {
        if (!isCurrentStart(generation)) return
        val existingService = synchronized(lock) { service }
        if (existingService != null) {
            if (synchronized(lock) { displayId } <= 0) {
                runCatching { createDisplay(existingService) }.onFailure { fail("后台屏创建失败", it) }
            }
            return
        }

        // 1. Built-in backend takes priority whenever a live daemon binder or local ADB port exists.
        val liveBinder = BackgroundDisplayBinderProvider.currentLiveBinder()
        if (liveBinder != null) {
            onBuiltinBinderConnected(liveBinder)
            return
        }
        val endpoint = discoverOrProbeConnectEndpoint()
        if (!isCurrentStart(generation)) return
        if (endpoint != null && (modeStore.builtinPaired() || endpoint.port == 5555)) {
            maybeBindBuiltin(endpoint)
            return
        }
        val shizuku = refreshShizukuStatus()
        if (!isCurrentStart(generation)) return
        if (endpoint != null && !shizuku.running) {
            maybeBindBuiltin(endpoint)
            return
        }

        // 2. External Shizuku fallback (preserves legacy users & tests identically).
        if (!shizuku.running) {
            val wifiOn = isWifiConnected()
            val keepaliveEnabled = modeStore.tcpKeepaliveEnabled()
            synchronized(lock) {
                if (!isCurrentStart(generation) || state != "starting") return
                when {
                    shizuku.installed -> {
                        state = "shizuku_not_running"
                        error = "Shizuku 未运行；启动后会自动恢复，或使用「内置免 Shizuku 通道」"
                    }
                    modeStore.builtinPaired() -> {
                        state = "wireless_connect_required"
                        error = if (!wifiOn && keepaliveEnabled) {
                            "已配对，但当前未连 Wi-Fi 且本机 5555 保活未激活；请连一次 Wi-Fi 开启「无线调试」激活（之后切回 5G 也能继续用）"
                        } else {
                            "已配对，请先开启系统「无线调试」开关后再启动"
                        }
                    }
                    else -> {
                        state = "wireless_setup_required"
                        error = if (!wifiOn && keepaliveEnabled) {
                            "首次免电脑激活需先连接 Wi-Fi，在「内置免 Shizuku 通道」通过通知栏输入一次 6 位配对码（激活后切回 5G 也能继续用）"
                        } else {
                            "请先在「内置免 Shizuku 通道」通过通知栏完成一次无线调试 6 位配对，或安装 Shizuku"
                        }
                    }
                }
            }
            return
        }
        if (!shizuku.granted) {
            synchronized(lock) {
                if (!isCurrentStart(generation) || state != "starting") return
                settlePermissionStateLocked()
            }
            // A revoked permission cannot be retried away. Request a new grant
            // only from an explicit user action; a send must not pop a dialog
            // whose task will be rejected anyway.
            if (requestPermission) {
                runCatching { Shizuku.requestPermission(REQUEST_PERMISSION) }
                    .onFailure { fail("请求 Shizuku 权限失败", it) }
            }
            ensurePermissionWatch()
            return
        }
        bindShizukuOnWorker()
    }

    /**
     * Used by the chat when auto-start is enabled: wait for Shizuku without
     * popping a permission dialog. If the user grants the permission in the
     * Shizuku manager (or through the visible re-authorize button), the
     * permission watcher creates the display without another tap.
     */
    fun armAutoStart(): JSONObject {
        if (modeStore.enabled()) return start(requestPermission = false)
        return status()
    }

    /**
     * Used by startCloud when auto-start is enabled: bind/create the display
     * and wait briefly so the Run really starts on the background screen.
     * It does not request a new permission; permission states are returned
     * immediately so the caller can reject instead of degrading to the main
     * display.
     */
    fun startAndWait(timeoutMs: Long = 5_000, requestPermission: Boolean = true): JSONObject {
        start(requestPermission)
        return waitForReadyOrFailure(timeoutMs)
    }

    private fun waitForReadyOrFailure(timeoutMs: Long): JSONObject {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val next = status()
            if (next.optBoolean("connected") &&
                next.optBoolean("permissionGranted") &&
                next.optInt("displayId", -1) > 0
            ) {
                return next
            }
            if (next.optString("state") in FAILURE_STATES) return next
            try {
                Thread.sleep(100)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                break
            }
        }
        return status()
    }

    private fun onMdnsUpdated(current: AdbMdnsDiscovery.State) {
        mdnsStatus = current
        if (pairingGuideActive) {
            val pairingEp = current.pairing
            if ((pairingEp?.port ?: -1) != lastNotifiedPairingPort) {
                mainHandler.post { pairingCard?.updatePort(pairingEp?.port ?: -1) }
            }
            if (pairingEp != null && pairingEp.port > 0 && pairingEp.port != lastNotifiedPairingPort) {
                lastNotifiedPairingPort = pairingEp.port
                BackgroundPairingNotification.showPortReadyForInput(react, pairingEp.port)
            } else if (pairingEp == null && lastNotifiedPairingPort > 0) {
                lastNotifiedPairingPort = -1
                BackgroundPairingNotification.showWaitingForDialog(react, isWifiConnected())
            }
        }
        val ep = current.connect ?: return
        cachedFallbackEndpoint = ep
        if (startRequested && modeStore.builtinPaired()) {
            val empty = synchronized(lock) { service == null && state != "binding" }
            if (empty && state in setOf("wireless_connect_required", "wireless_setup_required", "idle", "stopped")) {
                maybeBindBuiltin(ep)
            }
        }
    }

    private fun maybeRefreshDeviceStatusAsync() {
        val last = lastDeviceRefreshMs
        if (closed || (last != null && SystemClock.elapsedRealtime() - last < STATUS_REFRESH_MS)) return
        if (!deviceRefreshPending.compareAndSet(false, true)) return
        try {
            daemonExecutor.execute {
                try {
                    deviceStatus = DeviceStatus(isWifiConnected(), areNotificationsAllowed(), runCatching {
                        android.provider.Settings.Global.getInt(react.contentResolver, "adb_wifi_enabled", 0) == 1
                    }.getOrDefault(false))
                    if (synchronized(lock) { service == null } && mdnsStatus.connect == null) {
                        refreshLocalEndpointsBlocking()
                    } else {
                        probeTcpKeepalive()
                    }
                } finally {
                    lastDeviceRefreshMs = SystemClock.elapsedRealtime()
                    deviceRefreshPending.set(false)
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            deviceRefreshPending.set(false)
        }
    }

    private fun refreshLocalEndpointsAsync() {
        daemonExecutor.execute {
            runCatching { refreshLocalEndpointsBlocking() }
        }
    }

    private fun refreshLocalEndpointsBlocking(): AdbMdnsDiscovery.Endpoint? {
        val tcp5555Open = probeTcpKeepalive() && modeStore.tcpKeepaliveEnabled()
        if (tcp5555Open && modeStore.builtinPaired()) {
            val ep5555 = AdbMdnsDiscovery.Endpoint("127.0.0.1", 5555, "local-tcp-5555")
            cachedFallbackEndpoint = ep5555
            return ep5555
        }
        val mdnsConnect = mdns.currentState().connect
        if (mdnsConnect != null) {
            cachedFallbackEndpoint = mdnsConnect
            return mdnsConnect
        }
        val candidates = linkedSetOf<Int>()
        val lastPort = modeStore.lastConnectPort()
        if (lastPort > 0 && lastPort != 5555) candidates.add(lastPort)
        if (tcp5555Open) {
            val ep5555 = AdbMdnsDiscovery.Endpoint("127.0.0.1", 5555, "local-tcp-5555")
            cachedFallbackEndpoint = ep5555
            return ep5555
        }
        for (port in candidates) {
            if (AdbMdnsDiscovery.isTcpReachable("127.0.0.1", port, 180)) {
                val ep = AdbMdnsDiscovery.Endpoint("127.0.0.1", port, "local-tcp-$port")
                cachedFallbackEndpoint = ep
                return ep
            }
        }
        cachedFallbackEndpoint = null
        return null
    }

    private fun probeTcpKeepalive(): Boolean =
        AdbMdnsDiscovery.isTcpReachable("127.0.0.1", 5555, 180).also { tcpKeepaliveActive = it }

    private fun eligibleEndpoint(endpoint: AdbMdnsDiscovery.Endpoint?): AdbMdnsDiscovery.Endpoint? =
        endpoint?.takeIf { it.port != 5555 || modeStore.tcpKeepaliveEnabled() }

    private fun resolveConnectEndpoint(): AdbMdnsDiscovery.Endpoint? =
        eligibleEndpoint(mdnsStatus.connect) ?: eligibleEndpoint(cachedFallbackEndpoint)

    private fun discoverOrProbeConnectEndpoint(): AdbMdnsDiscovery.Endpoint? {
        resolveConnectEndpoint()?.let { return it }
        if (!mdns.currentState().discovering) {
            mdns.start()
        }
        val probed = runCatching {
            daemonExecutor.submit<AdbMdnsDiscovery.Endpoint?> {
                val quick = refreshLocalEndpointsBlocking()
                if (quick != null) return@submit quick
                // Give NsdManager a brief moment to resolve _adb-tls-connect._tcp on first start.
                val deadline = android.os.SystemClock.elapsedRealtime() + 450L
                while (android.os.SystemClock.elapsedRealtime() < deadline) {
                    mdns.currentState().connect?.let { return@submit it }
                    Thread.sleep(60)
                }
                mdns.currentState().connect
            }.get(800, TimeUnit.MILLISECONDS)
        }.getOrNull()
        val eligible = eligibleEndpoint(probed)
        if (eligible != null) cachedFallbackEndpoint = eligible
        return eligible
    }

    private fun maybeBindBuiltin(endpoint: AdbMdnsDiscovery.Endpoint) {
        val existingLive = BackgroundDisplayBinderProvider.currentLiveBinder()
        if (existingLive != null) {
            onBuiltinBinderConnected(existingLive)
            return
        }
        val generation = synchronized(lock) {
            if (!startRequested || closed || state == "binding" || service != null) return
            state = "binding"
            error = null
            lastBuiltinEndpoint = endpoint
            startBindTimeout("内置后台服务连接超时")
            startGeneration
        }

        daemonExecutor.execute {
            if (!isCurrentStart(generation)) return@execute
            try {
                BackgroundDisplayBinderProvider.awaitRetainedBinder(react)?.let { binder ->
                    if (isCurrentStart(generation)) onBuiltinBinderConnected(binder)
                    return@execute
                }
                // Zero-PC 5G keepalive promotion: when connected via Wireless Debugging TLS port,
                // promote adbd to also listen on loopback 127.0.0.1:5555 BEFORE spawning the daemon
                // (so adbd's TCP listener restart never kills our newly spawned daemon process).
                var launchEndpoint = endpoint
                if (modeStore.tcpKeepaliveEnabled() && endpoint.port != 5555 && !probeTcpKeepalive()) {
                    val sent = runCatching {
                        AdbClient(endpoint.host, endpoint.port, adbKey).use { client ->
                            client.connect(8_000, requireTls = true)
                            client.enableTcpip(5555, 4_000, modeStore::sendIfTcpKeepaliveEnabled)
                        }
                    }.getOrDefault(false)
                    if (sent) {
                        val tcpDeadline = SystemClock.elapsedRealtime() + 2_200L
                        while (SystemClock.elapsedRealtime() < tcpDeadline) {
                            if (probeTcpKeepalive()) {
                                launchEndpoint = AdbMdnsDiscovery.Endpoint("127.0.0.1", 5555, "local-tcp-5555")
                                break
                            }
                            Thread.sleep(120)
                        }
                    }
                }
                launchEndpoint = eligibleEndpoint(launchEndpoint) ?: eligibleEndpoint(endpoint) ?: resolveConnectEndpoint()
                    ?: error("5G 保活已关闭，请使用无线调试连接端口")

                if (!isCurrentStart(generation)) return@execute
                val pending = BackgroundDisplayBinderProvider.armPendingToken(react)
                if (pending == null) {
                    val binder = checkNotNull(BackgroundDisplayBinderProvider.peekLiveBinder()) { "内置后台服务已断开" }
                    if (isCurrentStart(generation)) onBuiltinBinderConnected(binder)
                    return@execute
                }
                val apkPath = react.applicationInfo.sourceDir
                val pkg = react.packageName
                val cmd = buildDaemonLaunchCommand(pkg, apkPath, pending.authority, pending.token)

                val usedEndpoint = try {
                    AdbClient(launchEndpoint.host, launchEndpoint.port, adbKey).use { client ->
                        client.connect(8_000, requireTls = !modeStore.tcpKeepaliveEnabled())
                        if (!isCurrentStart(generation)) return@execute
                        client.shellCommand(cmd, 8_000)
                    }
                    launchEndpoint
                } catch (primaryErr: Throwable) {
                    val fallbackEp = if (launchEndpoint.port == 5555 && endpoint.port != 5555) {
                        eligibleEndpoint(mdnsStatus.connect) ?: endpoint
                    } else {
                        null
                    }
                    if (fallbackEp == null || fallbackEp.port == launchEndpoint.port) {
                        throw primaryErr
                    }
                    AdbClient(fallbackEp.host, fallbackEp.port, adbKey).use { client ->
                        client.connect(8_000, requireTls = !modeStore.tcpKeepaliveEnabled())
                        if (!isCurrentStart(generation)) return@execute
                        client.shellCommand(cmd, 8_000)
                    }
                    fallbackEp
                }

                val remoteBinder = pending.await(8_000L)
                    ?: throw IllegalStateException("未收到内置后台守护进程的 Binder 回传")
                if (!isCurrentStart(generation)) {
                    runCatching { IBackgroundDisplayService.Stub.asInterface(remoteBinder).destroy() }
                    return@execute
                }

                modeStore.setBuiltinPaired(true)
                modeStore.setLastConnectPort(usedEndpoint.port)
                if (usedEndpoint.port == 5555) tcpKeepaliveActive = true
                cachedFallbackEndpoint = usedEndpoint
                onBuiltinBinderConnected(remoteBinder)
            } catch (t: Throwable) {
                if (!isCurrentStart(generation)) return@execute
                cancelBindTimeout()
                val rawMsg = t.message ?: t.javaClass.simpleName
                val needsPairing = t is java.io.EOFException ||
                    t is javax.net.ssl.SSLException ||
                    rawMsg.contains("rejected", ignoreCase = true)
                if (needsPairing) {
                    cancelRetry()
                    synchronized(lock) {
                        state = "wireless_setup_required"
                        error = if (endpoint.port == 5555) {
                            "请在系统的「允许 USB 调试」弹窗点击允许后再重试，或使用无线调试 6 位配对码配对"
                        } else {
                            "内置无线调试尚未配对；请在上方输入系统 6 位配对码完成一次配对"
                        }
                    }
                } else {
                    fail("内置通道启动失败", t)
                }
            }
        }
    }

    internal fun buildDaemonLaunchCommand(
        packageName: String,
        apkPath: String,
        authority: String,
        token: String,
    ): String {
        val safeApk = apkPath.replace("'", "")
        return "trap '' HUP; APK='$safeApk'; [ -r \"\$APK\" ] || APK=\$(pm path $packageName | head -n 1 | sed 's/^package://'); " +
            "CLASSPATH=\"\$APK\" app_process /system/bin --nice-name=rurea_bg_daemon " +
            "${BackgroundDisplayDaemon::class.java.name} --authority=$authority --token=$token " +
            "</dev/null >/dev/null 2>&1 & echo STARTED"
    }

    private fun onBuiltinBinderConnected(binder: IBinder) {
        cancelBindTimeout()
        if (!binder.pingBinder()) {
            fail("内置守护进程 binder 无效", IllegalStateException("dead binder"))
            return
        }
        val usable = synchronized(lock) { startRequested }
        if (!usable) return

        val recipient = IBinder.DeathRecipient { onBuiltinBinderDied(binder) }
        runCatching { binder.linkToDeath(recipient, 0) }

        val remote = IBackgroundDisplayService.Stub.asInterface(binder)
        val previous = synchronized(lock) {
            if (!startRequested || closed) return@synchronized null
            val old = attachedBinder to builtinDeathRecipient
            attachedBinder = binder
            builtinDeathRecipient = recipient
            service = remote
            activeBackend = BackendMode.BUILTIN
            old
        }
        if (previous == null) {
            runCatching { binder.unlinkToDeath(recipient, 0) }
            return
        }
        val (oldBinder, oldRecipient) = previous
        if (oldBinder != null && oldRecipient != null) {
            runCatching { oldBinder.unlinkToDeath(oldRecipient, 0) }
        }
        bindHandler.post {
            BackgroundAudioController.restoreAll(react)
            requestAccessibilityRepair()
            runCatching { createDisplay(remote) }
                .onFailure { fail("后台屏创建失败", it) }
        }
    }

    private fun onBuiltinBinderDied(binder: IBinder) {
        synchronized(lock) {
            if (attachedBinder !== binder) return
            cancelBindTimeout()
            BackgroundDisplayBinderProvider.clearActiveBinder(react, binder)
            attachedBinder = null
            builtinDeathRecipient = null
            service = null
            activeBackend = BackendMode.NONE
            displayId = -1
            closeReaderLocked()
            state = "disconnected"
            error = "内置后台服务已断开"
            PhoneBridge.clearBackgroundDisplay()
        }
        scheduleRetry("内置后台服务已断开")
    }

    fun retryNow(): JSONObject = start()

    /**
     * Turning auto-start off must also stop waiting for a grant: otherwise a
     * later grant in the Shizuku manager would silently create a display the
     * user no longer asked for. A display that is already running is kept.
     */
    fun disarmAutoStart(): JSONObject {
        synchronized(lock) {
            if (!modeStore.enabled() && service == null && displayId <= 0) return stop()
        }
        return status()
    }

    private fun scheduleRetry(reason: String) {
        if (!startRequested) return
        // Revoking the Shizuku permission is not a transient binder failure:
        // retrying cannot succeed and must not turn into a retry_exhausted
        // banner. Stop the retry loop and wait for a new grant instead.
        if (resolveConnectEndpoint() == null && eligibleEndpoint(lastBuiltinEndpoint) == null && binderAlive() && !hasPermission()) {
            cancelRetry()
            synchronized(lock) { settlePermissionStateLocked() }
            ensurePermissionWatch()
            return
        }
        synchronized(lock) {
            if (retryRunnable != null) return
            if (retryAttempts >= MAX_RETRIES) {
                state = "retry_exhausted"
                error = "$reason（已重试 $MAX_RETRIES 次）"
                return
            }
            val delayMs = (1_000L shl retryAttempts).coerceAtMost(8_000L)
            retryAttempts += 1
            state = "retrying"
            error = reason
            val runnable = object : Runnable {
                override fun run() {
                    synchronized(lock) {
                        if (retryRunnable !== this) return
                        retryRunnable = null
                    }
                    if (!startRequested) return
                    val builtinEp = resolveConnectEndpoint() ?: eligibleEndpoint(lastBuiltinEndpoint)
                    when {
                        builtinEp != null && (modeStore.builtinPaired() || builtinEp.port == 5555 || !binderAlive()) ->
                            maybeBindBuiltin(builtinEp)
                        binderAlive() -> maybeBind()
                    }
                }
            }
            retryRunnable = runnable
            mainHandler.postDelayed(runnable, delayMs)
        }
    }

    private fun cancelRetry() {
        val runnable = synchronized(lock) {
            val current = retryRunnable
            retryRunnable = null
            current
        }
        if (runnable != null) mainHandler.removeCallbacks(runnable)
    }

    private fun binderAlive(): Boolean = shizukuStatus.running

    private fun hasPermission(): Boolean = shizukuStatus.granted

    // This worker is the sole writer, including listener and timer updates.
    private fun refreshShizukuStatus(): ShizukuStatus {
        val now = SystemClock.elapsedRealtime()
        val running = runCatching { Shizuku.getBinder() != null }.getOrDefault(false)
        val granted = running && runCatching {
            Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
        }.getOrDefault(false)
        val last = lastPackageCheckMs
        if (last == null || now - last >= PACKAGE_REFRESH_MS) {
            lastPackageCheckMs = now
            shizukuInstalled = runCatching { react.packageManager.getPackageInfo(SHIZUKU_PACKAGE, 0) }.isSuccess
        }
        return ShizukuStatus(shizukuInstalled || running, running, granted).also {
            shizukuStatus = it
            lastShizukuRefreshMs = now
        }
    }

    private fun maybeRefreshShizukuAsync() {
        val last = lastShizukuRefreshMs
        if (closed || (last != null && SystemClock.elapsedRealtime() - last < STATUS_REFRESH_MS)) return
        if (!shizukuRefreshPending.compareAndSet(false, true)) return
        val posted = bindHandler.post {
            try {
                val previous = shizukuStatus
                val current = refreshShizukuStatus()
                if (activeBackend == BackendMode.SHIZUKU && previous.granted && current.running && !current.granted) {
                    markPermissionRevoked()
                }
            } finally {
                shizukuRefreshPending.set(false)
            }
        }
        if (!posted) shizukuRefreshPending.set(false)
    }

    /** Also watch for grants made in the Shizuku manager while a start is pending. */
    private fun ensurePermissionWatch(delayMs: Long = 3_000) {
        if (!startRequested) return
        synchronized(lock) {
            if (permissionWatchRunnable != null) return
            val runnable = object : Runnable {
                override fun run() {
                    synchronized(lock) {
                        if (permissionWatchRunnable === this) permissionWatchRunnable = null
                    }
                    checkPermission()
                }
            }
            permissionWatchRunnable = runnable
            bindHandler.postDelayed(runnable, delayMs)
        }
    }

    private fun cancelPermissionWatch() {
        val runnable = synchronized(lock) {
            val current = permissionWatchRunnable
            permissionWatchRunnable = null
            current
        }
        if (runnable != null) bindHandler.removeCallbacks(runnable)
    }

    private fun checkPermission() {
        if (!startRequested || activeBackend == BackendMode.BUILTIN) return
        val current = refreshShizukuStatus()
        if (!current.running) {
            // The server is gone; OnBinderReceived will resume the bind.
            synchronized(lock) {
                if (state != "stopped") {
                    state = "shizuku_not_running"
                    error = "Shizuku 未运行；启动后会自动恢复"
                }
            }
            return
        }
        if (!current.granted) {
            val active = synchronized(lock) { activeBackend == BackendMode.SHIZUKU && service != null }
            if (active) {
                markPermissionRevoked()
            } else {
                cancelRetry()
                synchronized(lock) {
                    if (state != "permission_denied") settlePermissionStateLocked()
                }
                ensurePermissionWatch()
            }
            return
        }
        val shouldBind = synchronized(lock) { service == null }
        if (shouldBind) {
            retryAttempts = 0
            cancelRetry()
            synchronized(lock) { error = null }
            maybeBind()
        }
    }

    private fun markPermissionRevoked() {
        val remote: IBackgroundDisplayService?
        val id: Int
        val connection: ServiceConnection?
        synchronized(lock) {
            if (!startRequested) return
            cancelBindTimeout()
            cancelRetry()
            remote = service
            id = displayId
            connection = shizukuConnection
            shizukuConnection = null
            service = null
            activeBackend = BackendMode.NONE
            displayId = -1
            closeReaderLocked()
            state = "permission_revoked"
            error = MESSAGE_PERMISSION_REVOKED
            retryAttempts = 0
            if (connection != null) shizukuStatus = shizukuStatus.copy(granted = false)
            PhoneBridge.clearBackgroundDisplay()
        }
        runCatching { if (remote != null && id > 0) remote.releaseDisplay(id) }
        if (connection != null) runCatching { Shizuku.unbindUserService(serviceArgs, connection, true) }
        ensurePermissionWatch()
    }

    private fun maybeBind() {
        synchronized(lock) {
            val generation = startGeneration
            bindHandler.post { if (isCurrentStart(generation)) bindShizukuOnWorker() }
        }
    }

    private fun bindShizukuOnWorker() {
        if (!startRequested || activeBackend == BackendMode.BUILTIN) return
        val shizuku = refreshShizukuStatus()
        if (!shizuku.running) {
            synchronized(lock) {
                if (state == "starting" && startRequested) {
                    state = "shizuku_not_running"
                    error = "Shizuku 未运行；启动后会自动恢复"
                }
            }
            return
        }
        if (!shizuku.granted) {
            cancelRetry()
            synchronized(lock) {
                if (!startRequested || activeBackend == BackendMode.BUILTIN) return
                if (state != "permission_denied") settlePermissionStateLocked()
            }
            ensurePermissionWatch()
            return
        }
        val current = synchronized(lock) { service }
        if (current != null) {
            if (synchronized(lock) { displayId } <= 0) {
                runCatching { createDisplay(current) }.onFailure { fail("后台屏创建失败", it) }
            }
            return
        }
        val connection = synchronized(lock) {
            if (!startRequested || state == "binding" || activeBackend == BackendMode.BUILTIN) return
            state = "binding"
            activeBackend = BackendMode.SHIZUKU
            startBindTimeout()
            shizukuConnection ?: newShizukuConnection().also { shizukuConnection = it }
        }
        runCatching { Shizuku.bindUserService(serviceArgs, connection) }
            .onFailure { fail("绑定 Shizuku UserService 失败", it) }
    }

    private fun startBindTimeout(timeoutMessage: String = "绑定 Shizuku UserService 超时") {
        cancelBindTimeout()
        val runnable = object : Runnable {
            override fun run() {
                val timedOut = synchronized(lock) {
                    if (bindTimeoutRunnable === this) bindTimeoutRunnable = null
                    if (state == "binding" && startRequested) {
                        state = "error"
                        error = timeoutMessage
                        true
                    } else {
                        false
                    }
                }
                if (timedOut) scheduleRetry(timeoutMessage)
            }
        }
        synchronized(lock) { bindTimeoutRunnable = runnable }
        mainHandler.postDelayed(runnable, 10_000)
    }

    private fun cancelBindTimeout() {
        val runnable = synchronized(lock) {
            val current = bindTimeoutRunnable
            bindTimeoutRunnable = null
            current
        }
        if (runnable != null) mainHandler.removeCallbacks(runnable)
    }

    private fun settlePermissionStateLocked() {
        state = if (everConnected) "permission_revoked" else "permission_required"
        error = if (everConnected) MESSAGE_PERMISSION_REVOKED else MESSAGE_PERMISSION_REQUIRED
        retryAttempts = 0
    }

    private fun createDisplay(remote: IBackgroundDisplayService) {
        if (synchronized(lock) { service !== remote || !startRequested || displayId > 0 }) return
        val metrics = react.resources.displayMetrics
        val width = metrics.widthPixels.coerceAtLeast(1)
        val height = metrics.heightPixels.coerceAtLeast(1)
        val dpi = metrics.densityDpi
        val imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        imageReader.setOnImageAvailableListener({ source -> onFrame(source) }, frameHandler)
        val id = try {
            remote.createDisplay(imageReader.surface, width, height, dpi).also {
                check(it > 0) { "createDisplay returned $it" }
            }
        } catch (error: Throwable) {
            imageReader.close()
            if (synchronized(lock) { service === remote && startRequested }) throw error
            return
        }
        val accepted = synchronized(lock) {
            if (service !== remote || !startRequested) return@synchronized false
            reader = imageReader
            displayId = id
            state = "running"
            error = null
            everConnected = true
            PhoneBridge.setBackgroundDisplay(
                displayId = id,
                launcher = { packageName -> launchForTool(packageName) },
                keyHandler = { key -> injectKeyForTool(key) },
                textHandler = { text -> injectTextForTool(text) },
                gestureHandler = { expectedId, touch -> injectGestureForTool(expectedId, touch) },
                shareHandler = { expectedId, pkg, action, uri, mime -> launchShareForTool(expectedId, pkg, action, uri, mime) },
                tapHandler = { expectedId, x, y -> injectTapForTool(expectedId, x, y) },
            )
            true
        }
        if (!accepted) {
            imageReader.close()
            runCatching { remote.releaseDisplay(id) }
            return
        }
        BackgroundModeStore(react).markAuthorized()
        if (pairingGuideActive) {
            endPairingGuide()
            BackgroundPairingNotification.showSuccess(react, modeStore.tcpKeepaliveEnabled() && tcpKeepaliveActive)
        }
        retryAttempts = 0
        cancelRetry()
        cancelPermissionWatch()
        cancelBindTimeout()
        // Auto-start must not land on a sensitive system screen. Contacts is a
        // safe visible default; the task can launch its real target via phone_open.
        runCatching { launchInternal(remote, id, "com.android.contacts") }
            .onFailure { Log.w(TAG, "default launch failed", it) }
    }

    fun launch(packageName: String): JSONObject {
        if (packageName in AgentSettingsStore(react).blockedPackages()) return JSONObject().put("error", AppAccessPolicy.blockedMessage(packageName))
        val remote: IBackgroundDisplayService?
        val id: Int
        synchronized(lock) {
            remote = service
            id = displayId
        }
        if (remote == null || id <= 0) {
            synchronized(lock) {
                state = "not_running"
                error = "后台屏尚未启动"
            }
            return status()
        }
        runCatching {
            val mainPackage = packageOfTask(topTaskId(android.view.Display.DEFAULT_DISPLAY))
            launchInternal(remote, id, packageName)
            BackgroundAudioController.mute(react, packageName, mainPackage)
        }
            .onFailure { fail("启动 $packageName 失败", it) }
        return status()
    }

    private fun launchInternal(remote: IBackgroundDisplayService, id: Int, packageName: String) {
        val candidates = when (packageName) {
            "com.android.contacts", "com.google.android.contacts" ->
                listOf(packageName, "com.android.contacts", "com.google.android.contacts").distinct()
            else -> listOf(packageName)
        }
        var lastError: Throwable? = null
        for (candidate in candidates) {
            val intent = react.packageManager.getLaunchIntentForPackage(candidate) ?: continue
            val component = intent.component ?: continue
            try {
                remote.launchComponent(id, component.flattenToString())
                synchronized(lock) {
                    if (service === remote && displayId == id) {
                        state = "running"
                        error = null
                    }
                }
                return
            } catch (error: Throwable) {
                lastError = error
            }
        }
        throw IllegalStateException(lastError?.message ?: "没有找到可启动的 $packageName")
    }

    private fun launchForTool(packageName: String): String {
        PhoneBridge.markBackgroundAction(react)
        val status = launch(packageName)
        // org.json optString() turns a JSON null into the literal "null";
        // check isNull so a successful launch is not reported as a failure.
        val message = if (status.isNull("error")) "" else status.optString("error", "")
        if (message.isBlank()) {
            return "OK"
        }
        return "OPEN_FAILED: $message"
    }

    internal fun hasLearningDisplay(expectedDisplayId: Int): Boolean = synchronized(lock) {
        expectedDisplayId > 0 && displayId == expectedDisplayId && service != null && state == "running"
    }

    internal fun navigateLearningDisplay(expectedDisplayId: Int, packageName: String? = null): String {
        val remote = synchronized(lock) {
            service.takeIf { hasLearningDisplay(expectedDisplayId) }
        } ?: return "BACKGROUND_DISPLAY_LOST"
        if (PhoneBridge.isCancelled()) return "CANCELLED"
        return try {
            if (packageName == null) {
                remote.injectKey(expectedDisplayId, "back")
            } else {
                val component = react.packageManager.getLaunchIntentForPackage(packageName)?.component
                    ?.takeIf { it.packageName == packageName } ?: return "APP_NOT_LAUNCHABLE"
                if (packageName in AgentSettingsStore(react).blockedPackages()) return "APP_BLOCKED"
                remote.launchComponent(expectedDisplayId, component.flattenToString())
            }
            "OK"
        } catch (_: Exception) {
            if (hasLearningDisplay(expectedDisplayId)) "EXPLORE_NAVIGATION_FAILED" else "BACKGROUND_DISPLAY_LOST"
        }
    }

    internal fun openShortcut(packageName: String, validatedUri: String, expectedDisplayId: Int): String {
        if (AppCatalog.isPaymentRestricted(packageName)) return "PAYMENT_HARD_DENIED"
        if (PhoneBridge.isSensitivePackage(packageName)) return "SHORTCUT_SENSITIVE_PACKAGE"
        if (!AppShortcutPolicy.isShellSafe(packageName, validatedUri)) return "SHORTCUT_REJECTED"
        val remote = synchronized(lock) {
            service.takeIf { expectedDisplayId > 0 && displayId == expectedDisplayId }
        } ?: return "BACKGROUND_DISPLAY_LOST"
        if (PhoneBridge.isCancelled()) return "CANCELLED"
        return try {
            val mainPackage = packageOfTask(topTaskId(android.view.Display.DEFAULT_DISPLAY))
            remote.openShortcut(expectedDisplayId, packageName, validatedUri)
            BackgroundAudioController.mute(react, packageName, mainPackage)
            "OK"
        } catch (_: Exception) {
            if (PhoneBridge.runBackgroundLost()) "BACKGROUND_DISPLAY_LOST" else "SHORTCUT_UNRESOLVED"
        }
    }

    private fun injectKeyForTool(key: String): String {
        PhoneBridge.markBackgroundAction(react)
        val remote: IBackgroundDisplayService?
        val id: Int
        synchronized(lock) {
            remote = service
            id = displayId
        }
        if (remote == null || id <= 0) return "BACKGROUND_DISPLAY_UNAVAILABLE"
        return try {
            remote.injectKey(id, key)
            "OK"
        } catch (error: Throwable) {
            "KEY_FAILED: ${error.message ?: error.javaClass.simpleName}"
        }
    }

    private fun injectTextForTool(text: String): String {
        PhoneBridge.markBackgroundAction(react)
        val remote: IBackgroundDisplayService?
        val id: Int
        synchronized(lock) {
            remote = service
            id = displayId
        }
        if (remote == null || id <= 0) return "BACKGROUND_DISPLAY_UNAVAILABLE"
        return try {
            remote.injectText(id, text)
            "OK"
        } catch (error: Throwable) {
            "TEXT_FAILED: ${error.message ?: error.javaClass.simpleName}"
        }
    }

    private fun injectGestureForTool(expectedId: Int, touch: com.dshpocket.agent.core.TouchGesture): String {
        PhoneBridge.markBackgroundAction(react)
        val remote = synchronized(lock) { service.takeIf { displayId == expectedId && expectedId > 0 } }
            ?: return "BACKGROUND_DISPLAY_LOST"
        return try {
            remote.injectGesture(expectedId, touch.start.x.toInt(), touch.start.y.toInt(),
                touch.end.x.toInt(), touch.end.y.toInt(), touch.durationMs, touch.longPress)
            if (PhoneBridge.currentDisplayId() == expectedId) "OK_GESTURE" else "BACKGROUND_DISPLAY_LOST"
        } catch (error: Exception) {
            if (PhoneBridge.currentDisplayId() != expectedId) "BACKGROUND_DISPLAY_LOST"
            else "GESTURE_FAILED: ${error.message}"
        }
    }

    private fun injectTapForTool(expectedId: Int, x: Int, y: Int): String {
        PhoneBridge.markBackgroundAction(react)
        val remote = synchronized(lock) { service.takeIf { displayId == expectedId && expectedId > 0 } }
            ?: return "BACKGROUND_DISPLAY_LOST"
        if (PhoneBridge.isCancelled()) return "CANCELLED"
        return try {
            remote.injectTap(expectedId, x, y)
            if (PhoneBridge.currentDisplayId() == expectedId) "OK" else "BACKGROUND_DISPLAY_LOST"
        } catch (error: Exception) {
            if (PhoneBridge.currentDisplayId() != expectedId) "BACKGROUND_DISPLAY_LOST"
            else "TAP_FAILED: ${error.message}"
        }
    }

    private fun launchShareForTool(
        expectedId: Int,
        packageName: String,
        action: String,
        uri: String,
        mime: String,
    ): String {
        PhoneBridge.markBackgroundAction(react)
        if (AppCatalog.isPaymentRestricted(packageName)) return "PAYMENT_HARD_DENIED"
        if (PhoneBridge.isSensitivePackage(packageName)) return "SHARE_SENSITIVE_PACKAGE"
        val remote = synchronized(lock) { service.takeIf { displayId == expectedId && expectedId > 0 } }
            ?: return "BACKGROUND_DISPLAY_LOST"
        if (PhoneBridge.isCancelled()) return "CANCELLED"
        return try {
            remote.launchShare(expectedId, packageName, action, uri, mime)
            "OK"
        } catch (_: Exception) {
            if (PhoneBridge.runBackgroundLost()) "BACKGROUND_DISPLAY_LOST" else "SHARE_BACKGROUND_DISPLAY_UNAVAILABLE"
        }
    }

    /**
     * R27.9.8 本机系统助手：把纯文本以 ACTION_SEND(text/plain) 投到后台副屏的
     * 指定组件，并顺手把该包静音（与 [launch] / [openShortcut] 一致的做法 ——
     * `launchShareForTool` 不静音，所以这里必须自己静音）。
     */
    internal fun launchTextShareForTool(expectedId: Int, component: String, text: String): String {
        PhoneBridge.markBackgroundAction(react)
        val packageName = component.substringBefore('/')
        if (AppCatalog.isPaymentRestricted(packageName)) return "PAYMENT_HARD_DENIED"
        if (PhoneBridge.isSensitivePackage(packageName)) return "SHARE_SENSITIVE_PACKAGE"
        val remote = synchronized(lock) { service.takeIf { displayId == expectedId && expectedId > 0 } }
            ?: return "BACKGROUND_DISPLAY_LOST"
        if (PhoneBridge.isCancelled()) return "CANCELLED"
        return try {
            val receipt = remote.launchTextShare(expectedId, component, text)
            if (receipt == "OK") {
                val mainPackage = packageOfTask(topTaskId(android.view.Display.DEFAULT_DISPLAY))
                BackgroundAudioController.mute(react, packageName, mainPackage)
            }
            receipt
        } catch (_: Exception) {
            if (PhoneBridge.runBackgroundLost()) "BACKGROUND_DISPLAY_LOST" else "SHARE_BACKGROUND_DISPLAY_UNAVAILABLE"
        }
    }

    private fun onFrame(source: ImageReader) {
        var image: android.media.Image? = null
        try {
            image = source.acquireLatestImage() ?: return
            val rawWidth = image.width
            val rawHeight = image.height
            val plane = image.planes[0]
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val paddedWidth = rowStride / pixelStride
            val padded = Bitmap.createBitmap(paddedWidth, image.height, Bitmap.Config.ARGB_8888)
            padded.copyPixelsFromBuffer(plane.buffer)
            val full = Bitmap.createBitmap(padded, 0, 0, image.width, image.height)
            // Both factory methods return the source instance when the result is
            // identical to it — no row padding here, or a display already at
            // preview size below. Recycling unconditionally would then recycle
            // the bitmap still in use, and the catch would drop every frame.
            if (full !== padded) padded.recycle()
            val fullMax = maxOf(full.width, full.height).coerceAtLeast(1)
            val visionBitmap = if (fullMax > VISION_MAX_SIDE_PX) {
                val scale = VISION_MAX_SIDE_PX.toFloat() / fullMax.toFloat()
                val vw = (full.width * scale).toInt().coerceAtLeast(1)
                val vh = (full.height * scale).toInt().coerceAtLeast(1)
                Bitmap.createScaledBitmap(full, vw, vh, true)
            } else {
                full
            }
            if (visionBitmap !== full) full.recycle()
            val previewHeight = (PREVIEW_WIDTH.toLong() * visionBitmap.height / visionBitmap.width)
                .toInt().coerceAtLeast(1)
            val scaledPreview = Bitmap.createScaledBitmap(visionBitmap, PREVIEW_WIDTH, previewHeight, true)
            val preview = if (scaledPreview === visionBitmap) {
                // Keep latestFrame and latestVisionFrame distinct so recycling one never corrupts the other.
                Bitmap.createBitmap(visionBitmap.width, visionBitmap.height, Bitmap.Config.ARGB_8888).also { copy ->
                    Canvas(copy).drawBitmap(visionBitmap, 0f, 0f, null)
                }
            } else {
                scaledPreview
            }
            synchronized(lock) {
                if (reader !== source) {
                    visionBitmap.recycle()
                    preview.recycle()
                    return
                }
                latestDisplaySize = rawWidth to rawHeight
                latestVisionFrame?.recycle()
                latestVisionFrame = visionBitmap
                latestVisionTimestampNs = image.timestamp
                latestFrame?.recycle()
                latestFrame = preview
            }
        } catch (_: Throwable) {
            // A dropped frame is not fatal; the next one will replace it.
        } finally {
            image?.close()
        }
    }

    fun currentDisplaySize(expectedDisplayId: Int): Pair<Int, Int>? = synchronized(lock) {
        if (displayId == expectedDisplayId) latestDisplaySize else null
    }

    fun frameBase64(): String? = synchronized(lock) {
        val frame = latestFrame ?: return null
        val out = ByteArrayOutputStream()
        return try {
            frame.compress(Bitmap.CompressFormat.JPEG, 80, out)
            Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        } catch (_: Throwable) {
            null
        } finally {
            out.close()
        }
    }

    fun captureScreenshotJpeg(expectedDisplayId: Int, waitMs: Long = 1_200L): Pair<ByteArray, Pair<Int, Int>>? {
        // Virtual display frames use the system monotonic clock. A cached frame
        // can still show the previous app or a sensitive page after a transition.
        val requestedAt = System.nanoTime()
        val deadline = requestedAt + TimeUnit.MILLISECONDS.toNanos(waitMs.coerceAtLeast(0L))
        while (true) {
            val attempt: Pair<ByteArray, Pair<Int, Int>>? = synchronized(lock) {
                val frame = latestVisionFrame.takeIf {
                    displayId == expectedDisplayId && latestVisionTimestampNs in requestedAt..System.nanoTime()
                }
                if (frame != null && !frame.isRecycled) {
                    val out = ByteArrayOutputStream()
                    val ok = runCatching {
                        frame.compress(Bitmap.CompressFormat.JPEG, 82, out)
                    }.getOrDefault(false)
                    if (ok) out.toByteArray() to (frame.width to frame.height) else null
                } else {
                    null
                }
            }
            if (attempt != null) return attempt
            if (PhoneBridge.isCancelled() || System.nanoTime() >= deadline) return null
            try {
                Thread.sleep(50L)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return null
            }
        }
    }

    // ---- R17.1 task queries & cross-display moves ----

    fun activeDisplayId(): Int = synchronized(lock) { displayId }

    private data class RepairStatus(val state: String, val attempts: Int = 0)
    private data class ShellRepairStatus(val binder: IBinder, val status: RepairStatus)
    @Volatile private var shellRepairStatus: ShellRepairStatus? = null
    private val repairRefresh = java.util.concurrent.atomic.AtomicBoolean()
    private val repairReconnectInFlight = java.util.concurrent.atomic.AtomicBoolean()
    @Volatile private var lastRepairReconnectFailureMs = 0L
    @Volatile private var repairCheckedAt = 0L

    private fun builtinHelper() = synchronized(lock) {
        service?.takeIf { activeBackend == BackendMode.BUILTIN && it.asBinder().isBinderAlive }
    }

    fun requestAccessibilityRepair(allowDaemonReconnect: Boolean = true) {
        if (closed) return
        bindHandler.post {
            val settings = AgentSettingsStore(react)
            val connected = OutpostAccessibilityService.hasResponsiveBinding()
            val systemGrant = OutpostAccessibilityService.systemGrantPresent(react)
            if (connected || systemGrant) {
                if (!settings.accessibilityEverAuthorized()) {
                    settings.setAccessibilityEverAuthorized(true)
                    BackgroundDisplayBinderProvider.syncAccessibilityRepairConfig(react)
                }
            }
            val liveBinder = BackgroundDisplayBinderProvider.currentLiveBinder()
            val keyguardLocked = runCatching {
                react.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true
            }.getOrDefault(false)
            val screenInteractive = runCatching {
                react.getSystemService(PowerManager::class.java)?.isInteractive != false
            }.getOrDefault(true)
            val action = AccessibilityKeepalivePolicy.decideForegroundRecovery(
                AccessibilityKeepalivePolicy.ForegroundRecoveryInputs(
                    repairEnabled = settings.accessibilityRepairEnabled(),
                    accessibilityConnected = connected,
                    priorGrantAuthorized = settings.accessibilityEverAuthorized(),
                    systemGrantPresent = systemGrant,
                    builtinPaired = modeStore.builtinPaired(),
                    tcpKeepaliveEnabled = modeStore.tcpKeepaliveEnabled(),
                    hasLiveDaemonBinder = liveBinder != null,
                    hasReachableConnectEndpoint = true,
                    screenInteractive = screenInteractive,
                    keyguardLocked = keyguardLocked,
                ),
            )
            val component = ComponentName(react, OutpostAccessibilityService::class.java).flattenToString()
            when (action) {
                AccessibilityKeepalivePolicy.ForegroundRecoveryAction.REPAIR_VIA_EXISTING_DAEMON -> {
                    BackgroundDisplayBinderProvider.syncAccessibilityRepairConfig(react)
                    liveBinder?.let { binder ->
                        runCatching { IBackgroundDisplayService.Stub.asInterface(binder).restartAccessibility(component, 0) }
                    }
                    refreshRepairStatus()
                }
                AccessibilityKeepalivePolicy.ForegroundRecoveryAction.RECONNECT_DAEMON_AND_REPAIR -> {
                    if (allowDaemonReconnect && Build.VERSION.SDK_INT >= 31) {
                        reconnectRepairDaemonAndRestartAsync(component)
                    } else {
                        refreshRepairStatus()
                    }
                }
                AccessibilityKeepalivePolicy.ForegroundRecoveryAction.NONE -> {
                    refreshRepairStatus()
                }
            }
        }
    }

    private fun reconnectRepairDaemonAndRestartAsync(component: String) {
        val now = SystemClock.elapsedRealtime()
        if (closed || (lastRepairReconnectFailureMs > 0L && now - lastRepairReconnectFailureMs < REPAIR_RECONNECT_COOLDOWN_MS)) {
            refreshRepairStatus()
            return
        }
        if (!repairReconnectInFlight.compareAndSet(false, true)) return
        try {
            daemonExecutor.execute {
                try {
                    if (closed) return@execute
                    val binder = ensureRepairDaemonBinder()
                    if (binder != null && binder.isBinderAlive) {
                        lastRepairReconnectFailureMs = 0L
                        BackgroundDisplayBinderProvider.syncAccessibilityRepairConfig(react)
                        val result = runCatching {
                            IBackgroundDisplayService.Stub.asInterface(binder).restartAccessibility(component, 0)
                        }.getOrNull()
                        Log.i(TAG, "Foreground accessibility repair triggered via daemon: $result")
                        refreshRepairStatus()
                    } else {
                        lastRepairReconnectFailureMs = SystemClock.elapsedRealtime()
                    }
                } catch (t: Throwable) {
                    lastRepairReconnectFailureMs = SystemClock.elapsedRealtime()
                    Log.w(TAG, "Foreground accessibility repair daemon reconnect failed", t)
                } finally {
                    repairReconnectInFlight.set(false)
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            repairReconnectInFlight.set(false)
        }
    }

    private fun ensureRepairDaemonBinder(): IBinder? {
        BackgroundDisplayBinderProvider.currentLiveBinder()?.let { return it }
        BackgroundDisplayBinderProvider.awaitRetainedBinder(react)?.let { return it }
        val settings = AgentSettingsStore(react)
        var endpoint = eligibleEndpoint(refreshLocalEndpointsBlocking())
            ?: eligibleEndpoint(mdns.currentState().connect)
        if (endpoint == null && isWifiConnected()) {
            if (!mdns.currentState().discovering) mdns.start()
            val deadline = SystemClock.elapsedRealtime() + 450L
            while (SystemClock.elapsedRealtime() < deadline) {
                endpoint = eligibleEndpoint(mdns.currentState().connect)
                if (endpoint != null) break
                Thread.sleep(60)
            }
        }
        val keyguardLocked = runCatching {
            react.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true
        }.getOrDefault(false)
        val screenInteractive = runCatching {
            react.getSystemService(PowerManager::class.java)?.isInteractive != false
        }.getOrDefault(true)
        val action = AccessibilityKeepalivePolicy.decideForegroundRecovery(
            AccessibilityKeepalivePolicy.ForegroundRecoveryInputs(
                repairEnabled = settings.accessibilityRepairEnabled(),
                accessibilityConnected = OutpostAccessibilityService.hasResponsiveBinding(),
                priorGrantAuthorized = settings.accessibilityEverAuthorized(),
                systemGrantPresent = OutpostAccessibilityService.systemGrantPresent(react),
                builtinPaired = modeStore.builtinPaired(),
                tcpKeepaliveEnabled = modeStore.tcpKeepaliveEnabled(),
                hasLiveDaemonBinder = false,
                hasReachableConnectEndpoint = endpoint != null,
                screenInteractive = screenInteractive,
                keyguardLocked = keyguardLocked,
            ),
        )
        if (action != AccessibilityKeepalivePolicy.ForegroundRecoveryAction.RECONNECT_DAEMON_AND_REPAIR || endpoint == null) {
            return null
        }
        val pending = BackgroundDisplayBinderProvider.armPendingToken(react)
            ?: return BackgroundDisplayBinderProvider.currentLiveBinder()
        val cmd = buildDaemonLaunchCommand(
            react.packageName,
            react.applicationInfo.sourceDir,
            pending.authority,
            pending.token,
        )
        Log.i(TAG, "Reconnecting repair daemon via ${endpoint.host}:${endpoint.port}")
        AdbClient(endpoint.host, endpoint.port, adbKey).use { client ->
            client.connect(8_000, requireTls = !modeStore.tcpKeepaliveEnabled())
            client.shellCommand(cmd, 8_000)
        }
        val remoteBinder = pending.await(8_000L) ?: return null
        modeStore.setBuiltinPaired(true)
        modeStore.setLastConnectPort(endpoint.port)
        if (endpoint.port == AccessibilityKeepalivePolicy.KEEPALIVE_ADB_PORT) tcpKeepaliveActive = true
        cachedFallbackEndpoint = endpoint
        return remoteBinder
    }

    private fun refreshRepairStatus() {
        val binder = BackgroundDisplayBinderProvider.peekLiveBinder() ?: return
        val value = runCatching { IBackgroundDisplayService.Stub.asInterface(binder).accessibilityRepairState() }.getOrNull()
        val status = if (value == null) RepairStatus("SHELL_DISCONNECTED") else
            RepairStatus(value.substringBefore(':'), value.substringAfter(':').toIntOrNull() ?: 0)
        shellRepairStatus = ShellRepairStatus(binder, status)
        repairCheckedAt = SystemClock.elapsedRealtime()
    }

    private fun currentRepairStatus(paired: Boolean): RepairStatus {
        if (!AgentSettingsStore(react).accessibilityRepairEnabled()) return RepairStatus("DISABLED")
        val binder = BackgroundDisplayBinderProvider.peekLiveBinder()
        if (binder == null) {
            return RepairStatus(when {
                !paired -> "NOT_PAIRED"
                shellRepairStatus != null || modeStore.daemonResumeToken() != null || state == "disconnected" -> "SHELL_DISCONNECTED"
                else -> "SHELL_NOT_STARTED"
            })
        }
        val cached = shellRepairStatus?.takeIf { it.binder === binder }
        if ((cached == null || SystemClock.elapsedRealtime() - repairCheckedAt >= 1_500L) &&
            repairRefresh.compareAndSet(false, true)) {
            if (!bindHandler.post {
                    try { refreshRepairStatus() } finally { repairRefresh.set(false) }
                }) repairRefresh.set(false)
        }
        return cached?.status ?: RepairStatus("CHECKING")
    }

    fun audioMode(packageName: String): String? = builtinHelper()?.let {
        runCatching { it.getAudioMode(packageName) }.getOrNull()
    }

    fun setAudioMode(packageName: String, mode: String): Boolean = builtinHelper()?.let {
        runCatching { it.setAudioMode(packageName, mode) == "OK" }.getOrDefault(false)
    } ?: false

    fun topTaskId(displayId: Int): Int {
        val remote = synchronized(lock) { service } ?: return -1
        return try {
            val result = remote.topTaskId(displayId)
            Log.i(TAG, "topTaskId($displayId) -> $result")
            result
        } catch (error: Throwable) {
            Log.w(TAG, "topTaskId failed", error)
            -1
        }
    }

    fun packageOfTask(taskId: Int): String? {
        val remote = synchronized(lock) { service } ?: return null
        return try {
            val result = remote.packageOfTask(taskId)
            Log.i(TAG, "packageOfTask($taskId) -> $result")
            result
        } catch (error: Throwable) {
            Log.w(TAG, "packageOfTask failed", error)
            null
        }
    }

    fun displayOfTask(taskId: Int): Int {
        val remote = synchronized(lock) { service } ?: return -1
        return try {
            val result = remote.displayOfTask(taskId)
            Log.i(TAG, "displayOfTask($taskId) -> $result")
            result
        } catch (error: Throwable) {
            Log.w(TAG, "displayOfTask failed", error)
            -1
        }
    }

    /** Structured status: OK / UNSUPPORTED / TASK_GONE / REJECTED / FAILED / BACKGROUND_DISPLAY_UNAVAILABLE. */
    fun moveTaskToDisplay(taskId: Int, targetDisplayId: Int): String {
        val remote = synchronized(lock) { service } ?: return "BACKGROUND_DISPLAY_UNAVAILABLE"
        return try {
            Log.i(TAG, "moveTaskToDisplay($taskId, $targetDisplayId) begin")
            val result = remote.moveTaskToDisplay(taskId, targetDisplayId)
            Log.i(TAG, "moveTaskToDisplay($taskId, $targetDisplayId) -> $result")
            result
        } catch (error: Throwable) {
            Log.w(TAG, "moveTaskToDisplay failed", error)
            "FAILED: " + (error.message ?: error.javaClass.simpleName)
        }
    }

    private fun appLabelForPackage(packageName: String?): String? {
        if (packageName.isNullOrBlank()) return null
        return runCatching {
            val info = react.packageManager.getApplicationInfo(packageName, 0)
            react.packageManager.getApplicationLabel(info)?.toString()?.takeIf { it.isNotBlank() }
        }.getOrNull() ?: packageName
    }

    private data class DirectTarget(val remote: IBackgroundDisplayService?, val id: Int,
        val snapshot: BackgroundDirectInputPolicy.Snapshot, val windowId: Int)

    private fun resolveDirectInputSnapshot(expectedDisplayId: Int, back: Boolean = false): DirectTarget {
        val remote: IBackgroundDisplayService?
        val id: Int
        val size: Pair<Int, Int>?
        synchronized(lock) {
            remote = service
            id = displayId
            size = latestDisplaySize
        }
        val fgPkg = if (remote != null && id > 0) {
            val task = topTaskId(id)
            if (task >= 0) packageOfTask(task) else null
        } else null
        val a11yScreen = if (id > 0) OutpostAccessibilityService.instance?.snapshotSummary(id) else null
        val blocked = runCatching { AgentSettingsStore(react).blockedPackages() }.getOrNull()
        val snapshot = BackgroundDirectInputPolicy.Snapshot(
            displayId = if (remote != null && id == expectedDisplayId) id else -1,
            displayWidth = size?.first ?: 0,
            displayHeight = size?.second ?: 0,
            selfPackage = react.packageName,
            foregroundPackage = fgPkg,
            pageVerified = blocked != null && a11yScreen != null && a11yScreen.displayId == id &&
                a11yScreen.windowId >= 0 && a11yScreen.error == null && !a11yScreen.locked &&
                (a11yScreen.pixelsVerified || (back && a11yScreen.elements.any { it.isPassword })) && !a11yScreen.truncated && a11yScreen.elements.isNotEmpty(),
            screenPackage = a11yScreen?.packageName,
            hasPasswordField = a11yScreen?.elements?.any { it.isPassword } == true,
            hasPaymentTarget = a11yScreen?.elements?.any { it.actionablePayment } == true,
            screenSensitive = a11yScreen?.sensitive == true,
            screenSensitiveReason = a11yScreen?.sensitiveReason,
            blockedPackages = blocked.orEmpty(),
        )
        return DirectTarget(remote, id, snapshot, a11yScreen?.windowId ?: -1)
    }

    private fun verifiedTouchBounds(id: Int, windowId: Int): android.graphics.Rect? = runCatching {
        OutpostAccessibilityService.instance?.unobscuredBounds(id, windowId, windowOnlyCapture = false)
    }.getOrNull()

    private fun unverifiedTarget() = JSONObject().put("ok", false).put("code", "PAGE_UNVERIFIED")
        .put("message", "后台屏目标窗口已变化或被遮挡，已停止操作。")

    /** Returns the foreground app currently visible on the background virtual display. */
    fun foregroundAppInfo(): JSONObject {
        val id = synchronized(lock) { displayId }
        val pkg = if (id > 0) {
            val task = topTaskId(id)
            if (task >= 0) packageOfTask(task) else null
        } else null
        return JSONObject()
            .put("displayId", id)
            .put("packageName", pkg ?: JSONObject.NULL)
            .put("label", appLabelForPackage(pkg) ?: JSONObject.NULL)
    }

    /** Reports real audio-mute capability for the current background display foreground app. */
    fun audioControlState(): JSONObject {
        val id = synchronized(lock) { displayId }
        val helper = builtinHelper()
        if (id <= 0 || helper == null) {
            return JSONObject().put("supported", false).put("muted", false).put("packageName", JSONObject.NULL)
        }
        val task = topTaskId(id)
        val pkg = if (task >= 0) packageOfTask(task) else null
        if (pkg.isNullOrBlank() || pkg == react.packageName || pkg.startsWith("com.android.")) {
            val anyMuted = BackgroundAudioController.hasPending(react)
            return JSONObject()
                .put("supported", anyMuted)
                .put("muted", anyMuted)
                .put("packageName", JSONObject.NULL)
        }
        val muted = BackgroundAudioController.isMuted(react, pkg)
        return JSONObject()
            .put("supported", true)
            .put("muted", muted)
            .put("packageName", pkg)
    }

    /** Toggles real audio mute/restore on the current background display app via BackgroundAudioController. */
    fun setAudioMuted(muted: Boolean): JSONObject {
        val id = synchronized(lock) { displayId }
        val helper = builtinHelper()
        if (id <= 0 || helper == null) {
            return JSONObject().put("supported", false).put("muted", false).put("packageName", JSONObject.NULL)
        }
        val task = topTaskId(id)
        val pkg = if (task >= 0) packageOfTask(task) else null
        if (!muted) {
            if (!pkg.isNullOrBlank() && pkg != react.packageName && !pkg.startsWith("com.android.")) BackgroundAudioController.restore(react, pkg)
            else BackgroundAudioController.restoreAll(react)
        } else if (!pkg.isNullOrBlank() && pkg != react.packageName && !pkg.startsWith("com.android.")) {
            BackgroundAudioController.mute(react, pkg, mainForeground = react.packageName)
        }
        return audioControlState()
    }

    /** User-initiated direct tap on the virtual display, guarded by double-layer safety policy. */
    fun injectDirectTap(normalizedX: Double, normalizedY: Double, expectedDisplayId: Int): JSONObject {
        val (remote, id, snapshot, windowId) = resolveDirectInputSnapshot(expectedDisplayId)
        val verdict = BackgroundDirectInputPolicy.evaluate(snapshot, BackgroundDirectInputPolicy.ActionKind.TAP)
        if (!verdict.allowed || remote == null) {
            return JSONObject().put("ok", false).put("code", verdict.code).put("message", verdict.message)
        }
        val point = BackgroundDirectInputPolicy.mapNormalizedToPixel(
            normalizedX, normalizedY, snapshot.displayWidth, snapshot.displayHeight,
        ) ?: return JSONObject().put("ok", false).put("code", "INVALID_COORDINATES").put("message", "触点坐标无效。")
        if (verifiedTouchBounds(id, windowId)?.contains(point.x, point.y) != true) return unverifiedTarget()
        return try {
            remote.injectTap(id, point.x, point.y)
            JSONObject().put("ok", true).put("code", "OK").put("message", "已发送点击")
        } catch (error: Throwable) {
            JSONObject().put("ok", false).put("code", "INJECT_FAILED").put("message", error.message ?: "点击注入失败")
        }
    }

    /** User-initiated direct swipe on the virtual display, guarded by double-layer safety policy. */
    fun injectDirectSwipe(
        fromX: Double,
        fromY: Double,
        toX: Double,
        toY: Double,
        durationMs: Int,
        expectedDisplayId: Int,
    ): JSONObject {
        val (remote, id, snapshot, windowId) = resolveDirectInputSnapshot(expectedDisplayId)
        val verdict = BackgroundDirectInputPolicy.evaluate(snapshot, BackgroundDirectInputPolicy.ActionKind.SWIPE)
        if (!verdict.allowed || remote == null) {
            return JSONObject().put("ok", false).put("code", verdict.code).put("message", verdict.message)
        }
        val start = BackgroundDirectInputPolicy.mapNormalizedToPixel(
            fromX, fromY, snapshot.displayWidth, snapshot.displayHeight,
        )
        val end = BackgroundDirectInputPolicy.mapNormalizedToPixel(
            toX, toY, snapshot.displayWidth, snapshot.displayHeight,
        )
        if (start == null || end == null || (start.x == end.x && start.y == end.y)) {
            return JSONObject().put("ok", false).put("code", "INVALID_COORDINATES").put("message", "滑动轨迹无效。")
        }
        val bounds = verifiedTouchBounds(id, windowId) ?: return unverifiedTarget()
        if (!bounds.contains(start.x, start.y) || !bounds.contains(end.x, end.y)) return unverifiedTarget()
        val clampedDuration = BackgroundDirectInputPolicy.clampSwipeDurationMs(durationMs)
        return try {
            remote.injectGesture(id, start.x, start.y, end.x, end.y, clampedDuration, false)
            JSONObject().put("ok", true).put("code", "OK").put("message", "已发送滑动")
        } catch (error: Throwable) {
            JSONObject().put("ok", false).put("code", "INJECT_FAILED").put("message", error.message ?: "滑动注入失败")
        }
    }

    /** User-initiated navigation key ("back" only) on the virtual display, guarded by safety policy. */
    fun injectDirectKey(key: String, expectedDisplayId: Int): JSONObject {
        val (remote, id, snapshot) = resolveDirectInputSnapshot(expectedDisplayId, back = key == "back")
        val verdict = BackgroundDirectInputPolicy.evaluate(snapshot, BackgroundDirectInputPolicy.ActionKind.KEY, key)
        if (!verdict.allowed || remote == null) {
            return JSONObject().put("ok", false).put("code", verdict.code).put("message", verdict.message)
        }
        return try {
            remote.injectKey(id, key.trim().lowercase())
            JSONObject().put("ok", true).put("code", "OK").put("message", "已发送返回键")
        } catch (error: Throwable) {
            JSONObject().put("ok", false).put("code", "INJECT_FAILED").put("message", error.message ?: "按键注入失败")
        }
    }

    fun stop(keepRepair: Boolean = false): JSONObject {
        BackgroundAudioController.restoreAll(react)
        synchronized(lock) {
            cancelRetry()
            cancelPermissionWatch()
            cancelBindTimeout()
            retryAttempts = 0
            startRequested = false
            startGeneration++
            val connection = shizukuConnection
            shizukuConnection = null
            val remote = service
            val id = displayId
            val prevBinder = attachedBinder
            val prevRecipient = builtinDeathRecipient
            val repairBinder = BackgroundDisplayBinderProvider.peekLiveBinder()
            val retain = keepRepair && AgentSettingsStore(react).accessibilityRepairEnabled() && repairBinder != null
            service = null
            activeBackend = BackendMode.NONE
            attachedBinder = null
            builtinDeathRecipient = null
            displayId = -1
            closeReaderLocked()
            state = "stopped"
            error = null
            if (!retain) BackgroundDisplayBinderProvider.clearActiveBinder(react)
            PhoneBridge.clearBackgroundDisplay()
            bindHandler.post {
                if (prevBinder != null && prevRecipient != null) {
                    runCatching { prevBinder.unlinkToDeath(prevRecipient, 0) }
                }
                if (remote != null && id > 0) runCatching { remote.releaseDisplay(id) }
                if (!retain && repairBinder != null) runCatching { IBackgroundDisplayService.Stub.asInterface(repairBinder).destroy() }
                if (connection != null) {
                    runCatching { Shizuku.unbindUserService(serviceArgs, connection, true) }
                }
            }
        }
        return status()
    }

    private fun closeReaderLocked() {
        reader?.close()
        reader = null
        latestDisplaySize = null
        latestFrame?.recycle()
        latestFrame = null
        latestVisionFrame?.recycle()
        latestVisionFrame = null
    }

    private fun fail(prefix: String, error: Throwable) {
        cancelBindTimeout()
        if (isPermissionFailure(error)) {
            bindHandler.post { markPermissionRevoked() }
            return
        }
        synchronized(lock) {
            state = "error"
            this.error = "$prefix：${error.message ?: error.javaClass.simpleName}"
        }
        scheduleRetry(prefix)
    }

    private fun isPermissionFailure(error: Throwable): Boolean {
        var current: Throwable? = error
        while (current != null) {
            val message = current.message ?: ""
            if (message.contains("Permission Denial", ignoreCase = true) ||
                message.contains("permission denied", ignoreCase = true) ||
                (current is SecurityException && message.contains("permission", ignoreCase = true))
            ) {
                return true
            }
            current = current.cause
        }
        return false
    }

    fun shutdown() {
        closed = true
        runCatching { stopPairingGuide() }
        runCatching { stop(keepRepair = true) }
        runCatching { mdns.stop() }
        bindHandler.post {
            runCatching {
                Shizuku.removeBinderReceivedListener(binderReceived)
                Shizuku.removeBinderDeadListener(binderDead)
                Shizuku.removeRequestPermissionResultListener(permissionResult)
            }
        }
        frameThread.quitSafely()
        bindThread.quitSafely()
        runCatching { daemonExecutor.shutdownNow() }
    }
}
