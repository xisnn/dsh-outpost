package com.dshpocket.agent.background

import android.app.NotificationManager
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
import android.util.Base64
import android.util.Log
import com.dshpocket.BuildConfig
import com.dshpocket.agent.PhoneBridge
import com.dshpocket.agent.background.adb.AdbClient
import com.dshpocket.agent.background.adb.AdbKey
import com.dshpocket.agent.background.adb.AdbMdnsDiscovery
import com.dshpocket.agent.background.adb.AdbPairingClient
import com.facebook.react.bridge.ReactApplicationContext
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

        fun close(react: Context) {
            synchronized(this) {
                instance?.shutdown()
                instance = null
            }
        }

        /** Called by AgentRuntime after the queue drains; no-op if nothing is running. */
        fun stopIfRunning(): JSONObject? = instance?.stop()

        /** Used by the overlay approval card to recover a lost display. */
        fun retryIfExists(): JSONObject? = instance?.retryNow()
    }

    private val lock = Any()
    private val frameThread = HandlerThread("dsh-background-frames").apply { start() }
    private val frameHandler = Handler(frameThread.looper)
    private val mainHandler = Handler(android.os.Looper.getMainLooper())
    // P6-next real-device fix: Shizuku binder IPC (bindUserService / createDisplay)
    // must NEVER run on the main looper. A synchronous bind on the main thread
    // deadlocks app startup under instrumentation on OEM (vivo): the main thread
    // blocks uninterruptibly inside the binder call while RN init contends for the
    // same Shizuku lock, and the mainHandler bind-timeout can never fire. Dispatch
    // the blocking IPC here so the main thread stays free and the timeout works.
    private val bindThread = HandlerThread("dsh-background-bind").apply { start() }
    private val bindHandler = Handler(bindThread.looper)
    private val daemonExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "dsh-background-daemon").apply { isDaemon = true }
    }
    private val modeStore = BackgroundModeStore(react)
    private val adbKey by lazy { AdbKey(react) }
    private val mdns by lazy { AdbMdnsDiscovery(react) { onMdnsUpdated() } }

    @Volatile
    private var activeBackend = BackendMode.NONE

    @Volatile
    private var cachedFallbackEndpoint: AdbMdnsDiscovery.Endpoint? = null

    @Volatile
    private var lastEndpointProbeMs = 0L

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
    private var state = "idle"
    private var error: String? = null
    private var startRequested = false
    private var stopping = false

    private val serviceArgs = Shizuku.UserServiceArgs(
        ComponentName(react.packageName, BackgroundDisplayUserService::class.java.name),
    )
        .daemon(false)
        .processNameSuffix("background")
        .debuggable(BuildConfig.DEBUG)
        .version(1)

    private val binderReceived = Shizuku.OnBinderReceivedListener {
        val currentBackend = synchronized(lock) {
            if (activeBackend != BackendMode.BUILTIN &&
                (state == "idle" || state == "shizuku_stopped" || state == "wireless_setup_required")
            ) {
                state = "shizuku_ready"
            }
            activeBackend
        }
        if (currentBackend != BackendMode.BUILTIN &&
            startRequested &&
            resolveConnectEndpoint() == null
        ) {
            maybeBind()
            ensurePermissionWatch()
        }
    }

    private val binderDead = Shizuku.OnBinderDeadListener {
        val wasShizuku = synchronized(lock) { activeBackend == BackendMode.SHIZUKU }
        if (!wasShizuku) return@OnBinderDeadListener
        cancelPermissionWatch()
        cancelBindTimeout()
        synchronized(lock) {
            service = null
            activeBackend = BackendMode.NONE
            state = "shizuku_stopped"
            error = "Shizuku 已停止；启动后会自动恢复"
            closeReaderLocked()
            displayId = -1
        }
        PhoneBridge.clearBackgroundDisplay()
        scheduleRetry("Shizuku 已停止")
    }

    private val permissionResult = Shizuku.OnRequestPermissionResultListener { _, grantResult ->
        if (synchronized(lock) { activeBackend == BackendMode.BUILTIN }) return@OnRequestPermissionResultListener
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

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            cancelBindTimeout()
            if (!binder.pingBinder()) {
                fail("UserService binder 无效", IllegalStateException("invalid binder"))
                return
            }
            val usable = synchronized(lock) { startRequested && !stopping }
            if (!usable) return
            if (!hasPermission()) {
                // A late bind callback after a revocation must not create a
                // display (the UserService itself runs as shell and would
                // happily do it).
                cancelRetry()
                synchronized(lock) { settlePermissionStateLocked() }
                PhoneBridge.clearBackgroundDisplay()
                runCatching { Shizuku.unbindUserService(serviceArgs, this, true) }
                ensurePermissionWatch()
                return
            }
            val remote = IBackgroundDisplayService.Stub.asInterface(binder)
            synchronized(lock) {
                service = remote
                activeBackend = BackendMode.SHIZUKU
                stopping = false
            }
            bindHandler.post {
                runCatching { createDisplay(remote) }
                    .onFailure { fail("后台屏创建失败", it) }
            }
        }

        override fun onServiceDisconnected(name: ComponentName) {
            cancelBindTimeout()
            val wasStopping = stopping
            val permissionLost = !wasStopping && binderAlive() && !hasPermission()
            synchronized(lock) {
                service = null
                activeBackend = BackendMode.NONE
                displayId = -1
                closeReaderLocked()
                state = when {
                    wasStopping -> "stopped"
                    permissionLost -> "permission_revoked"
                    else -> "disconnected"
                }
                error = when {
                    wasStopping -> null
                    permissionLost -> MESSAGE_PERMISSION_REVOKED
                    else -> "Shizuku UserService 已断开"
                }
                stopping = false
            }
            PhoneBridge.clearBackgroundDisplay()
            if (wasStopping) return
            if (permissionLost) {
                cancelRetry()
                ensurePermissionWatch()
            } else {
                scheduleRetry("Shizuku UserService 已断开")
            }
        }
    }

    init {
        runCatching {
            Shizuku.addBinderReceivedListenerSticky(binderReceived)
            Shizuku.addBinderDeadListener(binderDead)
            Shizuku.addRequestPermissionResultListener(permissionResult)
        }.onFailure {
            synchronized(lock) {
                state = "error"
                error = "Shizuku API 初始化失败：${it.message}"
            }
        }
    }

    fun status(): JSONObject {
        maybeTriggerAsyncEndpointProbe()
        val mdnsState = mdns.currentState()
        val resolvedConnect = mdnsState.connect ?: cachedFallbackEndpoint
        val binder = runCatching { Shizuku.getBinder() }.getOrNull()
        val shizukuPermission = runCatching {
            Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
        }.getOrDefault(false)
        val installed = isShizukuInstalled()
        val paired = modeStore.builtinPaired()

        return synchronized(lock) {
            val builtinConnected = activeBackend == BackendMode.BUILTIN && service != null
            val permissionGranted = builtinConnected || shizukuPermission
            val backend = when {
                service != null && activeBackend == BackendMode.BUILTIN -> "builtin"
                service != null && activeBackend == BackendMode.SHIZUKU -> "shizuku"
                resolvedConnect != null -> "builtin"
                binder != null -> "shizuku"
                else -> "none"
            }
            JSONObject()
                .put("supported", Build.VERSION.SDK_INT >= 31)
                .put("installed", installed)
                .put("shizukuRunning", binder != null)
                .put("permissionGranted", permissionGranted)
                .put("connected", service != null)
                .put("displayId", displayId)
                .put("frameAvailable", latestFrame != null)
                .put("state", state)
                .put("error", error ?: JSONObject.NULL)
                .put("backend", backend)
                .put("builtinAvailable", resolvedConnect != null)
                .put("builtinPaired", paired)
                .put("pairingPort", mdnsState.pairing?.port ?: -1)
                .put("pairingHost", mdnsState.pairing?.host ?: "")
                .put("connectPort", resolvedConnect?.port ?: -1)
                .put("connectHost", resolvedConnect?.host ?: "")
                .put("discovering", mdnsState.discovering)
                .put("wifiConnected", isWifiConnected())
                .put("tcpKeepaliveActive", tcpKeepaliveActive || resolvedConnect?.port == 5555)
                .put("pairingGuideActive", pairingGuideActive)
                .put("notificationsEnabled", areNotificationsAllowed())
        }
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

    /**
     * Starts mDNS discovery AND posts a persistent notification-shade pairing helper with
     * [android.app.RemoteInput] so the user can enter the 6-digit Wireless Debugging code without
     * leaving System Settings or closing the pairing dialog.
     */
    fun startPairingGuide(): JSONObject {
        pairingGuideActive = true
        lastNotifiedPairingPort = -1
        schedulePairingGuideTimeout()
        mdns.start()
        refreshLocalEndpointsAsync()
        val currentPairing = mdns.currentState().pairing
        if (currentPairing != null && currentPairing.port > 0) {
            lastNotifiedPairingPort = currentPairing.port
            BackgroundPairingNotification.showPortReadyForInput(react, currentPairing.port)
        } else {
            BackgroundPairingNotification.showWaitingForDialog(react, isWifiConnected())
        }
        return status()
    }

    fun stopPairingGuide(): JSONObject {
        cancelPairingGuideTimeout()
        pairingGuideActive = false
        lastNotifiedPairingPort = -1
        BackgroundPairingNotification.dismiss(react)
        return status()
    }

    fun submitNotificationPairCode(rawCode: String, onComplete: (() -> Unit)? = null) {
        daemonExecutor.execute {
            try {
                val cleaned = rawCode.filter { it.isDigit() }
                val pairingPort = mdns.currentState().pairing?.port ?: lastNotifiedPairingPort
                if (cleaned.length != 6) {
                    if (pairingPort > 0) {
                        BackgroundPairingNotification.showPortReadyForInput(
                            react,
                            pairingPort,
                            "请输入完整的 6 位数字配对码（刚才输入了 ${cleaned.length} 位）",
                        )
                    } else {
                        BackgroundPairingNotification.showWaitingForDialog(react, isWifiConnected())
                    }
                    return@execute
                }
                if (pairingPort <= 0) {
                    BackgroundPairingNotification.showWaitingForDialog(react, isWifiConnected())
                    return@execute
                }

                BackgroundPairingNotification.showSubmitting(react, pairingPort)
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
                    cancelPairingGuideTimeout()
                    pairingGuideActive = false
                    lastNotifiedPairingPort = -1
                    BackgroundPairingNotification.showSuccess(
                        react,
                        tcpKeepaliveActive = tcpKeepaliveActive ||
                            connectedStatus.optBoolean("tcpKeepaliveActive"),
                    )
                } else {
                    val errText = if (connectedStatus.isNull("error")) "" else connectedStatus.optString("error")
                    BackgroundPairingNotification.showPortReadyForInput(
                        react,
                        pairingPort,
                        errText.ifBlank { "配对未完成，请核对当前弹窗上的 6 位配对码重试" },
                    )
                }
            } catch (t: Throwable) {
                val currentPort = mdns.currentState().pairing?.port ?: lastNotifiedPairingPort
                val reason = t.message?.takeIf { it.isNotBlank() } ?: "配对码错误或弹窗已关闭，请重新点「使用配对码配对设备」"
                if (currentPort > 0) {
                    BackgroundPairingNotification.showPortReadyForInput(react, currentPort, reason)
                } else {
                    BackgroundPairingNotification.showWaitingForDialog(react, isWifiConnected())
                }
            } finally {
                onComplete?.invoke()
            }
        }
    }

    private fun schedulePairingGuideTimeout() {
        cancelPairingGuideTimeout()
        val runnable = Runnable {
            if (pairingGuideActive) {
                pairingGuideActive = false
                lastNotifiedPairingPort = -1
                BackgroundPairingNotification.dismiss(react)
            }
        }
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
        if (Build.VERSION.SDK_INT < 31) {
            synchronized(lock) { state = "unsupported"; error = "需要 Android 12 及以上" }
            return status()
        }
        retryAttempts = 0
        cancelRetry()
        synchronized(lock) {
            startRequested = true
            stopping = false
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
            synchronized(lock) {
                state = if (modeStore.builtinPaired()) {
                    "wireless_connect_required"
                } else {
                    "wireless_setup_required"
                }
                error = when {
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
        retryAttempts = 0
        cancelRetry()
        if (Build.VERSION.SDK_INT < 31) {
            synchronized(lock) { state = "unsupported"; error = "需要 Android 12 及以上" }
            return status()
        }
        synchronized(lock) { startRequested = true; stopping = false; error = null }

        val existingService = synchronized(lock) { service }
        if (existingService != null) {
            if (synchronized(lock) { displayId } <= 0) {
                bindHandler.post {
                    runCatching { createDisplay(existingService) }.onFailure { fail("后台屏创建失败", it) }
                }
            }
            return status()
        }

        // 1. Built-in backend takes priority whenever a live daemon binder or local ADB port exists.
        val liveBinder = BackgroundDisplayBinderProvider.currentLiveBinder()
        if (liveBinder != null) {
            onBuiltinBinderConnected(liveBinder)
            return status()
        }
        val endpoint = discoverOrProbeConnectEndpoint()
        if (endpoint != null && (modeStore.builtinPaired() || endpoint.port == 5555 || !binderAlive())) {
            maybeBindBuiltin(endpoint)
            return status()
        }

        // 2. External Shizuku fallback (preserves legacy users & tests identically).
        val binder = runCatching { Shizuku.getBinder() }.getOrNull()
        if (binder == null) {
            synchronized(lock) {
                when {
                    isShizukuInstalled() -> {
                        state = "shizuku_not_running"
                        error = "Shizuku 未运行；启动后会自动恢复，或使用「内置免 Shizuku 通道」"
                    }
                    modeStore.builtinPaired() -> {
                        state = "wireless_connect_required"
                        error = if (!isWifiConnected()) {
                            "已配对，但当前未连 Wi-Fi 且本机 5555 保活未激活；请连一次 Wi-Fi 开启「无线调试」激活（之后切回 5G 也能继续用）"
                        } else {
                            "已配对，请先开启系统「无线调试」开关后再启动"
                        }
                    }
                    else -> {
                        state = "wireless_setup_required"
                        error = if (!isWifiConnected()) {
                            "首次免电脑激活需先连接 Wi-Fi，在「内置免 Shizuku 通道」通过通知栏输入一次 6 位配对码（激活后切回 5G 也能继续用）"
                        } else {
                            "请先在「内置免 Shizuku 通道」通过通知栏完成一次无线调试 6 位配对，或安装 Shizuku"
                        }
                    }
                }
            }
            return status()
        }
        if (!hasPermission()) {
            // A revoked permission cannot be retried away. Request a new grant
            // only from an explicit user action; a send must not pop a dialog
            // whose task will be rejected anyway.
            if (requestPermission) {
                runCatching { Shizuku.requestPermission(REQUEST_PERMISSION) }
                    .onFailure { fail("请求 Shizuku 权限失败", it) }
            }
            synchronized(lock) { settlePermissionStateLocked() }
            ensurePermissionWatch()
            return status()
        }
        maybeBind()
        return status()
    }

    /**
     * Used by the chat when auto-start is enabled: wait for Shizuku without
     * popping a permission dialog. If the user grants the permission in the
     * Shizuku manager (or through the visible re-authorize button), the
     * permission watcher creates the display without another tap.
     */
    fun armAutoStart(): JSONObject {
        if (!BackgroundModeStore(react).enabled()) return status()
        synchronized(lock) {
            startRequested = true
            stopping = false
        }
        val endpoint = resolveConnectEndpoint()
        when {
            endpoint != null && modeStore.builtinPaired() -> maybeBindBuiltin(endpoint)
            hasPermission() -> maybeBind()
            binderAlive() -> {
                synchronized(lock) {
                    if (state == "idle" || state == "stopped" || state == "shizuku_ready") {
                        settlePermissionStateLocked()
                    }
                }
                ensurePermissionWatch(0)
            }
            else -> {
                // OnBinderReceived will bind (and re-check the permission) once
                // the user starts Shizuku; no polling while the server is gone.
                synchronized(lock) {
                    if (state == "idle" || state == "shizuku_ready") {
                        if (isShizukuInstalled()) {
                            state = "shizuku_not_running"
                            error = "Shizuku 未运行；启动后会自动恢复"
                        } else if (modeStore.builtinPaired()) {
                            state = "wireless_connect_required"
                            error = "已配对，请开启系统「无线调试」后自动恢复"
                        } else {
                            state = "wireless_setup_required"
                            error = "请先在后台屏设置完成一次无线调试配对，或安装 Shizuku"
                        }
                    }
                }
            }
        }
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
        val first = start(requestPermission)
        val state0 = first.optString("state")
        if ((first.optBoolean("connected") && first.optBoolean("permissionGranted")) ||
            state0 in FAILURE_STATES
        ) {
            return first
        }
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

    private fun onMdnsUpdated() {
        val current = mdns.currentState()
        if (pairingGuideActive) {
            val pairingEp = current.pairing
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
        if (startRequested && !stopping && modeStore.builtinPaired()) {
            val empty = synchronized(lock) { service == null && state != "binding" }
            if (empty && state in setOf("wireless_connect_required", "wireless_setup_required", "idle", "stopped")) {
                maybeBindBuiltin(ep)
            }
        }
    }

    private fun maybeTriggerAsyncEndpointProbe() {
        val now = android.os.SystemClock.elapsedRealtime()
        if (synchronized(lock) { service != null }) return
        if (mdns.currentState().connect != null) return
        if (now - lastEndpointProbeMs < 2_500L) return
        lastEndpointProbeMs = now
        refreshLocalEndpointsAsync()
    }

    private fun refreshLocalEndpointsAsync() {
        daemonExecutor.execute {
            runCatching { refreshLocalEndpointsBlocking() }
        }
    }

    private fun refreshLocalEndpointsBlocking(): AdbMdnsDiscovery.Endpoint? {
        val tcp5555Open = AdbMdnsDiscovery.isTcpReachable("127.0.0.1", 5555, 180)
        tcpKeepaliveActive = tcp5555Open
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

    private fun resolveConnectEndpoint(): AdbMdnsDiscovery.Endpoint? =
        mdns.currentState().connect ?: cachedFallbackEndpoint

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
        if (probed != null) cachedFallbackEndpoint = probed
        return probed
    }

    private fun maybeBindBuiltin(endpoint: AdbMdnsDiscovery.Endpoint) {
        val existingLive = BackgroundDisplayBinderProvider.currentLiveBinder()
        if (existingLive != null) {
            onBuiltinBinderConnected(existingLive)
            return
        }
        val alreadyBinding = synchronized(lock) {
            if (state == "binding") true else {
                state = "binding"
                error = null
                lastBuiltinEndpoint = endpoint
                false
            }
        }
        if (alreadyBinding) return
        startBindTimeout("内置后台服务连接超时")

        daemonExecutor.execute {
            try {
                // Zero-PC 5G keepalive promotion: when connected via Wireless Debugging TLS port,
                // promote adbd to also listen on loopback 127.0.0.1:5555 BEFORE spawning the daemon
                // (so adbd's TCP listener restart never kills our newly spawned daemon process).
                var launchEndpoint = endpoint
                if (endpoint.port != 5555 && !AdbMdnsDiscovery.isTcpReachable("127.0.0.1", 5555, 150)) {
                    AdbClient(endpoint.host, endpoint.port, adbKey).use { client ->
                        client.connect(8_000)
                        runCatching { client.enableTcpip(5555, 4_000) }
                    }
                    val tcpDeadline = android.os.SystemClock.elapsedRealtime() + 2_200L
                    var tcp5555Ready = false
                    while (android.os.SystemClock.elapsedRealtime() < tcpDeadline) {
                        if (AdbMdnsDiscovery.isTcpReachable("127.0.0.1", 5555, 150)) {
                            tcp5555Ready = true
                            break
                        }
                        Thread.sleep(120)
                    }
                    if (tcp5555Ready) {
                        tcpKeepaliveActive = true
                        launchEndpoint = AdbMdnsDiscovery.Endpoint("127.0.0.1", 5555, "local-tcp-5555")
                    } else {
                        launchEndpoint = discoverOrProbeConnectEndpoint() ?: endpoint
                    }
                }

                val pending = BackgroundDisplayBinderProvider.armPendingToken(react)
                val apkPath = react.applicationInfo.sourceDir
                val pkg = react.packageName
                val cmd = buildDaemonLaunchCommand(pkg, apkPath, pending.authority, pending.token)

                val usedEndpoint = try {
                    AdbClient(launchEndpoint.host, launchEndpoint.port, adbKey).use { client ->
                        client.connect(8_000)
                        client.shellCommand(cmd, 8_000)
                    }
                    launchEndpoint
                } catch (primaryErr: Throwable) {
                    val fallbackEp = if (launchEndpoint.port == 5555 && endpoint.port != 5555) {
                        discoverOrProbeConnectEndpoint() ?: endpoint
                    } else {
                        null
                    }
                    if (fallbackEp == null || fallbackEp.port == launchEndpoint.port) {
                        throw primaryErr
                    }
                    AdbClient(fallbackEp.host, fallbackEp.port, adbKey).use { client ->
                        client.connect(8_000)
                        client.shellCommand(cmd, 8_000)
                    }
                    fallbackEp
                }

                val remoteBinder = pending.await(8_000L)
                    ?: throw IllegalStateException("未收到内置后台守护进程的 Binder 回传")

                modeStore.setBuiltinPaired(true)
                modeStore.setLastConnectPort(usedEndpoint.port)
                if (usedEndpoint.port == 5555) {
                    tcpKeepaliveActive = true
                }
                cachedFallbackEndpoint = usedEndpoint
                onBuiltinBinderConnected(remoteBinder)
            } catch (t: Throwable) {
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

    private fun buildDaemonLaunchCommand(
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
        val usable = synchronized(lock) { startRequested && !stopping }
        if (!usable) return

        val recipient = IBinder.DeathRecipient { onBuiltinBinderDied() }
        runCatching { binder.linkToDeath(recipient, 0) }

        val remote = IBackgroundDisplayService.Stub.asInterface(binder)
        synchronized(lock) {
            attachedBinder?.let { old ->
                builtinDeathRecipient?.let { rec -> runCatching { old.unlinkToDeath(rec, 0) } }
            }
            attachedBinder = binder
            builtinDeathRecipient = recipient
            service = remote
            activeBackend = BackendMode.BUILTIN
            stopping = false
        }
        bindHandler.post {
            runCatching { createDisplay(remote) }
                .onFailure { fail("后台屏创建失败", it) }
        }
    }

    private fun onBuiltinBinderDied() {
        cancelBindTimeout()
        BackgroundDisplayBinderProvider.clearActiveBinder()
        val wasStopping = stopping
        synchronized(lock) {
            attachedBinder = null
            builtinDeathRecipient = null
            service = null
            activeBackend = BackendMode.NONE
            displayId = -1
            closeReaderLocked()
            state = if (wasStopping) "stopped" else "disconnected"
            error = if (wasStopping) null else "内置后台服务已断开"
            stopping = false
        }
        PhoneBridge.clearBackgroundDisplay()
        if (!wasStopping) {
            scheduleRetry("内置后台服务已断开")
        }
    }

    fun retryNow(): JSONObject {
        retryAttempts = 0
        cancelRetry()
        synchronized(lock) {
            error = null
            startRequested = true
            stopping = false
        }
        return start()
    }

    /**
     * Turning auto-start off must also stop waiting for a grant: otherwise a
     * later grant in the Shizuku manager would silently create a display the
     * user no longer asked for. A display that is already running is kept.
     */
    fun disarmAutoStart(): JSONObject {
        if (BackgroundModeStore(react).enabled()) return status()
        val idle = synchronized(lock) { service == null && displayId <= 0 }
        if (idle) {
            cancelRetry()
            cancelPermissionWatch()
            synchronized(lock) {
                startRequested = false
                if (state in setOf(
                        "permission_required",
                        "permission_denied",
                        "permission_revoked",
                        "retrying",
                    )
                ) {
                    state = "stopped"
                    error = null
                }
            }
        }
        return status()
    }

    private fun scheduleRetry(reason: String) {
        if (!startRequested || stopping) return
        // Revoking the Shizuku permission is not a transient binder failure:
        // retrying cannot succeed and must not turn into a retry_exhausted
        // banner. Stop the retry loop and wait for a new grant instead.
        if (resolveConnectEndpoint() == null && lastBuiltinEndpoint == null && binderAlive() && !hasPermission()) {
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
                        if (retryRunnable === this) retryRunnable = null
                    }
                    if (!startRequested || stopping) return
                    val builtinEp = resolveConnectEndpoint() ?: lastBuiltinEndpoint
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

    private fun binderAlive(): Boolean = runCatching { Shizuku.getBinder() != null }.getOrDefault(false)

    private fun hasPermission(): Boolean = runCatching {
        Shizuku.getBinder() != null &&
            Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
    }.getOrDefault(false)

    private fun isShizukuInstalled(): Boolean = try {
        react.packageManager.getPackageInfo(SHIZUKU_PACKAGE, 0)
        true
    } catch (_: Throwable) {
        false
    }

    /**
     * Poll while an explicit start or auto-start is waiting for a grant. This
     * covers a re-grant made outside the app (the Shizuku manager row) while
     * the chat shows the recovery banner. Shizuku reports the permission from
     * a process-wide cached value and force-stops the client when the manager
     * revokes it, so a running display is not polled: in-process revocation is
     * detected by bind/create failures or UserService disconnect instead.
     */
    private fun ensurePermissionWatch(delayMs: Long = 3_000) {
        if (!startRequested || stopping) return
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
            mainHandler.postDelayed(runnable, delayMs)
        }
    }

    private fun cancelPermissionWatch() {
        val runnable = synchronized(lock) {
            val current = permissionWatchRunnable
            permissionWatchRunnable = null
            current
        }
        if (runnable != null) mainHandler.removeCallbacks(runnable)
    }

    private fun checkPermission() {
        if (!startRequested || stopping) {
            cancelPermissionWatch()
            return
        }
        if (!binderAlive()) {
            // The server is gone; OnBinderReceived will resume the bind.
            synchronized(lock) {
                if (state != "stopped") {
                    state = "shizuku_not_running"
                    error = "Shizuku 未运行；启动后会自动恢复"
                }
            }
            return
        }
        if (!hasPermission()) {
            val active = synchronized(lock) { service != null || displayId > 0 }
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
        synchronized(lock) { if (stopping || !startRequested) return }
        cancelBindTimeout()
        val remote: IBackgroundDisplayService?
        val id: Int
        synchronized(lock) {
            remote = service
            id = displayId
        }
        runCatching { if (remote != null && id > 0) remote.releaseDisplay(id) }
        cancelRetry()
        synchronized(lock) {
            service = null
            displayId = -1
            closeReaderLocked()
            state = "permission_revoked"
            error = MESSAGE_PERMISSION_REVOKED
            retryAttempts = 0
        }
        PhoneBridge.clearBackgroundDisplay()
        runCatching { Shizuku.unbindUserService(serviceArgs, connection, true) }
        ensurePermissionWatch()
    }

    private fun maybeBind() {
        val granted = runCatching {
            Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
        }.getOrDefault(false)
        if (!granted) {
            cancelRetry()
            synchronized(lock) { settlePermissionStateLocked() }
            ensurePermissionWatch()
            return
        }
        val current = synchronized(lock) { service }
        if (current != null) {
            if (synchronized(lock) { displayId } <= 0) {
                bindHandler.post {
                    runCatching { createDisplay(current) }.onFailure { fail("后台屏创建失败", it) }
                }
            }
            return
        }
        val alreadyBinding = synchronized(lock) {
            if (state == "binding") true else { state = "binding"; false }
        }
        if (alreadyBinding) return
        startBindTimeout()
        bindHandler.post {
            runCatching { Shizuku.bindUserService(serviceArgs, connection) }
                .onFailure { fail("绑定 Shizuku UserService 失败", it) }
        }
    }

    private fun startBindTimeout(timeoutMessage: String = "绑定 Shizuku UserService 超时") {
        cancelBindTimeout()
        val runnable = object : Runnable {
            override fun run() {
                val timedOut = synchronized(lock) {
                    if (bindTimeoutRunnable === this) bindTimeoutRunnable = null
                    if (state == "binding" && startRequested && !stopping) {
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
        val metrics = react.resources.displayMetrics
        val width = metrics.widthPixels.coerceAtLeast(1)
        val height = metrics.heightPixels.coerceAtLeast(1)
        val dpi = metrics.densityDpi
        val imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        imageReader.setOnImageAvailableListener({ source -> onFrame(source) }, frameHandler)
        synchronized(lock) { reader = imageReader }
        val id = remote.createDisplay(imageReader.surface, width, height, dpi)
        if (id <= 0) {
            imageReader.close()
            synchronized(lock) { reader = null }
            throw IllegalStateException("createDisplay returned $id")
        }
        synchronized(lock) {
            displayId = id
            state = "running"
            error = null
            everConnected = true
        }
        BackgroundModeStore(react).markAuthorized()
        if (pairingGuideActive) {
            cancelPairingGuideTimeout()
            pairingGuideActive = false
            lastNotifiedPairingPort = -1
            BackgroundPairingNotification.showSuccess(react, tcpKeepaliveActive)
        }
        retryAttempts = 0
        cancelRetry()
        cancelPermissionWatch()
        cancelBindTimeout()
        PhoneBridge.setBackgroundDisplay(
            displayId = id,
            launcher = { packageName -> launchForTool(packageName) },
            keyHandler = { key -> injectKeyForTool(key) },
            textHandler = { text -> injectTextForTool(text) },
        )
        // Auto-start must not land on a sensitive system screen. Contacts is a
        // safe visible default; the task can launch its real target via phone_open.
        runCatching { launchInternal(remote, id, "com.android.contacts") }
            .onFailure { Log.w(TAG, "default launch failed", it) }
    }

    fun launch(packageName: String): JSONObject {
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
        runCatching { launchInternal(remote, id, packageName) }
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
                synchronized(lock) { state = "running"; error = null }
                return
            } catch (error: Throwable) {
                lastError = error
            }
        }
        throw IllegalStateException(lastError?.message ?: "没有找到可启动的 $packageName")
    }

    private fun launchForTool(packageName: String): String {
        val status = launch(packageName)
        // org.json optString() turns a JSON null into the literal "null";
        // check isNull so a successful launch is not reported as a failure.
        val message = if (status.isNull("error")) "" else status.optString("error", "")
        return if (message.isBlank()) "OK" else "OPEN_FAILED: $message"
    }

    private fun injectKeyForTool(key: String): String {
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
                latestDisplaySize = rawWidth to rawHeight
                latestVisionFrame?.recycle()
                latestVisionFrame = visionBitmap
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
            frame.compress(Bitmap.CompressFormat.PNG, 80, out)
            Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        } catch (_: Throwable) {
            null
        } finally {
            out.close()
        }
    }

    fun captureScreenshotJpeg(expectedDisplayId: Int, waitMs: Long = 1_200L): Pair<ByteArray, Pair<Int, Int>>? {
        val deadline = System.currentTimeMillis() + waitMs.coerceAtLeast(0L)
        while (true) {
            val attempt: Pair<ByteArray, Pair<Int, Int>>? = synchronized(lock) {
                val frame = if (displayId == expectedDisplayId) latestVisionFrame else null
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
            if (PhoneBridge.isCancelled() || System.currentTimeMillis() >= deadline) return null
            try {
                Thread.sleep(50L)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return null
            }
        }
    }

    fun stop(): JSONObject {
        cancelRetry()
        cancelPermissionWatch()
        cancelBindTimeout()
        retryAttempts = 0
        synchronized(lock) { startRequested = false; stopping = true }
        val remote = synchronized(lock) { service }
        val id = synchronized(lock) { displayId }
        val prevBackend = synchronized(lock) { activeBackend }
        val prevBinder = synchronized(lock) { attachedBinder }
        val prevRecipient = synchronized(lock) { builtinDeathRecipient }
        if (prevBinder != null && prevRecipient != null) {
            runCatching { prevBinder.unlinkToDeath(prevRecipient, 0) }
        }
        if (remote != null && id > 0) {
            runCatching { remote.releaseDisplay(id) }
        }
        if (remote != null && prevBackend == BackendMode.BUILTIN) {
            runCatching { remote.destroy() }
        }
        BackgroundDisplayBinderProvider.clearActiveBinder()
        synchronized(lock) {
            service = null
            activeBackend = BackendMode.NONE
            attachedBinder = null
            builtinDeathRecipient = null
            displayId = -1
            closeReaderLocked()
            state = "stopped"
            error = null
            stopping = false
        }
        PhoneBridge.clearBackgroundDisplay()
        if (prevBackend == BackendMode.SHIZUKU || prevBackend == BackendMode.NONE) {
            runCatching { Shizuku.unbindUserService(serviceArgs, connection, true) }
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
            markPermissionRevoked()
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
        runCatching { stopPairingGuide() }
        runCatching { stop() }
        runCatching { mdns.stop() }
        runCatching {
            Shizuku.removeBinderReceivedListener(binderReceived)
            Shizuku.removeBinderDeadListener(binderDead)
            Shizuku.removeRequestPermissionResultListener(permissionResult)
        }
        frameThread.quitSafely()
        bindThread.quitSafely()
        runCatching { daemonExecutor.shutdownNow() }
    }
}
