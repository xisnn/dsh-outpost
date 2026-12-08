package com.dshpocket.agent.core

/**
 * R27.14 检测改推送，不要轮询。
 *
 * app 侧用 ContentObserver 注册 [OBSERVED_KEYS] 这四个 Uri，状态变了自动刷新；
 * 通知权限没有回调，靠回到前台时 refresh()。
 *
 * 无障碍必须做三态（不是开关两态）：
 *   OFF                 根本没开
 *   ENABLED_NOT_RUNNING 系统设置里开着、服务却没在跑（App 被强行停止后常见），需要关掉再打开
 *   ON                  正常
 *
 * 另需检测「受限制的设置」（Android 13+ 非商店安装会被拦）：
 * AppOpsManager.unsafeCheckOpNoThrow("android:access_restricted_settings", myUid, pkg) != MODE_ALLOWED
 */
object SetupStateProbe {

    enum class AccessibilityTriState { OFF, ENABLED_NOT_RUNNING, ON }

    enum class RestrictedSetting { NOT_APPLICABLE, ALLOWED, RESTRICTED }

    /** 受限设置从 Android 13 开始生效 */
    const val RESTRICTED_MIN_SDK = 33

    const val APP_OPS_RESTRICTED_SETTINGS = "android:access_restricted_settings"

    /** AppOpsManager.MODE_ALLOWED */
    const val APP_OPS_MODE_ALLOWED = 0

    const val NAMESPACE_SECURE = "secure"
    const val NAMESPACE_GLOBAL = "global"

    data class ObservedKey(val namespace: String, val key: String)

    /** ContentObserver 要注册的四个 key。 */
    val OBSERVED_KEYS: List<ObservedKey> = listOf(
        ObservedKey(NAMESPACE_SECURE, "enabled_accessibility_services"),
        ObservedKey(NAMESPACE_GLOBAL, "development_settings_enabled"),
        ObservedKey(NAMESPACE_GLOBAL, "adb_wifi_enabled"),
        ObservedKey(NAMESPACE_GLOBAL, "adb_enabled"),
    )

    data class SetupSnapshot(
        val accessibility: AccessibilityTriState,
        val developerOptions: Boolean = false,
        val usbDebugging: Boolean = false,
        val wirelessDebugging: Boolean = false,
        val restricted: RestrictedSetting = RestrictedSetting.NOT_APPLICABLE,
    )

    fun triState(enabled: Boolean, running: Boolean): AccessibilityTriState = when {
        !enabled -> AccessibilityTriState.OFF
        !running -> AccessibilityTriState.ENABLED_NOT_RUNNING
        else -> AccessibilityTriState.ON
    }

    /**
     * 受限设置只看 AppOps 的判定；低版本一律 NOT_APPLICABLE ——
     * 不给用户看一个不存在的开关。
     */
    fun restrictedSetting(sdkInt: Int, appOpsMode: Int): RestrictedSetting = when {
        sdkInt < RESTRICTED_MIN_SDK -> RestrictedSetting.NOT_APPLICABLE
        appOpsMode != APP_OPS_MODE_ALLOWED -> RestrictedSetting.RESTRICTED
        else -> RestrictedSetting.ALLOWED
    }

    fun snapshot(
        sdkInt: Int,
        accessibilityEnabled: Boolean,
        accessibilityRunning: Boolean,
        appOpsMode: Int = APP_OPS_MODE_ALLOWED,
        developerOptions: Boolean = false,
        usbDebugging: Boolean = false,
        wirelessDebugging: Boolean = false,
    ): SetupSnapshot = SetupSnapshot(
        accessibility = triState(accessibilityEnabled, accessibilityRunning),
        developerOptions = developerOptions,
        usbDebugging = usbDebugging,
        wirelessDebugging = wirelessDebugging,
        restricted = restrictedSetting(sdkInt, appOpsMode),
    )

    /** 只有真的变了才推送；第一次（previous == null）一定推。 */
    fun changed(previous: SetupSnapshot?, current: SetupSnapshot): Boolean =
        previous == null || previous != current

    /** 引导页下一步该干什么（顺序即严重度）。 */
    enum class NextStep { NONE, ACCESSIBILITY, DEVELOPER_OPTIONS, USB_DEBUGGING, WIRELESS_DEBUGGING }

    fun nextStep(current: SetupSnapshot): NextStep = when {
        current.accessibility != AccessibilityTriState.ON -> NextStep.ACCESSIBILITY
        !current.developerOptions -> NextStep.DEVELOPER_OPTIONS
        !current.usbDebugging -> NextStep.USB_DEBUGGING
        !current.wirelessDebugging -> NextStep.WIRELESS_DEBUGGING
        else -> NextStep.NONE
    }
}
