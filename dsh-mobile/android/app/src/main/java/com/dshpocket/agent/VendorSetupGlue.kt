package com.dshpocket.agent

import android.accessibilityservice.AccessibilityService
import android.app.AppOpsManager
import android.content.ComponentName
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.graphics.Path
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.provider.Settings
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.TextView
import com.dshpocket.agent.core.AssistedSetupHost
import com.dshpocket.agent.core.AssistedSetupRunner
import com.dshpocket.agent.core.AssistedVendorSetup
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.core.DisplayDialogGuard
import com.dshpocket.agent.core.GetpropPropertyReader
import com.dshpocket.agent.core.OverlayHint
import com.dshpocket.agent.core.SettingsIntentPlan
import com.dshpocket.agent.core.SetupStateProbe
import com.dshpocket.agent.core.SystemSettingsAutoWrite
import com.dshpocket.agent.core.UiNode
import com.dshpocket.agent.core.UiSnapshot
import com.dshpocket.agent.core.UiWindow
import com.dshpocket.agent.core.VendorDeviceProfile
import com.dshpocket.agent.core.VendorRomStrings
import com.dshpocket.agent.core.VendorSetupProfile

/**
 * R27.14 手机设置自动化的 Android 胶水层。
 *
 * 判定与节奏全在 agent-core（纯 JVM，可单测）；这里只做三件事：
 *  1. 把无障碍窗口 / 节点读成快照，把点击 / 滚动 / 浮层落到真机；
 *  2. 构造带高亮 extras、并且**钉住包名**的跳转 Intent；
 *  3. 读 / 写系统设置（写必须已经持有 WRITE_SECURE_SETTINGS）。
 *
 * 边界（与 agent-core 一致）：不代点系统安全确认弹窗、不碰密码输入框、
 * 不替用户启动任何第三方提权框架、不代开通知监听、不申请悬浮窗权限。
 */
internal class AndroidAssistedSetupHost(
    private val service: AccessibilityService,
    private val overlayUi: AccessibilityOverlayUi,
    private val pairingStarter: () -> Boolean,
) : AssistedSetupHost {

    private val context: Context = service.applicationContext
    private val mainHandler = Handler(Looper.getMainLooper())

    /** 节点 id → 从窗口根出发的子序号路径。refresh / click 都靠它重新定位。 */
    private val paths = HashMap<Long, String>()
    private val pathIds = HashMap<String, Long>()
    private var nextId = 1L

    private var banner: TextView? = null

    override fun snapshot(): UiSnapshot {
        val windows = runCatching { service.windows }.getOrNull().orEmpty()
        paths.clear()
        var nodeCount = 0
        val mapped = windows.map { window ->
            val root = runCatching { window.root }.getOrNull()
            val rootNode = root?.let { node ->
                nodeCount += 1
                build(node, window.id, emptyList())
            }
            UiWindow(
                id = window.id,
                type = window.type,
                layer = window.layer,
                isActive = window.isActive,
                isFocused = window.isFocused,
                title = window.title?.toString(),
                packageName = root?.packageName?.toString(),
                root = rootNode,
            )
        }
        return UiSnapshot(mapped, nodeCount)
    }

    private fun build(node: AccessibilityNodeInfo, windowId: Int, path: List<Int>): UiNode {
        val key = "$windowId/" + path.joinToString(".")
        val id = pathIds.getOrPut(key) { nextId++ }
        paths[id] = key
        val bounds = Rect()
        runCatching { node.getBoundsInScreen(bounds) }
        val children = ArrayList<UiNode>()
        val count = runCatching { node.childCount }.getOrDefault(0)
        for (index in 0 until count) {
            if (path.size >= MAX_DEPTH) break
            val child = runCatching { node.getChild(index) }.getOrNull() ?: continue
            children.add(build(child, windowId, path + index))
        }
        return UiNode(
            id = id,
            parentId = path.lastOrNull()?.let { index ->
                pathIds["$windowId/" + path.dropLast(1).joinToString(".")]
            } ?: -1L,
            packageName = node.packageName?.toString().orEmpty(),
            className = node.className?.toString().orEmpty(),
            text = node.text?.toString(),
            contentDescription = node.contentDescription?.toString(),
            viewIdResourceName = node.viewIdResourceName,
            isClickable = node.isClickable,
            isCheckable = node.isCheckable,
            isChecked = node.isChecked,
            isVisibleToUser = node.isVisibleToUser,
            isEnabled = node.isEnabled,
            isPassword = node.isPassword,
            windowId = windowId,
            left = bounds.left,
            top = bounds.top,
            right = bounds.right,
            bottom = bounds.bottom,
            children = children,
        )
    }

    /** 按路径重新走一遍树；走不到就是节点没了。 */
    private fun liveNode(id: Long): AccessibilityNodeInfo? {
        val key = paths[id] ?: return null
        val parts = key.split('/')
        if (parts.size != 2) return null
        val windowId = parts[0].toIntOrNull() ?: return null
        val indices = parts[1].split('.').filter { it.isNotBlank() }.mapNotNull { it.toIntOrNull() }
        val window = runCatching { service.windows }.getOrNull()?.firstOrNull { it.id == windowId } ?: return null
        var current: AccessibilityNodeInfo? = runCatching { window.root }.getOrNull() ?: return null
        for (index in indices) {
            current = runCatching { current?.getChild(index) }.getOrNull() ?: return null
        }
        return current
    }

    override fun settingsPackage(): String? = resolveSettingsPackage(context)

    override fun ownPackage(): String = context.packageName

    override fun launch(target: SettingsIntentPlan.SettingsTarget): Boolean =
        startSettingsIntent(context, target)

    override fun beginPairing(): Boolean = runCatching { pairingStarter() }.getOrDefault(false)

    override fun actionClick(node: UiNode): Boolean {
        val live = liveNode(node.id) ?: return false
        return runCatching { live.performAction(AccessibilityNodeInfo.ACTION_CLICK) }.getOrDefault(false)
    }

    /** 第二种点击方式：dispatchGesture 点节点中心点，按住 50ms。 */
    override fun gestureClick(node: UiNode): Boolean {
        val description = android.accessibilityservice.GestureDescription.Builder()
            .addStroke(
                android.accessibilityservice.GestureDescription.StrokeDescription(
                    Path().apply { moveTo(node.centerX.toFloat(), node.centerY.toFloat()) },
                    0L,
                    AssistedVendorSetup.GESTURE_HOLD_MS,
                ),
            )
            .build()
        return runCatching { service.dispatchGesture(description, null, null) }.getOrDefault(false)
    }

    override fun scrollForward(node: UiNode): Boolean {
        val live = liveNode(node.id)
        if (live != null && runCatching { live.isScrollable }.getOrDefault(false)) {
            if (runCatching { live.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) }.getOrDefault(false)) {
                return true
            }
        }
        val window = runCatching { service.windows }.getOrNull()
            ?.firstOrNull { it.id == node.windowId } ?: return false
        val root = runCatching { window.root }.getOrNull() ?: return false
        val scrollable = findScrollable(root) ?: return false
        return runCatching { scrollable.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) }
            .getOrDefault(false)
    }

    private fun findScrollable(node: AccessibilityNodeInfo?, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 24) return null
        if (runCatching { node.isScrollable }.getOrDefault(false)) return node
        val count = runCatching { node.childCount }.getOrDefault(0)
        for (index in 0 until count) {
            val child = runCatching { node.getChild(index) }.getOrNull() ?: continue
            findScrollable(child, depth + 1)?.let { return it }
        }
        return null
    }

    override fun refresh(node: UiNode): UiNode? {
        val live = liveNode(node.id) ?: return null
        val path = paths[node.id]?.substringAfter('/').orEmpty()
        val indices = path.split('.').filter { it.isNotBlank() }.mapNotNull { it.toIntOrNull() }
        val snapshot = build(live, node.windowId, indices)
        // build 会把 id 重新登记成同一个（路径没变），这里以重新读到的为准。
        return snapshot
    }

    override fun developerOptionsEnabled(): Boolean =
        Settings.Global.getInt(context.contentResolver, SystemSettingsAutoWrite.KEY_DEVELOPER, 0) == 1

    override fun usbDebuggingEnabled(): Boolean =
        Settings.Global.getInt(context.contentResolver, SystemSettingsAutoWrite.KEY_USB, 0) == 1

    override fun wirelessDebuggingEnabled(): Boolean =
        Settings.Global.getInt(context.contentResolver, SystemSettingsAutoWrite.KEY_WIRELESS, 0) == 1

    override fun overlay(hint: OverlayHint) {
        mainHandler.post {
            val windowManager = service.getSystemService(WindowManager::class.java) ?: return@post
            val existing = banner
            if (hint == OverlayHint.NONE) {
                if (existing != null) runCatching { windowManager.removeView(existing) }
                banner = null
                return@post
            }
            val text = when (hint) {
                OverlayHint.WORKING -> "Rurea 正在操作…"
                OverlayHint.CONFIRM -> "请确认系统提示"
                OverlayHint.NONE -> ""
            }
            if (existing != null) {
                existing.text = text
                return@post
            }
            val view = overlayUi.label(text).apply {
                background = overlayUi.rounded()
                setPadding(overlayUi.dp(14), overlayUi.dp(10), overlayUi.dp(14), overlayUi.dp(10))
            }
            val params = overlayUi.params(WindowManager.LayoutParams.WRAP_CONTENT, android.view.Gravity.BOTTOM or android.view.Gravity.CENTER_HORIZONTAL)
            runCatching { windowManager.addView(view, params) }
            banner = view
        }
    }

    override fun bringOwnAppToFront() {
        val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        runCatching { context.startActivity(intent) }
    }

    override fun nowMs(): Long = System.currentTimeMillis()

    override fun sleepMs(ms: Long) = Thread.sleep(ms)

    private companion object {
        const val MAX_DEPTH = 40
    }
}

/** resolveActivity(ACTION_SETTINGS) 得到的包名 —— 不硬编码 com.android.settings。 */
internal fun resolveSettingsPackage(context: Context): String? {
    val intent = Intent(Settings.ACTION_SETTINGS)
    val system = runCatching {
        context.packageManager.resolveActivity(intent, PackageManager.MATCH_SYSTEM_ONLY)
    }.getOrNull()
    val resolved = system ?: runCatching {
        context.packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
    }.getOrNull()
    return resolved?.activityInfo?.packageName
}

/**
 * 带高亮 extras 的跳转，并且**钉住包名**防劫持：
 * 解析结果与钉住的包不一致就放弃跳转。
 */
internal fun startSettingsIntent(
    context: Context,
    target: SettingsIntentPlan.SettingsTarget,
    allowFallback: Boolean = true,
): Boolean {
    val settingsPackage = resolveSettingsPackage(context) ?: return false
    val plan = SettingsIntentPlan.plan(target, context.packageName)
    val intent = Intent(plan.action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    plan.dataUri?.let { intent.data = Uri.parse(it) }
    intent.setPackage(settingsPackage)
    plan.highlightKey?.let { key ->
        intent.putExtra(SettingsIntentPlan.EXTRA_FRAGMENT_ARGS_KEY, key)
        intent.putExtra(
            SettingsIntentPlan.EXTRA_SHOW_FRAGMENT_ARGS,
            Bundle().apply { putString(SettingsIntentPlan.EXTRA_FRAGMENT_ARGS_KEY, key) },
        )
    }
    if (resolvesTo(context, intent, settingsPackage) && runCatching { context.startActivity(intent) }.isSuccess) {
        return true
    }
    val fallback = plan.fallbackAction?.takeIf { allowFallback } ?: return false
    val fallbackIntent = Intent(fallback).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).setPackage(settingsPackage)
    return resolvesTo(context, fallbackIntent, settingsPackage) &&
        runCatching { context.startActivity(fallbackIntent) }.isSuccess
}

internal fun releaseIdleDisplayForSystemAuth(context: Context) {
    val running = AgentRuntime.get(context).anyActive()
    val controller = BackgroundDisplayController.get(context)
    when (DisplayDialogGuard.beforeSystemAuthorization(running, controller.activeDisplayId() > 0)) {
        DisplayDialogGuard.AuthDecision.STOP_TASK_FIRST -> error(DisplayDialogGuard.AUTH_BLOCK_HINT)
        DisplayDialogGuard.AuthDecision.RELEASE_IDLE_DISPLAY -> {
            controller.stop()
            check(controller.activeDisplayId() <= 0) { DisplayDialogGuard.AUTH_BLOCK_HINT }
        }
        DisplayDialogGuard.AuthDecision.PROCEED -> Unit
    }
}

private fun resolvesTo(context: Context, intent: Intent, expected: String): Boolean {
    val resolved = runCatching {
        context.packageManager.resolveActivity(intent, PackageManager.MATCH_SYSTEM_ONLY)
    }.getOrNull() ?: runCatching {
        context.packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
    }.getOrNull()
    return resolved?.activityInfo?.packageName == expected
}

/** 读厂商 ROM 自己的字符串资源（当前系统语言）。 */
internal class AndroidRomResourceLookup(private val context: Context) : VendorRomStrings.RomResourceLookup {
    override fun string(resourceName: String): String? {
        val settingsPackage = resolveSettingsPackage(context) ?: return null
        return runCatching {
            val resources = context.packageManager.getResourcesForApplication(settingsPackage)
            val id = resources.getIdentifier(resourceName, "string", settingsPackage)
            if (id == 0) null else resources.getString(id)
        }.getOrNull()
    }
}

/** 直接写系统设置的宿主（写必须已经持有 WRITE_SECURE_SETTINGS）。 */
internal class AndroidSystemSettingsHost(private val context: Context) :
    SystemSettingsAutoWrite.SystemSettingsHost {

    override fun packageName(): String = context.packageName

    override fun canWriteSecureSettings(): Boolean = runCatching {
        context.checkSelfPermission(SystemSettingsAutoWrite.PERMISSION) == PackageManager.PERMISSION_GRANTED
    }.getOrDefault(false)

    override fun writeGlobal(name: String, value: Int): Boolean = runCatching {
        Settings.Global.putInt(context.contentResolver, name, value)
    }.getOrDefault(false)

    override fun readGlobal(name: String): Int? = runCatching {
        Settings.Global.getInt(context.contentResolver, name)
    }.getOrNull()

    override fun exec(command: String): String = runCatching {
        val process = Runtime.getRuntime().exec(arrayOf("sh", "-c", command))
        val output = process.inputStream.bufferedReader().use { it.readText() }
        process.waitFor()
        output
    }.getOrDefault("")

    override fun nowMs(): Long = System.currentTimeMillis()

    override fun sleepMs(ms: Long) = Thread.sleep(ms)
}

/** 无障碍列表的「去掉再加回」宿主。 */
internal class AndroidAccessibilityListHost(private val context: Context) :
    SystemSettingsAutoWrite.AccessibilityListHost {

    override fun readEnabledServices(): String = runCatching {
        Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
    }.getOrNull().orEmpty()

    override fun writeEnabledServices(value: String): Boolean = runCatching {
        Settings.Secure.putString(
            context.contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
            value,
        )
    }.getOrDefault(false)

    override fun serviceComponent(): String =
        ComponentName(context, OutpostAccessibilityService::class.java).flattenToString()

    override fun sleepMs(ms: Long) = Thread.sleep(ms)
}

/**
 * 检测改推送：ContentObserver 注册四个 Uri，状态真的变了才回调。
 * 通知权限没有回调，靠回到前台时 [snapshot] 主动刷新。
 */
internal class SetupStateObserver(
    private val context: Context,
    private val onChange: (SetupStateProbe.SetupSnapshot) -> Unit,
) {
    private var previous: SetupStateProbe.SetupSnapshot? = null

    private val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) {
            refresh()
        }
    }

    fun register() {
        val resolver: ContentResolver = context.contentResolver
        SetupStateProbe.OBSERVED_KEYS.forEach { key ->
            val uri = when (key.namespace) {
                SetupStateProbe.NAMESPACE_SECURE -> Settings.Secure.getUriFor(key.key)
                else -> Settings.Global.getUriFor(key.key)
            }
            runCatching { resolver.registerContentObserver(uri, false, observer) }
        }
    }

    fun unregister() {
        runCatching { context.contentResolver.unregisterContentObserver(observer) }
    }

    /** 回到前台时调一次；只有真的变了才推送。 */
    fun refresh(): SetupStateProbe.SetupSnapshot {
        val current = snapshot(context)
        if (SetupStateProbe.changed(previous, current)) {
            previous = current
            onChange(current)
        }
        return current
    }
}

/** 当前设置状态快照（无障碍三态 + 开发者选项 / USB / 无线调试 + 受限设置）。 */
internal fun snapshot(context: Context): SetupStateProbe.SetupSnapshot {
    val enabled = runCatching { OutpostAccessibilityService.isEnabled(context) }.getOrDefault(false)
    val running = OutpostAccessibilityService.instance != null
    val appOpsMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        runCatching {
            context.getSystemService(AppOpsManager::class.java)?.unsafeCheckOpNoThrow(
                SetupStateProbe.APP_OPS_RESTRICTED_SETTINGS,
                Process.myUid(),
                context.packageName,
            ) ?: SetupStateProbe.APP_OPS_MODE_ALLOWED
        }.getOrDefault(SetupStateProbe.APP_OPS_MODE_ALLOWED)
    } else {
        SetupStateProbe.APP_OPS_MODE_ALLOWED
    }
    val resolver = context.contentResolver
    return SetupStateProbe.snapshot(
        sdkInt = Build.VERSION.SDK_INT,
        accessibilityEnabled = enabled,
        accessibilityRunning = running,
        appOpsMode = appOpsMode,
        developerOptions = Settings.Global.getInt(resolver, SystemSettingsAutoWrite.KEY_DEVELOPER, 0) == 1,
        usbDebugging = Settings.Global.getInt(resolver, SystemSettingsAutoWrite.KEY_USB, 0) == 1,
        wirelessDebugging = Settings.Global.getInt(resolver, SystemSettingsAutoWrite.KEY_WIRELESS, 0) == 1,
    )
}

/** 识别厂商族 / 皮肤 / 大版本。 */
internal fun vendorProfile(context: Context): VendorDeviceProfile = VendorSetupProfile.resolve(
    manufacturer = Build.MANUFACTURER.orEmpty(),
    brand = Build.BRAND.orEmpty(),
    product = Build.PRODUCT.orEmpty(),
    display = Build.DISPLAY.orEmpty(),
    property = GetpropPropertyReader(),
    androidMajor = Build.VERSION.RELEASE.substringBefore('.').toIntOrNull() ?: 0,
)

/** 一次「自动打开」：按当前状态算出要代点哪几步，然后交给无障碍编排。 */
internal fun runAssistedVendorSetup(
    service: AccessibilityService,
    overlayUi: AccessibilityOverlayUi,
    pairingStarter: () -> Boolean,
): AssistedVendorSetup.AssistedOutcome {
    val context = service.applicationContext
    val profile = vendorProfile(context)
    val route = VendorSetupProfile.developerOptions(profile)
    val state = snapshot(context)
    val plan = AssistedVendorSetup.AssistedPlan(
        needDeveloperOptions = !state.developerOptions,
        needUsbDebugging = !state.usbDebugging,
        needWirelessDebugging = !state.wirelessDebugging,
        needPairingCode = state.accessibility == SetupStateProbe.AccessibilityTriState.ON,
    )
    return AssistedSetupRunner(AndroidAssistedSetupHost(service, overlayUi, pairingStarter)).run(plan, route)
}
