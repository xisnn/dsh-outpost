package com.dshpocket.agent.core

/**
 * R27.14 代点用的纯数据模型与宿主接口。
 *
 * 树和窗口都是快照（[UiNode] / [UiWindow]），不持有任何 Android 对象；
 * 真机上的读写由 app 侧的适配器实现 [AssistedSetupHost]。
 */

/** 无障碍树里的一个节点快照。 */
data class UiNode(
    val id: Long,
    val parentId: Long,
    val packageName: String,
    val className: String,
    val text: String? = null,
    val contentDescription: String? = null,
    val viewIdResourceName: String? = null,
    val isClickable: Boolean = false,
    val isCheckable: Boolean = false,
    val isChecked: Boolean = false,
    val isVisibleToUser: Boolean = true,
    val isEnabled: Boolean = true,
    val isPassword: Boolean = false,
    val windowId: Int = 0,
    val left: Int = 0,
    val top: Int = 0,
    val right: Int = 0,
    val bottom: Int = 0,
    val children: List<UiNode> = emptyList(),
) {
    /** 节点中心点（手势兜底点击用）。 */
    val centerX: Int get() = (left + right) / 2
    val centerY: Int get() = (top + bottom) / 2
}

/** 一个窗口快照。 */
data class UiWindow(
    val id: Int,
    val type: Int,
    val layer: Int,
    val isActive: Boolean,
    val isFocused: Boolean,
    val title: String? = null,
    val packageName: String? = null,
    val root: UiNode? = null,
)

/** 一次读屏快照。 */
data class UiSnapshot(
    val windows: List<UiWindow>,
    val nodeCount: Int = 0,
)

/** 浮层提示（文案在 UI 侧统一维护，这里只给语义）。 */
enum class OverlayHint { NONE, WORKING, CONFIRM }

/** 点击方式：先 ACTION_CLICK，ROM 不暴露就退回手势。 */
enum class ClickMethod { ACTION_CLICK, GESTURE, FAILED }

/**
 * 代点宿主：真机上由无障碍服务实现，单测里由假实现驱动。
 *
 * 边界：这里不实现任何系统设置写入 —— 写系统设置走
 * [SystemSettingsAutoWrite]，且必须持有 WRITE_SECURE_SETTINGS。
 */
interface AssistedSetupHost {
    fun snapshot(): UiSnapshot

    /** resolveActivity(ACTION_SETTINGS) 得到的包名；不硬编码。 */
    fun settingsPackage(): String?

    fun ownPackage(): String

    /** 带高亮 extras 跳到系统设置的对应页（见 [SettingsIntentPlan]）。 */
    fun launch(target: SettingsIntentPlan.SettingsTarget): Boolean

    /** 开始配对（app 侧已有配对引导与通知）。 */
    fun beginPairing(): Boolean

    /** 第一种点击方式：ACTION_CLICK。 */
    fun actionClick(node: UiNode): Boolean

    /** 第二种点击方式：dispatchGesture 点节点中心点，按住 [AssistedVendorSetup.GESTURE_HOLD_MS]。 */
    fun gestureClick(node: UiNode): Boolean

    /** 向下翻一屏。 */
    fun scrollForward(node: UiNode): Boolean

    /** 重新读一遍这个节点；节点已经不在了返回 null。 */
    fun refresh(node: UiNode): UiNode?

    fun developerOptionsEnabled(): Boolean

    fun usbDebuggingEnabled(): Boolean

    fun wirelessDebuggingEnabled(): Boolean

    fun overlay(hint: OverlayHint)

    /** 代点失败且还停在系统设置里时，把 Rurea 叫回前台。 */
    fun bringOwnAppToFront()

    fun nowMs(): Long

    fun sleepMs(ms: Long)
}
