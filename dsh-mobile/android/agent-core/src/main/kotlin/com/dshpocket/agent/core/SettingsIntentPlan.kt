package com.dshpocket.agent.core

/**
 * R27.14 高亮跳转（零风险，必做）。
 *
 * `ACTION_APPLICATION_DEVELOPMENT_SETTINGS` 只到开发者选项顶部；加两个**未公开 extra**
 * 就能让系统设置自动滚动并高亮指定行。不认这个参数的手机就停在开发者选项顶部（可接受）。
 *
 * 这里只产出「跳哪一页、带哪个高亮 key、兜底是哪个 action」；
 * 真正的 Intent 由 app 侧构造，并且必须：
 * - **包名钉住**防劫持：`setPackage(settingsPackage)`；
 * - 用 MATCH_SYSTEM_ONLY 或 MATCH_DEFAULT_ONLY 校验解析结果与钉住的包一致，不一致就放弃跳转。
 */
object SettingsIntentPlan {

    /** 未公开 extra：要高亮哪一行 */
    const val EXTRA_FRAGMENT_ARGS_KEY = ":settings:fragment_args_key"

    /** 未公开 extra：把 args 真正交给 fragment */
    const val EXTRA_SHOW_FRAGMENT_ARGS = ":settings:show_fragment_args"

    /** USB 调试行的高亮 key */
    const val KEY_USB_DEBUGGING = "enable_adb"

    /** 无线调试行的高亮 key */
    const val KEY_WIRELESS_DEBUGGING = "toggle_adb_wireless"

    const val ACTION_SETTINGS = "android.settings.SETTINGS"
    const val ACTION_DEVICE_INFO = "android.settings.DEVICE_INFO_SETTINGS"
    const val ACTION_DEVELOPMENT = "android.settings.APPLICATION_DEVELOPMENT_SETTINGS"
    const val ACTION_WIFI = "android.settings.WIFI_SETTINGS"
    const val ACTION_ACCESSIBILITY = "android.settings.ACCESSIBILITY_SETTINGS"
    const val ACTION_APP_DETAILS = "android.settings.APPLICATION_DETAILS_SETTINGS"

    enum class SettingsTarget {
        ABOUT_PHONE,
        DEVELOPER_OPTIONS,
        USB_DEBUGGING,
        WIRELESS_DEBUGGING,
        WIFI,
        ACCESSIBILITY,
        APP_INFO,
    }

    data class IntentPlan(
        val target: SettingsTarget,
        val action: String,
        /** 主 action 解析不到时的兜底；没有兜底就是 null */
        val fallbackAction: String?,
        /** 高亮 key；这一页不需要高亮就是 null */
        val highlightKey: String?,
        /** data Uri（只有应用信息页需要） */
        val dataUri: String? = null,
    )

    fun pairingSettingsTarget(developerOptionsEnabled: Boolean, canEnableInDeveloperOptions: Boolean): SettingsTarget = when {
        developerOptionsEnabled -> SettingsTarget.WIRELESS_DEBUGGING
        canEnableInDeveloperOptions -> SettingsTarget.DEVELOPER_OPTIONS
        else -> SettingsTarget.ABOUT_PHONE
    }

    fun plan(target: SettingsTarget, packageName: String): IntentPlan = when (target) {
        SettingsTarget.ABOUT_PHONE -> IntentPlan(target, ACTION_DEVICE_INFO, ACTION_SETTINGS, null)
        SettingsTarget.DEVELOPER_OPTIONS -> IntentPlan(target, ACTION_DEVELOPMENT, ACTION_SETTINGS, null)
        SettingsTarget.USB_DEBUGGING -> IntentPlan(target, ACTION_DEVELOPMENT, ACTION_SETTINGS, KEY_USB_DEBUGGING)
        SettingsTarget.WIRELESS_DEBUGGING ->
            IntentPlan(target, ACTION_DEVELOPMENT, ACTION_SETTINGS, KEY_WIRELESS_DEBUGGING)
        SettingsTarget.WIFI -> IntentPlan(target, ACTION_WIFI, ACTION_SETTINGS, null)
        SettingsTarget.ACCESSIBILITY -> IntentPlan(target, ACTION_ACCESSIBILITY, null, null)
        SettingsTarget.APP_INFO ->
            IntentPlan(target, ACTION_APP_DETAILS, ACTION_SETTINGS, null, "package:$packageName")
    }

    /** 高亮跳转的每一个都带兜底；只有无障碍页没有兜底（它没有更浅的一层）。 */
    fun hasFallback(target: SettingsTarget): Boolean = plan(target, "pkg").fallbackAction != null
}
