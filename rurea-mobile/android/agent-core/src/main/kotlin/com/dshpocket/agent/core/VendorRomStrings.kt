package com.dshpocket.agent.core

/**
 * R27.14 读厂商 ROM 的字符串资源（多语言适配关键）。
 *
 * 不要只内置常见译名，还要从系统设置 App 的 Resources 里按资源名取**当前系统语言**的原文：
 *
 *     resources.getIdentifier(name, "string", settingsPackage)
 *
 * 要取的资源名见 [RomStringKey]；厂商删改资源名时靠内置译名兜底。
 * 真正的 getIdentifier / getString 在 app 侧，通过 [RomResourceLookup] 注入，所以这里能单测。
 */
object VendorRomStrings {

    enum class RomStringKey {
        /** development_settings_title */
        DEVELOPER_OPTIONS_TITLE,

        /** enable_adb */
        USB_DEBUGGING,

        /** adb_wireless_settings / wireless_debugging_main_switch_title */
        WIRELESS_DEBUGGING,

        /** adb_pair_method_code_title */
        PAIRING_CODE,

        /** build_number */
        BUILD_NUMBER,

        /** about_settings / my_device_info / device_info_settings */
        ABOUT_PHONE,
    }

    /** 读一个资源名对应的字符串；读不到返回 null。 */
    fun interface RomResourceLookup {
        fun string(resourceName: String): String?
    }

    /** 每个 key 的资源名候选（通用 + 厂商变体），按尝试顺序。 */
    private val CANDIDATES: Map<RomStringKey, List<String>> = mapOf(
        RomStringKey.DEVELOPER_OPTIONS_TITLE to listOf("development_settings_title"),
        RomStringKey.USB_DEBUGGING to listOf("enable_adb", "usb_debugging"),
        RomStringKey.WIRELESS_DEBUGGING to listOf(
            "adb_wireless_settings",
            "wireless_debugging_main_switch_title",
        ),
        RomStringKey.PAIRING_CODE to listOf("adb_pair_method_code_title"),
        RomStringKey.BUILD_NUMBER to listOf("build_number", "version_number"),
        RomStringKey.ABOUT_PHONE to listOf("about_settings", "my_device_info", "device_info_settings"),
    )

    /** 厂商变体：小米 / Oplus / vivo / 荣耀 / 三星 / 华为 各自可能改过的名字。 */
    private val VENDOR_EXTRA: Map<SystemSkin, Map<RomStringKey, List<String>>> = mapOf(
        SystemSkin.MIUI to mapOf(
            RomStringKey.BUILD_NUMBER to listOf("miui_version"),
            RomStringKey.ABOUT_PHONE to listOf("my_device_info"),
        ),
        SystemSkin.HYPEROS to mapOf(
            RomStringKey.BUILD_NUMBER to listOf("os_version", "hyperos_version"),
        ),
        SystemSkin.COLOR_OS to mapOf(
            RomStringKey.BUILD_NUMBER to listOf("oppo_version"),
            RomStringKey.ABOUT_PHONE to listOf("device_info_settings"),
        ),
        SystemSkin.REALME_UI to mapOf(
            RomStringKey.BUILD_NUMBER to listOf("realme_version"),
        ),
        SystemSkin.ORIGIN_OS to mapOf(
            RomStringKey.BUILD_NUMBER to listOf("vivo_version"),
        ),
        SystemSkin.MAGIC_OS to mapOf(
            RomStringKey.BUILD_NUMBER to listOf("magic_version"),
        ),
        SystemSkin.ONE_UI to mapOf(
            RomStringKey.ABOUT_PHONE to listOf("about_settings", "software_info"),
        ),
        SystemSkin.EMUI to mapOf(
            RomStringKey.BUILD_NUMBER to listOf("emui_version"),
        ),
        SystemSkin.HARMONY_OS to mapOf(
            RomStringKey.BUILD_NUMBER to listOf("harmony_version"),
        ),
    )

    /** 这一种皮肤下，这个 key 先试哪些资源名（厂商变体在前，通用在后）。 */
    fun candidates(skin: SystemSkin, key: RomStringKey): List<String> {
        val vendor = VENDOR_EXTRA[skin]?.get(key).orEmpty()
        return (vendor + CANDIDATES.getValue(key)).distinct()
    }

    /**
     * 先读厂商自己的字符串资源，读不到再退回内置译名。
     * 返回 null 表示两边都没有 —— 调用方必须把它当成「这一步不代点」。
     */
    fun resolveLabel(
        lookup: RomResourceLookup,
        skin: SystemSkin,
        key: RomStringKey,
        fallbacks: List<String>,
    ): String? {
        for (name in candidates(skin, key)) {
            val value = lookup.string(name)?.trim()
            if (!value.isNullOrEmpty()) return value
        }
        return fallbacks.firstOrNull()
    }
}
