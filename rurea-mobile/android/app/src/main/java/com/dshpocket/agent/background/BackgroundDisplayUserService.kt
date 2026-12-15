package com.dshpocket.agent.background

import android.app.Application
import android.app.Instrumentation
import android.app.KeyguardManager
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.AttributionSource
import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager.NameNotFoundException
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.os.Build
import android.os.Handler
import android.os.PowerManager
import android.os.SystemClock
import android.os.Process
import android.os.RemoteException
import android.provider.Settings
import android.os.Binder
import android.util.Log
import android.view.Display
import android.view.Surface
import android.view.accessibility.AccessibilityManager
import com.dshpocket.BuildConfig
import com.dshpocket.agent.background.adb.AdbMdnsDiscovery
import com.dshpocket.agent.core.AccessibilityKeepalivePolicy
import com.dshpocket.agent.core.AccessibilityKeepalivePolicy.HostPackageState
import com.dshpocket.agent.core.AccessibilityKeepalivePolicy.ShellChannelStatus
import com.dshpocket.agent.core.AccessibilityRepairMonitor
import com.dshpocket.agent.core.AccessibilityRepairMonitor.Observation
import com.dshpocket.agent.PhoneBridge
import com.dshpocket.agent.core.AppCatalog
import com.dshpocket.agent.core.AppShortcutPolicy
import com.dshpocket.agent.core.AppAccessPolicy
import java.lang.reflect.Constructor
import java.lang.reflect.Field
import java.util.concurrent.TimeUnit

/**
 * Runs inside Shizuku's UserService process with shell identity.
 *
 * The app process owns the ImageReader surface and the accessibility service;
 * this service only creates/releases the virtual display and launches a
 * component onto it. It never exposes arbitrary shell execution to the model.
 */
class BackgroundDisplayUserService : IBackgroundDisplayService.Stub {
    private var context: Context? = null
    private val displays = HashMap<Int, VirtualDisplay>()
    @Volatile private var repair: ShellAccessibilityRepair? = null

    constructor() : super()

    constructor(context: Context) : super() {
        this.context = context
        Log.i(TAG, "created with Context: $context")
    }

    override fun createDisplay(surface: Surface, width: Int, height: Int, dpi: Int): Int {
        try {
            val ctx = shellContext(context)
            // Do not use ctx.getSystemService(): that returns a DisplayManager
            // bound to the app package, and DisplayManagerService rejects it with
            // "packageName must match the calling uid". Construct it with the
            // shell-wrapped context instead.
            val constructor = DisplayManager::class.java.getDeclaredConstructor(Context::class.java)
            constructor.isAccessible = true
            val manager = constructor.newInstance(ctx)
            val flags = displayFlags()
            val display = try {
                manager.createVirtualDisplay("dsh-background", width, height, dpi, surface, flags)
            } catch (denied: SecurityException) {
                Log.w(TAG, "trusted display flags denied, retrying", denied)
                manager.createVirtualDisplay(
                    "dsh-background", width, height, dpi, surface,
                    flags and (FLAG_TRUSTED or FLAG_OWN_DISPLAY_GROUP or FLAG_ALWAYS_UNLOCKED or
                        FLAG_OWN_FOCUS or FLAG_STEAL_TOP_FOCUS_DISABLED).inv(),
                )
            } ?: throw RemoteException("createVirtualDisplay returned null")
            val id = display.display.displayId
            if (id <= 0) {
                display.release()
                throw RemoteException("invalid display id $id")
            }
            synchronized(displays) { displays[id] = display }
            setFullscreenWindowingMode(id)
            Log.i(TAG, "display $id created, flags=$flags, uid=${Process.myUid()}")
            return id
        } catch (error: RemoteException) {
            throw error
        } catch (error: Throwable) {
            Log.e(TAG, "createDisplay failed", error)
            throw RemoteException("createDisplay: $error")
        }
    }

    override fun launchComponent(displayId: Int, component: String) {
        try {
            synchronized(displays) {
                if (!displays.containsKey(displayId)) throw RemoteException("unknown display $displayId")
            }
            if (component.isBlank() || component.contains(' ')) throw RemoteException("invalid component")
            val process = ProcessBuilder(
                "/system/bin/am", "start", "--display", displayId.toString(),
                "-a", "android.intent.action.MAIN",
                "-c", "android.intent.category.LAUNCHER",
                "-n", component,
            ).redirectErrorStream(true).start()
            val output = process.inputStream.bufferedReader().use { it.readText() }
            val code = process.waitFor()
            Log.i(TAG, "launch display=$displayId component=$component code=$code output=$output")
            if (code != 0) throw RemoteException("am start failed: $output")
        } catch (error: RemoteException) {
            throw error
        } catch (error: Throwable) {
            Log.e(TAG, "launchComponent failed", error)
            throw RemoteException("launchComponent: $error")
        }
    }

    override fun openShortcut(displayId: Int, packageName: String, validatedUri: String) {
        if (AppCatalog.isPaymentRestricted(packageName) || PhoneBridge.isSensitivePackage(packageName) ||
            !AppShortcutPolicy.isShellSafe(packageName, validatedUri)
        ) throw RemoteException("SHORTCUT_REJECTED")
        synchronized(displays) {
            if (!displays.containsKey(displayId)) throw RemoteException("BACKGROUND_DISPLAY_LOST")
        }
        // One literal argument per value. No shell interprets the URI or the package.
        val process = ProcessBuilder(
            "/system/bin/am", "start", "--display", displayId.toString(),
            "-a", "android.intent.action.VIEW", "-c", "android.intent.category.BROWSABLE",
            "-d", validatedUri, "-p", packageName,
        ).redirectErrorStream(true).start()
        try {
            if (!process.waitFor(8, TimeUnit.SECONDS)) throw RemoteException("SHORTCUT_UNRESOLVED")
            val failed = process.inputStream.bufferedReader().useLines { lines ->
                lines.any { it.startsWith("Error", ignoreCase = true) || it.startsWith("Exception") }
            }
            if (process.exitValue() != 0 || failed) throw RemoteException("SHORTCUT_UNRESOLVED")
        } finally {
            process.destroy()
        }
    }

    /**
     * Some systems create a new virtual display in freeform mode; the app then
     * shrinks into a small window and accessibility coordinates are scaled.
     * Set fullscreen before launching the activity.
     */
    private fun setFullscreenWindowingMode(displayId: Int) {
        runCatching {
            val wm = Class.forName("android.view.WindowManagerGlobal")
                .getMethod("getWindowManagerService").invoke(null)!!
            wm.javaClass.getMethod("setWindowingMode", Int::class.java, Int::class.java)
                .invoke(wm, displayId, 1)
        }.onFailure {
            Log.w(TAG, "setWindowingMode failed, falling back to wm", it)
            runCatching {
                ProcessBuilder("/system/bin/wm", "set-display-windowing-mode", "-d", displayId.toString(), "1")
                    .start().waitFor()
            }
        }
    }

    override fun injectKey(displayId: Int, key: String) {
        try {
            synchronized(displays) {
                if (!displays.containsKey(displayId)) throw RemoteException("unknown display $displayId")
            }
            val code = when (key.lowercase()) {
                "back" -> 4
                "home" -> 3
                "recents" -> 187
                else -> throw RemoteException("invalid key $key")
            }
            val process = ProcessBuilder(
                "/system/bin/input", "-d", displayId.toString(), "keyevent", code.toString(),
            ).redirectErrorStream(true).start()
            val output = process.inputStream.bufferedReader().use { it.readText() }
            val exit = process.waitFor()
            if (exit != 0) throw RemoteException("input key failed: $output")
        } catch (error: RemoteException) {
            throw error
        } catch (error: Throwable) {
            Log.e(TAG, "injectKey failed", error)
            throw RemoteException("injectKey: $error")
        }
    }

    override fun injectText(displayId: Int, text: String) {
        try {
            synchronized(displays) {
                if (!displays.containsKey(displayId)) throw RemoteException("unknown display $displayId")
            }
            if (text.isEmpty() || text.length > 2000) {
                throw RemoteException("invalid text length")
            }
            // `input text` only reliably injects printable ASCII; Unicode is
            // handled by accessibility ACTION_SET_TEXT/clipboard first.
            if (text.any { it.code !in 0x20..0x7E }) {
                throw RemoteException("input text supports ASCII only")
            }
            val escaped = text.replace(" ", "%s")
            val process = ProcessBuilder(
                "/system/bin/input", "-d", displayId.toString(), "text", escaped,
            ).redirectErrorStream(true).start()
            val output = process.inputStream.bufferedReader().use { it.readText() }
            val exit = process.waitFor()
            if (exit != 0) throw RemoteException("input text failed: $output")
        } catch (error: RemoteException) {
            throw error
        } catch (error: Throwable) {
            Log.e(TAG, "injectText failed", error)
            throw RemoteException("injectText: $error")
        }
    }

    /**
     * R16.3 third tap layer: a light tap at already-verified coordinates on
     * this virtual display, for custom containers that ignore ACTION_CLICK
     * and accessibility gestures. Display-targeted; never the main screen.
     */
    override fun injectTap(displayId: Int, x: Int, y: Int) {
        val display = synchronized(displays) { displays[displayId]?.display }
        if (displayId <= 0 || display == null || !display.isValid) throw RemoteException("unknown virtual display")
        val size = android.graphics.Point()
        @Suppress("DEPRECATION")
        display.getRealSize(size)
        if (x !in 0 until size.x || y !in 0 until size.y) throw RemoteException("invalid tap coordinates")
        val process = ProcessBuilder(
            "/system/bin/input", "touchscreen", "-d", displayId.toString(), "tap", x.toString(), y.toString(),
        ).redirectErrorStream(true).start()
        if (!process.waitFor(2_500L, TimeUnit.MILLISECONDS)) {
            process.destroyForcibly()
            throw RemoteException("tap timed out")
        }
        if (process.exitValue() != 0) throw RemoteException("display-targeted tap failed")
    }

    override fun injectGesture(displayId: Int, x: Int, y: Int, toX: Int, toY: Int, durationMs: Int, longPress: Boolean) {
        val display = synchronized(displays) { displays[displayId]?.display }
        if (displayId <= 0 || display == null || !display.isValid) throw RemoteException("unknown virtual display")
        val size = android.graphics.Point()
        @Suppress("DEPRECATION")
        display.getRealSize(size)
        if (x !in 0 until size.x || toX !in 0 until size.x || y !in 0 until size.y || toY !in 0 until size.y ||
            (if (longPress) durationMs !in 400..2000 || x != toX || y != toY
            else durationMs !in 250..1500 || x == toX && y == toY)
        ) throw RemoteException("invalid gesture")
        val process = ProcessBuilder("/system/bin/input", "touchscreen", "-d", displayId.toString(), "swipe",
            x.toString(), y.toString(), toX.toString(), toY.toString(), durationMs.toString())
            .redirectErrorStream(true).start()
        if (!process.waitFor(durationMs + 1_500L, TimeUnit.MILLISECONDS)) {
            process.destroyForcibly()
            throw RemoteException("gesture timed out")
        }
        if (process.exitValue() != 0) throw RemoteException("display-targeted input failed")
    }

    override fun launchShare(displayId: Int, packageName: String, action: String, uri: String, mime: String) {
        if (displayId <= 0 || synchronized(displays) { !displays.containsKey(displayId) }) {
            throw RemoteException("BACKGROUND_DISPLAY_LOST")
        }
        if (!PACKAGE_NAME_REGEX.matches(packageName) ||
            AppCatalog.isPaymentRestricted(packageName) ||
            PhoneBridge.isSensitivePackage(packageName) ||
            (action != Intent.ACTION_SEND && action != Intent.ACTION_VIEW) ||
            !uri.startsWith("content://") || uri.length > 2048 ||
            uri.any { it.isWhitespace() || it.isISOControl() } ||
            !MIME_TYPE_REGEX.matches(mime)
        ) {
            throw RemoteException("SHARE_REJECTED")
        }
        // One literal argument per value; no shell interprets the URI or MIME type.
        val command = buildList {
            add("/system/bin/am")
            add("start")
            add("--display")
            add(displayId.toString())
            add("-a")
            add(action)
            if (action == Intent.ACTION_SEND) {
                add("-t")
                add(mime)
                add("--eu")
                add(Intent.EXTRA_STREAM)
                add(uri)
            } else {
                add("-d")
                add(uri)
                add("-t")
                add(mime)
            }
            add("-p")
            add(packageName)
            add("--activity-multiple-task")
        }
        val process = ProcessBuilder(command).redirectErrorStream(true).start()
        try {
            if (!process.waitFor(8, TimeUnit.SECONDS)) throw RemoteException("SHARE_TIMEOUT")
            val output = process.inputStream.bufferedReader().use { it.readText() }
            val failed = output.lineSequence().any {
                it.startsWith("Error", ignoreCase = true) || it.startsWith("Exception")
            }
            Log.i(TAG, "launchShare display=$displayId pkg=$packageName action=$action code=${process.exitValue()} output=$output")
            if (process.exitValue() != 0 || failed) throw RemoteException("SHARE_FAILED: $output")
        } finally {
            process.destroy()
        }
    }

    /**
     * R27.9.8：把一段纯文本以 ACTION_SEND(text/plain) 投到后台副屏的指定组件。
     *
     * 小米超级小爱的 ShareReceiverActivity 收到文本后会自动补「搜索一下：」前缀并
     * 联网检索，在副屏全屏拉起 voice_assist_root，完全不干扰主屏。
     *
     * 硬化与 launchShare 一致：组件名必须合法且不含空白/控制字符，文本长度有界，
     * 不接受任何 shell 元字符解释（ProcessBuilder 逐字传参，不拼 shell 字符串）。
     */
    override fun launchTextShare(displayId: Int, component: String, text: String): String {
        if (displayId <= 0 || synchronized(displays) { !displays.containsKey(displayId) }) {
            return "BACKGROUND_DISPLAY_LOST"
        }
        val separator = component.indexOf('/')
        if (separator <= 0 || separator == component.lastIndex) return "COMPONENT_REJECTED"
        val packageName = component.substring(0, separator)
        val className = component.substring(separator + 1)
        if (!PACKAGE_NAME_REGEX.matches(packageName) || !CLASS_NAME_REGEX.matches(className) ||
            AppCatalog.isPaymentRestricted(packageName) || PhoneBridge.isSensitivePackage(packageName)
        ) {
            return "COMPONENT_REJECTED"
        }
        if (text.isBlank() || text.length > MAX_TEXT_SHARE_CHARS || text.any { it.isISOControl() }) {
            return "TEXT_REJECTED"
        }
        // One literal argument per value; no shell interprets the component or the text.
        val command = listOf(
            "/system/bin/am", "start",
            "--display", displayId.toString(),
            "-a", Intent.ACTION_SEND,
            "-t", "text/plain",
            "--es", Intent.EXTRA_TEXT, text,
            "-n", component,
        )
        val process = ProcessBuilder(command).redirectErrorStream(true).start()
        return try {
            if (!process.waitFor(8, TimeUnit.SECONDS)) {
                "TEXT_SHARE_TIMEOUT"
            } else {
                val output = process.inputStream.bufferedReader().use { it.readText() }
                val failed = output.lineSequence().any {
                    it.startsWith("Error", ignoreCase = true) || it.startsWith("Exception")
                }
                Log.i(TAG, "launchTextShare display=$displayId component=$component code=${process.exitValue()} output=$output")
                if (process.exitValue() != 0 || failed) "TEXT_SHARE_FAILED" else "OK"
            }
        } finally {
            process.destroy()
        }
    }

    override fun releaseDisplay(displayId: Int) {
        val display = synchronized(displays) { displays.remove(displayId) }
        if (display != null) {
            display.release()
            Log.i(TAG, "display $displayId released")
        }
    }

    // ---- R17.1 cross-display task queries & moves (shell identity) ----

    private val taskManager: Any? by lazy {
        runCatching {
            Class.forName("android.app.ActivityTaskManager").getMethod("getService").invoke(null)
        }.getOrNull()
    }

    private fun taskInfoField(name: String): Field? =
        runCatching { Class.forName("android.app.TaskInfo").getField(name) }.getOrNull()

    /** IActivityTaskManager.getTasks; API 33+ has a displayId overload. */
    private fun allTasks(): List<Any> {
        val manager = taskManager ?: return emptyList()
        val methods = manager.javaClass.methods.filter { it.name == "getTasks" }
        val withDisplay = methods.firstOrNull { it.parameterTypes.size == 4 }
        val tasks = runCatching {
            if (withDisplay != null) {
                withDisplay.invoke(manager, MAX_TASKS, false, false, DISPLAY_INVALID)
            } else {
                methods.firstOrNull { it.parameterTypes.size == 3 }?.invoke(manager, MAX_TASKS, false, false)
            } as? List<*>
        }.getOrNull() ?: return emptyList()
        return tasks.filterNotNull()
    }

    private fun tasksOn(displayId: Int): List<Any> {
        val displayField = taskInfoField("displayId") ?: return emptyList()
        return allTasks().filter { runCatching { displayField.getInt(it) == displayId }.getOrDefault(false) }
    }

    private fun taskById(taskId: Int): Any? {
        val idField = taskInfoField("taskId") ?: return null
        return allTasks().firstOrNull { runCatching { idField.getInt(it) == taskId }.getOrDefault(false) }
    }

    override fun topTaskId(displayId: Int): Int = try {
        val idField = taskInfoField("taskId")
        if (idField == null) -1 else tasksOn(displayId).firstOrNull()?.let { idField.getInt(it) } ?: -1
    } catch (error: Throwable) {
        Log.w(TAG, "topTaskId failed", error)
        -1
    }

    override fun packageOfTask(taskId: Int): String? = try {
        taskById(taskId)?.let { task ->
            listOf("topActivity", "baseActivity").firstNotNullOfOrNull { name ->
                runCatching { (taskInfoField(name)?.get(task) as? ComponentName)?.packageName }.getOrNull()
            }
        }
    } catch (error: Throwable) {
        Log.w(TAG, "packageOfTask failed", error)
        null
    }

    override fun displayOfTask(taskId: Int): Int = try {
        taskById(taskId)?.let { taskInfoField("displayId")?.getInt(it) } ?: -1
    } catch (error: Throwable) {
        Log.w(TAG, "displayOfTask failed", error)
        -1
    }

    /**
     * Move a root task between the main display and OUR virtual displays only.
     * Prefers IActivityTaskManager.moveRootTaskToDisplay (the call behind
     * 'am display move-stack'); falls back to the same am command with one
     * literal argument per value. Unsupported ROMs return "UNSUPPORTED"
     * instead of crashing so the takeover UI can degrade explicitly.
     */
    override fun moveTaskToDisplay(taskId: Int, targetDisplayId: Int): String {
        Log.i(TAG, "moveTaskToDisplay($taskId, $targetDisplayId) enter")
        if (taskId <= 0) return "REJECTED: invalid task"
        if (targetDisplayId != 0) {
            synchronized(displays) {
                if (!displays.containsKey(targetDisplayId)) return "REJECTED: unknown target display"
            }
        }
        return try {
            if (taskById(taskId) == null) return "TASK_GONE"
            val manager = taskManager
            val reflectionError: Throwable? = if (manager == null) {
                IllegalStateException("ActivityTaskManager unavailable")
            } else {
                runCatching {
                    manager.javaClass.getMethod("moveRootTaskToDisplay", Int::class.java, Int::class.java)
                        .invoke(manager, taskId, targetDisplayId)
                }.exceptionOrNull()
            }
            if (reflectionError != null) {
                Log.w(TAG, "moveRootTaskToDisplay unavailable, falling back to am", reflectionError)
                val process = ProcessBuilder(
                    "/system/bin/am", "display", "move-stack", taskId.toString(), targetDisplayId.toString(),
                ).redirectErrorStream(true).start()
                val output = process.inputStream.bufferedReader().use { it.readText() }
                val exit = process.waitFor()
                if (exit != 0 || output.contains("Error", ignoreCase = true) || output.contains("Exception")) {
                    val unsupported = reflectionError is NoSuchMethodException ||
                        output.contains("Unknown command", ignoreCase = true) ||
                        output.contains("unknown", ignoreCase = true)
                    return if (unsupported) "UNSUPPORTED" else "FAILED: " + output.trim().take(200)
                }
            }
            if (displayOfTask(taskId) == targetDisplayId) "OK" else "FAILED: task did not land on target display"
        } catch (error: Throwable) {
            Log.e(TAG, "moveTaskToDisplay failed", error)
            "FAILED: " + (error.message ?: error.javaClass.simpleName)
        }
    }

    override fun info(): String {
        val ids = synchronized(displays) { displays.keys.toList() }
        return "pid=${Process.myPid()}, uid=${Process.myUid()}, displays=$ids"
    }

    private val expected = ComponentName(BuildConfig.APPLICATION_ID, "com.dshpocket.agent.OutpostAccessibilityService")

    override fun ensureAccessibilityEnabled(componentName: String): String {
        if (ComponentName.unflattenFromString(componentName) != expected) return "REJECTED: component must belong to Rurea"
        if (context == null) return "UNAVAILABLE"
        return try {
            val global = command(listOf("settings", "get", "secure", Settings.Secure.ACCESSIBILITY_ENABLED))
            if (global != "1") return "USER_CONFIRMATION_REQUIRED"
            val services = command(listOf("settings", "get", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES))
            if (services.split(':').any { ComponentName.unflattenFromString(it) == expected }) "AUTHORIZED"
            else "USER_CONFIRMATION_REQUIRED"
        } catch (_: Exception) {
            "UNAVAILABLE"
        }
    }

    override fun restartAccessibility(componentName: String, gapMs: Long): String {
        if (ComponentName.unflattenFromString(componentName) != expected) return "REJECTED: component must belong to Rurea"
        val current = repair ?: return "UNAVAILABLE"
        if (!current.enabled) return "DISABLED"
        val grant = ensureAccessibilityEnabled(componentName)
        if (grant != "AUTHORIZED" && !current.canRestorePriorGrant()) return grant
        current.reportClientBindingLost(gapMs.coerceIn(0, 2_000))
        return "REQUESTED"
    }

    override fun accessibilityRepairState(): String {
        val status = repair?.monitor?.status ?: return "SHELL_NOT_STARTED:0"
        return "${status.state}:${status.attempts}"
    }

    override fun setAccessibilityRepairEnabled(enabled: Boolean) {
        repair?.requestConsent(enabled)
    }

    override fun setAccessibilityRepairConfig(
        enabled: Boolean,
        priorGrantAuthorized: Boolean,
        tcpKeepaliveAllowed: Boolean,
    ) {
        repair?.requestConfig(enabled, priorGrantAuthorized, tcpKeepaliveAllowed)
    }

    internal fun startAccessibilityMonitor(handler: Handler, recoverHost: () -> Boolean, checkHost: (Boolean) -> Unit) {
        repair = ShellAccessibilityRepair(requireNotNull(context), handler, recoverHost, checkHost)
    }

    internal fun retainForAccessibility(): Boolean = repair?.let {
        AccessibilityKeepalivePolicy.shouldRetainDaemon(
            repairEnabled = it.enabled,
            channel = it.shellChannelStatus(),
            packageState = it.hostPackageState(),
        )
    } == true

    internal fun accessibilityHostExited() {
        repair?.reportClientBindingLost(0)
    }

    private inner class ShellAccessibilityRepair(
        private val shell: Context,
        val handler: Handler,
        private val recoverHost: () -> Boolean,
        private val checkHost: (Boolean) -> Unit,
    ) {
        private val resolver = shell.contentResolver
        private val servicesUri = Settings.Secure.getUriFor(Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
        private val enabledUri = Settings.Secure.getUriFor(Settings.Secure.ACCESSIBILITY_ENABLED)
        private val wirelessUri = Settings.Global.getUriFor("adb_wifi_enabled")
        @Volatile var enabled = false
            private set
        @Volatile var priorGrantAuthorized = false
            private set
        @Volatile var tcpKeepaliveAllowed = true
            private set
        private val accessibility by lazy { shell.getSystemService(AccessibilityManager::class.java) }
        private var observing = false
        private var servicesListener: AccessibilityManager.AccessibilityServicesStateChangeListener? = null
        private var monitoring = false
        private var clientBindingLost = false
        private var lastObservation: Observation? = null
        val monitor = AccessibilityRepairMonitor(
            now = SystemClock::elapsedRealtime,
            schedule = { task, delay -> handler.postDelayed(task, delay) },
            cancel = handler::removeCallbacks,
            observe = {
                observation().also { state ->
                    if (state != lastObservation) Log.d(TAG, "Accessibility repair observation: $state")
                    lastObservation = state
                }
            },
            recover = ::restoreRureaBinding,
        )
        private val observer = object : ContentObserver(handler) {
            override fun onChange(selfChange: Boolean) { monitor.recheck() }
        }

        fun requestConsent(value: Boolean) {
            enabled = value
            handler.post { setEnabled(enabled) }
        }

        fun requestConfig(value: Boolean, priorGrant: Boolean, tcpKeepalive: Boolean) {
            enabled = value
            priorGrantAuthorized = priorGrant
            tcpKeepaliveAllowed = tcpKeepalive
            handler.post {
                setEnabled(enabled)
                if (enabled) monitor.recheck()
            }
        }

        fun reportClientBindingLost(delay: Long) {
            handler.postDelayed({
                if (enabled) {
                    clientBindingLost = true
                    monitor.recheck()
                }
            }, delay)
        }

        private fun setEnabled(value: Boolean) {
            if (monitoring == value) return
            monitoring = value
            if (value) {
                observing = runCatching {
                    for (uri in listOf(servicesUri, enabledUri, wirelessUri)) {
                        resolver.registerContentObserver(uri, false, observer)
                    }
                }.onFailure { Log.i(TAG, "Settings observation unavailable; using accessibility state and periodic checks") }.isSuccess
                if (!observing) {
                    runCatching { resolver.unregisterContentObserver(observer) }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        runCatching {
                            val listener = AccessibilityManager.AccessibilityServicesStateChangeListener { monitor.recheck() }
                            accessibility.addAccessibilityServicesStateChangeListener({ work -> handler.post(work) }, listener)
                            servicesListener = listener
                        }.onFailure { Log.i(TAG, "Accessibility state listener unavailable; using periodic checks") }
                    }
                }
            } else {
                if (observing) runCatching { resolver.unregisterContentObserver(observer) }
                observing = false
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    servicesListener?.let { runCatching { accessibility.removeAccessibilityServicesStateChangeListener(it) } }
                    servicesListener = null
                }
                clientBindingLost = false
                lastObservation = null
            }
            monitor.setEnabled(value)
            if (!value) checkHost(false)
        }

        fun wirelessDebugging(): Boolean? = when (runCatching {
            command(listOf("settings", "get", "global", "adb_wifi_enabled"))
        }.getOrNull()) {
            "1" -> true
            "0" -> false
            else -> null
        }

        private fun adbTcpPort(): Int? {
            val runtimePort = runCatching {
                command(listOf("/system/bin/getprop", "service.adb.tcp.port"))
            }.getOrNull()
            AccessibilityKeepalivePolicy.parseAdbTcpPort(runtimePort)?.let { return it }
            val persistPort = runCatching {
                command(listOf("/system/bin/getprop", "persist.adb.tcp.port"))
            }.getOrNull()
            return AccessibilityKeepalivePolicy.parseAdbTcpPort(persistPort)
        }

        private fun isLoopback5555Reachable(): Boolean =
            AdbMdnsDiscovery.isTcpReachable("127.0.0.1", AccessibilityKeepalivePolicy.KEEPALIVE_ADB_PORT, 180)

        fun shellChannelStatus(): ShellChannelStatus {
            val wireless = wirelessDebugging()
            val tcpPort = if (wireless == true || !tcpKeepaliveAllowed) null else adbTcpPort()
            val loopback5555 = if (wireless == true || !tcpKeepaliveAllowed || tcpPort != AccessibilityKeepalivePolicy.KEEPALIVE_ADB_PORT) {
                false
            } else {
                isLoopback5555Reachable()
            }
            return AccessibilityKeepalivePolicy.evaluateShellChannel(
                adbWifiEnabled = wireless,
                tcpKeepaliveAllowed = tcpKeepaliveAllowed,
                adbTcpPort = tcpPort,
                loopback5555Reachable = loopback5555,
            )
        }

        fun hostPackageState(): HostPackageState = try {
            val info = shell.packageManager.getApplicationInfo(expected.packageName, 0)
            AccessibilityKeepalivePolicy.classifyHostPackage(
                installed = true,
                enabled = info.enabled,
                stopped = info.flags and ApplicationInfo.FLAG_STOPPED != 0,
            )
        } catch (_: NameNotFoundException) {
            HostPackageState.UNINSTALLED
        } catch (_: Exception) {
            HostPackageState.UNKNOWN
        }

        fun canRestorePriorGrant(): Boolean =
            enabled && priorGrantAuthorized &&
                shellChannelStatus() == ShellChannelStatus.AVAILABLE &&
                hostPackageState() == HostPackageState.ACTIVE

        private fun observation(): Observation {
            val channel = shellChannelStatus()
            val pkgState = hostPackageState()
            val retain = AccessibilityKeepalivePolicy.shouldRetainDaemon(enabled, channel, pkgState)
            checkHost(retain)
            if (channel != ShellChannelStatus.AVAILABLE) return Observation.SHELL_DISCONNECTED
            if (pkgState != HostPackageState.ACTIVE) return Observation.NEEDS_CONFIRMATION
            val grantPresent = ensureAccessibilityEnabled(expected.flattenToString()) == "AUTHORIZED"
            val serviceConnected = if (grantPresent && !clientBindingLost) {
                runCatching {
                    accessibility.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
                        .any { ComponentName.unflattenFromString(it.id.orEmpty()) == expected }
                }.getOrNull() ?: return Observation.NEEDS_CONFIRMATION
            } else {
                false
            }
            val safeContext = if (!grantPresent || clientBindingLost || !serviceConnected) unlockedSafeContext() else true
            return AccessibilityKeepalivePolicy.classifyObservation(
                channel = channel,
                packageState = pkgState,
                grantPresent = grantPresent,
                canRestoreGrant = priorGrantAuthorized,
                serviceConnected = serviceConnected,
                clientBindingLost = clientBindingLost,
                safeScreenContext = safeContext,
            )
        }

        private fun unlockedSafeContext(): Boolean = runCatching {
            val keyguard = shell.getSystemService(KeyguardManager::class.java)
            val power = shell.getSystemService(PowerManager::class.java)
            val foreground = tasksOn(Display.DEFAULT_DISPLAY).firstOrNull()
            val top = foreground?.let { taskInfoField("topActivity")?.get(it) as? ComponentName }
            val home = shell.packageManager.resolveActivity(
                Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME),
                PackageManager.MATCH_DEFAULT_ONLY,
            )?.activityInfo
            val topPkg = top?.packageName
            val sensitiveOrPayment = topPkg != null &&
                (PhoneBridge.isSensitivePackage(topPkg) || AppCatalog.isPaymentRestricted(topPkg))
            AccessibilityKeepalivePolicy.isSafeRepairForeground(
                deviceLocked = keyguard.isDeviceLocked,
                keyguardLocked = keyguard.isKeyguardLocked,
                screenInteractive = power.isInteractive,
                topPackage = topPkg,
                topClassName = top?.className,
                homePackage = home?.packageName,
                homeClassName = home?.name,
                selfPackage = expected.packageName,
                sensitiveOrPayment = sensitiveOrPayment,
            )
        }.getOrDefault(false)

        private fun restoreOwnAccessibilityEntry(componentFlat: String): Boolean {
            if (ComponentName.unflattenFromString(componentFlat) != expected) return false
            return runCatching {
                val current = command(listOf("settings", "get", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES))
                val merged = AccessibilityKeepalivePolicy.mergeServicePreservingOthers(current, expected.flattenToString())
                command(listOf("settings", "put", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, merged))
                command(listOf("settings", "put", "secure", Settings.Secure.ACCESSIBILITY_ENABLED, "1"))
                val verify = command(listOf("settings", "get", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES))
                AccessibilityKeepalivePolicy.containsService(verify, expected.flattenToString())
            }.onFailure { err ->
                Log.w(TAG, "Failed to restore Rurea accessibility entry", err)
            }.getOrDefault(false)
        }

        private fun rebindOwnAccessibilityEntry(componentFlat: String): Boolean {
            if (ComponentName.unflattenFromString(componentFlat) != expected) return false
            return runCatching {
                val original = command(listOf("settings", "get", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES))
                val without = AccessibilityKeepalivePolicy.removeServicePreservingOthers(original, expected.flattenToString())
                if (without.isEmpty()) {
                    command(listOf("settings", "delete", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES))
                } else {
                    command(listOf("settings", "put", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, without))
                }
                Thread.sleep(350L)
                val reread = runCatching {
                    command(listOf("settings", "get", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES))
                }.getOrDefault(without)
                val withOurs = AccessibilityKeepalivePolicy.mergeServicePreservingOthers(reread, expected.flattenToString())
                command(listOf("settings", "put", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, withOurs))
                command(listOf("settings", "put", "secure", Settings.Secure.ACCESSIBILITY_ENABLED, "1"))
                val verify = command(listOf("settings", "get", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES))
                val ok = AccessibilityKeepalivePolicy.containsService(verify, expected.flattenToString())
                if (!ok && original.isNotBlank() && !original.equals("null", ignoreCase = true)) {
                    runCatching {
                        command(listOf("settings", "put", "secure", Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, original))
                    }
                }
                ok
            }.onFailure { err ->
                Log.w(TAG, "Failed to rebind Rurea accessibility entry", err)
            }.getOrDefault(false)
        }

        private fun restoreRureaBinding() {
            if (!enabled ||
                shellChannelStatus() != ShellChannelStatus.AVAILABLE ||
                hostPackageState() != HostPackageState.ACTIVE ||
                !unlockedSafeContext()
            ) return
            val expectedFlat = expected.flattenToString()
            val grantPresent = ensureAccessibilityEnabled(expectedFlat) == "AUTHORIZED"
            if (grantPresent) {
                if (recoverHost()) {
                    clientBindingLost = false
                    Log.i(TAG, "Accessibility repair restored the Rurea binding (shell pid=" + Process.myPid() + ")")
                    return
                }
                if (rebindOwnAccessibilityEntry(expectedFlat)) {
                    clientBindingLost = false
                    Log.i(TAG, "Accessibility repair cycled Rurea entry for rebind (shell pid=" + Process.myPid() + ")")
                } else {
                    Log.d(TAG, "Accessibility repair is waiting for the Android binding")
                }
                return
            }
            if (!priorGrantAuthorized) return
            if (restoreOwnAccessibilityEntry(expectedFlat)) {
                clientBindingLost = false
                Log.i(TAG, "Accessibility repair restored prior Rurea grant (shell pid=" + Process.myPid() + ")")
            }
        }
    }

    override fun getAudioMode(packageName: String): String {
        if (AppAccessPolicy.normalize(packageName) != packageName || packageName == com.dshpocket.BuildConfig.APPLICATION_ID) return "REJECTED"
        return runCatching { command(listOf("appops", "get", packageName, "PLAY_AUDIO")) }.getOrElse { "FAILED" }
    }

    override fun setAudioMode(packageName: String, mode: String): String {
        if (AppAccessPolicy.normalize(packageName) != packageName || packageName == com.dshpocket.BuildConfig.APPLICATION_ID || mode !in setOf("allow", "ignore", "deny", "default", "foreground")) return "REJECTED"
        val output = runCatching { command(listOf("appops", "set", packageName, "PLAY_AUDIO", mode)) }.getOrElse { return "FAILED" }
        return if (output.contains("error", true) || output.contains("exception", true)) "FAILED: $output" else "OK"
    }

    private fun command(args: List<String>): String {
        val process = ProcessBuilder(args).redirectErrorStream(true).start()
        try {
            if (!process.waitFor(5, TimeUnit.SECONDS)) error("command timed out")
            val output = process.inputStream.bufferedReader().use { it.readText().trim() }
            check(process.exitValue() == 0) { output }
            return output
        } finally {
            process.destroyForcibly()
        }
    }

    internal fun hostProcessRunning(): Boolean = runCatching {
        command(listOf("pidof", expected.packageName)).isNotBlank()
    }.getOrDefault(false)

    internal fun releaseDisplays() {
        val all = synchronized(displays) {
            val copy = displays.values.toList()
            displays.clear()
            copy
        }
        all.forEach { runCatching { it.release() } }
    }

    override fun destroy() {
        releaseDisplays()
        Log.i(TAG, "destroy")
        System.exit(0)
    }

    private fun displayFlags(): Int {
        var flags = FLAG_PUBLIC or FLAG_OWN_CONTENT_ONLY or FLAG_SUPPORTS_TOUCH or
            FLAG_ROTATES_WITH_CONTENT or FLAG_DESTROY_CONTENT_ON_REMOVAL or FLAG_TOUCH_FEEDBACK_DISABLED
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            flags = flags or FLAG_TRUSTED or FLAG_OWN_DISPLAY_GROUP or FLAG_ALWAYS_UNLOCKED
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            flags = flags or FLAG_OWN_FOCUS or FLAG_STEAL_TOP_FOCUS_DISABLED
        }
        return flags
    }

    private fun shellContext(provided: Context?): Context {
        val base = provided ?: systemContext()
        return ShellContext(base)
    }

    private fun systemContext(): Context {
        val activityThreadClass = Class.forName("android.app.ActivityThread")
        val thread = activityThreadClass.getMethod("currentActivityThread").invoke(null)
            ?: newActivityThread(activityThreadClass)
        val method = activityThreadClass.getDeclaredMethod("getSystemContext")
        method.isAccessible = true
        return method.invoke(thread) as Context
    }

    private fun newActivityThread(activityThreadClass: Class<*>): Any {
        val constructor: Constructor<*> = activityThreadClass.getDeclaredConstructor()
        constructor.isAccessible = true
        val thread = constructor.newInstance()
        activityThreadClass.getDeclaredField("sCurrentActivityThread").apply {
            isAccessible = true
            set(null, thread)
        }
        activityThreadClass.getDeclaredField("mSystemThread").apply {
            isAccessible = true
            setBoolean(thread, true)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching {
                val controllerClass = Class.forName("android.app.ConfigurationController")
                val internalClass = Class.forName("android.app.ActivityThreadInternal")
                val controllerConstructor = controllerClass.getDeclaredConstructor(internalClass)
                controllerConstructor.isAccessible = true
                activityThreadClass.getDeclaredField("mConfigurationController").apply {
                    isAccessible = true
                    set(thread, controllerConstructor.newInstance(thread))
                }
            }
        }
        runCatching {
            val bindDataClass = Class.forName("android.app.ActivityThread\$AppBindData")
            val bindDataConstructor = bindDataClass.getDeclaredConstructor()
            bindDataConstructor.isAccessible = true
            val bindData = bindDataConstructor.newInstance()
            val info = ApplicationInfo()
            info.packageName = SHELL_PACKAGE
            bindDataClass.getDeclaredField("appInfo").apply {
                isAccessible = true
                set(bindData, info)
            }
            activityThreadClass.getDeclaredField("mBoundApplication").apply {
                isAccessible = true
                set(thread, bindData)
            }
        }
        runCatching {
            val initial = activityThreadClass.getDeclaredField("mInitialApplication")
            initial.isAccessible = true
            if (initial.get(thread) == null) {
                initial.set(thread, Instrumentation.newApplication(Application::class.java, ShellContext(systemContext())))
            }
        }
        return thread
    }

    private class ShellContext(base: Context) : ContextWrapper(base) {
        override fun getPackageName(): String = SHELL_PACKAGE
        override fun getOpPackageName(): String = SHELL_PACKAGE
        override fun getApplicationContext(): Context = this
        override fun getAttributionSource(): AttributionSource =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                AttributionSource.Builder(SHELL_UID).setPackageName(SHELL_PACKAGE).build()
            } else {
                super.getAttributionSource()
            }
    }

    private companion object {
        const val TAG = "DshBackgroundDisplay"
        const val SHELL_PACKAGE = "com.android.shell"
        const val SHELL_UID = 2000
        const val MAX_TASKS = 64
        const val DISPLAY_INVALID = -1
        val PACKAGE_NAME_REGEX = Regex("^[a-zA-Z][a-zA-Z0-9_]*(?:\\.[a-zA-Z][a-zA-Z0-9_]*)+$")
        val MIME_TYPE_REGEX = Regex("^[a-zA-Z0-9!#$&^_.+-]+/[a-zA-Z0-9!#$&^_.+-]+$")
        val CLASS_NAME_REGEX = Regex("^[a-zA-Z][a-zA-Z0-9_]*(?:\\.[a-zA-Z][a-zA-Z0-9_$]*)+$")
        const val MAX_TEXT_SHARE_CHARS = 400
        const val FLAG_PUBLIC = 1 shl 0
        const val FLAG_OWN_CONTENT_ONLY = 1 shl 3
        const val FLAG_SUPPORTS_TOUCH = 1 shl 6
        const val FLAG_ROTATES_WITH_CONTENT = 1 shl 7
        const val FLAG_DESTROY_CONTENT_ON_REMOVAL = 1 shl 8
        const val FLAG_TRUSTED = 1 shl 10
        const val FLAG_OWN_DISPLAY_GROUP = 1 shl 11
        const val FLAG_ALWAYS_UNLOCKED = 1 shl 12
        const val FLAG_TOUCH_FEEDBACK_DISABLED = 1 shl 13
        const val FLAG_OWN_FOCUS = 1 shl 14
        const val FLAG_STEAL_TOP_FOCUS_DISABLED = 1 shl 16
    }
}
