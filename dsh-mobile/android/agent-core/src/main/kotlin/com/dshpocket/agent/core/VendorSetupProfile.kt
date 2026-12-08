package com.dshpocket.agent.core

import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * R27.14 第一层：厂商适配表（四张表，缺一张都用不了）。
 *
 *  表 1 · 厂商族      —— 按 manufacturer 认，认不出看 brand，再看 product（官方模拟器）
 *  表 2 · 系统皮肤    —— 只对认出的那一族读属性，Build.DISPLAY 兜底
 *  表 3 · 开发者选项走法 —— 起点 / 中间页 / 目标 / 动作 / 无线调试布局
 *  表 4 · 调试授权失败提示
 *
 * 这里只有数据和判定，没有一行 Android 框架调用 —— 整张表都能在 JVM 单测里跑。
 */

/** 表 1 · 厂商族。 */
enum class VendorFamily { GOOGLE, XIAOMI, OPLUS, VIVO, HONOR, HUAWEI, SAMSUNG, GENERIC }

/** 表 2 · 系统皮肤。 */
enum class SystemSkin {
    HYPEROS, MIUI, REALME_UI, OXYGEN_OS, COLOR_OS, MAGIC_OS, ORIGIN_OS, ONE_UI, HARMONY_OS, EMUI, AOSP,
}

data class VendorDeviceProfile(
    val family: VendorFamily,
    val skin: SystemSkin,
    val androidMajor: Int,
    val skinMajor: Int,
    /** 读到的原始版本串（读不到时是 Build.DISPLAY） */
    val skinVersionRaw: String,
)

/** 表 3 · 起点页。 */
enum class RouteStart { ABOUT_PHONE, DEVELOPER_OPTIONS }

/** 表 3 · 到了目标行之后做什么。 */
enum class RouteAction { TAP_VERSION, ENABLE_SWITCH }

/** 表 3 · 无线调试总开关在哪。 */
enum class WirelessLayout {
    /** 「无线调试」条目里就是总开关 */
    STANDARD,

    /** 进「无线调试」详情页才看得到开关 */
    DETAILS_SWITCH,

    /** 开关在开发者选项页自己身上 */
    DEVELOPER_OPTIONS_SWITCH,
}

/** 表 3 · 一条走法。 */
data class DeveloperOptionsRoute(
    val start: RouteStart,
    /** 中间页（软件信息 / 版本信息）；没有就是 null */
    val intermediateLabel: String?,
    /** 目标行的文字候选 */
    val targetLabels: List<String>,
    val action: RouteAction,
    /** 无线调试布局；null = 这台机器全手动 */
    val wirelessLayout: WirelessLayout?,
    /** 连点上限 */
    val maxTaps: Int,
)

/** 表 4 · 调试授权失败提示。 */
enum class AuthFailureHint {
    /** Oplus 系：开发者选项里的「禁止权限监控」 */
    OPLUS_PERMISSION_MONITOR,

    /** 小米系：开发者选项里的「USB 调试（安全设置）」 */
    XIAOMI_SECURE_USB_DEBUGGING,

    /** 其他：通用提示 */
    GENERIC,
}

/** 读厂商属性；返回 null 表示读不到。 */
fun interface SystemPropertyReader {
    fun read(name: String): String?
}

/**
 * 用 `/system/bin/getprop` 读属性。
 *
 * - 500ms 超时；**必须后台线程**，调用方永远不会被卡住；
 * - 读不到（没有这个可执行文件 / 超时 / 抛异常）一律返回 null，不猜。
 */
class GetpropPropertyReader(private val timeoutMs: Long = DEFAULT_TIMEOUT_MS) : SystemPropertyReader {
    override fun read(name: String): String? {
        val executor = Executors.newSingleThreadExecutor()
        return try {
            val future = executor.submit<String?> { readOnce(name) }
            try {
                future.get(timeoutMs, TimeUnit.MILLISECONDS)?.trim()?.takeIf { it.isNotEmpty() }
            } catch (timeout: TimeoutException) {
                future.cancel(true)
                null
            } catch (failure: Exception) {
                null
            }
        } finally {
            executor.shutdownNow()
        }
    }

    private fun readOnce(name: String): String? =
        ProcessBuilder(GETPROP_PATH, name).redirectErrorStream(true).start().let { process ->
            try {
                val output = process.inputStream.bufferedReader().use { it.readText() }
                process.waitFor()
                output
            } finally {
                process.destroy()
            }
        }

    companion object {
        const val GETPROP_PATH = "/system/bin/getprop"
        const val DEFAULT_TIMEOUT_MS = 500L
    }
}

object VendorSetupProfile {

    /** 默认连点上限 */
    const val DEFAULT_MAX_TAPS = 9

    /** AOSP 覆写连点上限 */
    const val AOSP_MAX_TAPS = 7

    /** 大版本提取正则：^(?:V|OS)?\s*([0-9]{1,2})(?:$|[.\s_-]) */
    val SKIN_MAJOR = Regex("^(?:V|OS)?\\s*([0-9]{1,2})(?:$|[.\\s_-])")

    // ── 表 1 · 厂商族 ──────────────────────────────────────────

    fun family(manufacturer: String, brand: String, product: String): VendorFamily {
        val maker = manufacturer.lowercase()
        val brandLower = brand.lowercase()
        val productLower = product.lowercase()
        fun anyOf(vararg needles: String) = needles.any { maker.contains(it) || brandLower.contains(it) }
        return when {
            // 官方模拟器：product 以 sdk_gphone / sdk_phone 开头也算 Google
            productLower.startsWith("sdk_gphone") || productLower.startsWith("sdk_phone") -> VendorFamily.GOOGLE
            anyOf("google") -> VendorFamily.GOOGLE
            anyOf("xiaomi", "redmi", "poco") -> VendorFamily.XIAOMI
            anyOf("oppo", "oneplus", "realme") -> VendorFamily.OPLUS
            anyOf("vivo", "iqoo") -> VendorFamily.VIVO
            anyOf("honor") -> VendorFamily.HONOR
            anyOf("huawei") -> VendorFamily.HUAWEI
            anyOf("samsung") -> VendorFamily.SAMSUNG
            else -> VendorFamily.GENERIC
        }
    }

    // ── 表 2 · 系统皮肤 + 大版本 ────────────────────────────────

    /** 只对认出的那一族读属性；读不到就走 AOSP。 */
    fun skin(family: VendorFamily, property: SystemPropertyReader): SystemSkin {
        fun prop(vararg names: String): String? = names.firstNotNullOfOrNull { property.read(it) }
        return when (family) {
            VendorFamily.XIAOMI -> when {
                prop("ro.mi.os.version.name") != null -> SystemSkin.HYPEROS
                prop("ro.miui.ui.version.name") != null -> SystemSkin.MIUI
                else -> SystemSkin.AOSP
            }
            VendorFamily.OPLUS -> when {
                prop("ro.build.version.realmeui") != null -> SystemSkin.REALME_UI
                prop("ro.oxygen.version") != null -> SystemSkin.OXYGEN_OS
                prop(
                    "ro.build.version.oplusrom.display",
                    "ro.product.version",
                    "ro.build.version.oplusrom",
                    "ro.build.version.opporom",
                ) != null -> SystemSkin.COLOR_OS
                else -> SystemSkin.AOSP
            }
            VendorFamily.HONOR -> when {
                prop(
                    "ro.honor.version.magic",
                    "ro.build.version.magic",
                    "ro.build.magic.version",
                    "ro.build.version.magicos",
                ) != null -> SystemSkin.MAGIC_OS
                else -> SystemSkin.AOSP
            }
            VendorFamily.VIVO -> when {
                prop("ro.vivo.os.build.display.id") != null -> SystemSkin.ORIGIN_OS
                else -> SystemSkin.AOSP
            }
            VendorFamily.SAMSUNG -> when {
                prop("ro.build.version.oneui") != null -> SystemSkin.ONE_UI
                else -> SystemSkin.AOSP
            }
            VendorFamily.HUAWEI -> when {
                prop("hw_sc.build.platform.version") != null -> SystemSkin.HARMONY_OS
                prop("ro.build.version.emui") != null -> SystemSkin.EMUI
                else -> SystemSkin.AOSP
            }
            VendorFamily.GOOGLE, VendorFamily.GENERIC -> SystemSkin.AOSP
        }
    }

    /** 该皮肤读版本串用的属性名（按表 2 的顺序）。 */
    fun skinVersionProperties(family: VendorFamily, skin: SystemSkin): List<String> = when (skin) {
        SystemSkin.HYPEROS -> listOf("ro.mi.os.version.name")
        SystemSkin.MIUI -> listOf("ro.miui.ui.version.name")
        SystemSkin.REALME_UI -> listOf("ro.build.version.realmeui")
        SystemSkin.OXYGEN_OS -> listOf("ro.oxygen.version")
        SystemSkin.COLOR_OS -> listOf(
            "ro.build.version.oplusrom.display",
            "ro.product.version",
            "ro.build.version.oplusrom",
            "ro.build.version.opporom",
        )
        SystemSkin.MAGIC_OS -> listOf(
            "ro.honor.version.magic",
            "ro.build.version.magic",
            "ro.build.magic.version",
            "ro.build.version.magicos",
        )
        SystemSkin.ORIGIN_OS -> listOf("ro.vivo.os.build.display.id")
        SystemSkin.ONE_UI -> listOf("ro.build.version.oneui")
        SystemSkin.HARMONY_OS -> listOf("hw_sc.build.platform.version")
        SystemSkin.EMUI -> listOf("ro.build.version.emui")
        SystemSkin.AOSP -> emptyList()
    }

    /**
     * 大版本提取。
     * - One UI 的值形如 60101，大版本 = code / 10000；
     * - OriginOS 字符串含「OriginOS Ocean」时大版本直接算 2；
     * - 其余走正则。
     */
    fun skinMajor(skin: SystemSkin, raw: String?): Int {
        if (raw.isNullOrBlank()) return 0
        if (skin == SystemSkin.ONE_UI) {
            val code = raw.filter { it.isDigit() }.toIntOrNull() ?: return 0
            return code / 10_000
        }
        if (skin == SystemSkin.ORIGIN_OS && raw.contains("OriginOS Ocean", ignoreCase = true)) return 2
        val match = SKIN_MAJOR.find(raw.trim()) ?: return 0
        return match.groupValues[1].toIntOrNull() ?: 0
    }

    /** 完整识别：厂商族 + 皮肤 + 大版本。Build.DISPLAY 兜底。 */
    fun resolve(
        manufacturer: String,
        brand: String,
        product: String,
        display: String,
        property: SystemPropertyReader,
        androidMajor: Int,
    ): VendorDeviceProfile {
        val family = family(manufacturer, brand, product)
        val skin = skin(family, property)
        val raw = skinVersionProperties(family, skin)
            .firstNotNullOfOrNull { property.read(it) }
            ?: display
        return VendorDeviceProfile(family, skin, androidMajor, skinMajor(skin, raw), raw)
    }

    // ── 表 3 · 开发者选项走法 ──────────────────────────────────

    /**
     * 不在核对过的大版本区间一律返回 null 走手动 —— 这是不点错的关键。
     * 认不出的厂商族（[VendorFamily.GENERIC]）同样返回 null：没有核对过的走法就不代点。
     * Google / 华为的「关于手机 → 版本号」连点在各版本一致，不按大版本设区间。
     */
    fun developerOptions(profile: VendorDeviceProfile): DeveloperOptionsRoute? {
        val major = profile.skinMajor
        return when (profile.family) {
            // Google / Huawei：关于手机 → 版本号，连点 7 次，Standard
            VendorFamily.GOOGLE, VendorFamily.HUAWEI -> DeveloperOptionsRoute(
                start = RouteStart.ABOUT_PHONE,
                intermediateLabel = null,
                targetLabels = listOf("版本号", "Build number"),
                action = RouteAction.TAP_VERSION,
                wirelessLayout = WirelessLayout.STANDARD,
                maxTaps = AOSP_MAX_TAPS,
            )

            // 认不出的厂商没有核对过的走法：一律 null 走手动，不猜。
            VendorFamily.GENERIC -> null

            VendorFamily.SAMSUNG -> if (major <= 0) {
                null
            } else {
                DeveloperOptionsRoute(
                    start = RouteStart.ABOUT_PHONE,
                    intermediateLabel = "软件信息",
                    targetLabels = listOf("版本号", "Build number"),
                    action = RouteAction.TAP_VERSION,
                    wirelessLayout = WirelessLayout.DETAILS_SWITCH,
                    maxTaps = DEFAULT_MAX_TAPS,
                )
            }

            VendorFamily.XIAOMI -> when (profile.skin) {
                // HyperOS 1–4：关于手机 → OS 版本
                SystemSkin.HYPEROS -> if (major in 1..4) {
                    DeveloperOptionsRoute(
                        start = RouteStart.ABOUT_PHONE,
                        intermediateLabel = null,
                        targetLabels = listOf("OS 版本", "OS version"),
                        action = RouteAction.TAP_VERSION,
                        wirelessLayout = WirelessLayout.DETAILS_SWITCH,
                        maxTaps = DEFAULT_MAX_TAPS,
                    )
                } else {
                    null
                }
                // MIUI 12：DeveloperOptionsSwitch；MIUI 13/14：DetailsSwitch
                SystemSkin.MIUI -> when (major) {
                    12 -> DeveloperOptionsRoute(
                        start = RouteStart.ABOUT_PHONE,
                        intermediateLabel = null,
                        targetLabels = listOf("MIUI 版本", "MIUI version"),
                        action = RouteAction.TAP_VERSION,
                        wirelessLayout = WirelessLayout.DEVELOPER_OPTIONS_SWITCH,
                        maxTaps = DEFAULT_MAX_TAPS,
                    )
                    13, 14 -> DeveloperOptionsRoute(
                        start = RouteStart.ABOUT_PHONE,
                        intermediateLabel = null,
                        targetLabels = listOf("MIUI 版本", "MIUI version"),
                        action = RouteAction.TAP_VERSION,
                        wirelessLayout = WirelessLayout.DETAILS_SWITCH,
                        maxTaps = DEFAULT_MAX_TAPS,
                    )
                    else -> null
                }
                else -> null
            }

            VendorFamily.OPLUS -> when (profile.skin) {
                // ColorOS 11–15 / realme 2–6：DetailsSwitch
                // ColorOS 16/17 / realme 7：DeveloperOptionsSwitch
                SystemSkin.COLOR_OS -> when (major) {
                    in 11..15 -> oplusRoute(WirelessLayout.DETAILS_SWITCH)
                    16, 17 -> oplusRoute(WirelessLayout.DEVELOPER_OPTIONS_SWITCH)
                    else -> null
                }
                SystemSkin.REALME_UI -> when (major) {
                    in 2..6 -> oplusRoute(WirelessLayout.DETAILS_SWITCH)
                    7 -> oplusRoute(WirelessLayout.DEVELOPER_OPTIONS_SWITCH)
                    else -> null
                }
                // OxygenOS：全手动
                else -> null
            }

            VendorFamily.HONOR -> if (profile.skin == SystemSkin.MAGIC_OS && major in 7..11) {
                DeveloperOptionsRoute(
                    start = RouteStart.ABOUT_PHONE,
                    intermediateLabel = null,
                    targetLabels = listOf("版本号", "Build number"),
                    action = RouteAction.TAP_VERSION,
                    wirelessLayout = WirelessLayout.DETAILS_SWITCH,
                    maxTaps = DEFAULT_MAX_TAPS,
                )
            } else {
                null
            }

            // Vivo OriginOS 1–7：不连点版本号，直接开开发者选项总开关
            VendorFamily.VIVO -> if (profile.skin == SystemSkin.ORIGIN_OS && major in 1..7) {
                DeveloperOptionsRoute(
                    start = RouteStart.DEVELOPER_OPTIONS,
                    intermediateLabel = null,
                    targetLabels = listOf("开发者选项", "Developer options"),
                    action = RouteAction.ENABLE_SWITCH,
                    wirelessLayout = WirelessLayout.DETAILS_SWITCH,
                    maxTaps = 1,
                )
            } else {
                null
            }
        }
    }

    private fun oplusRoute(layout: WirelessLayout) = DeveloperOptionsRoute(
        start = RouteStart.ABOUT_PHONE,
        intermediateLabel = "版本信息",
        targetLabels = listOf("版本号", "Build number"),
        action = RouteAction.TAP_VERSION,
        wirelessLayout = layout,
        maxTaps = DEFAULT_MAX_TAPS,
    )

    // ── 表 4 · 调试授权失败提示 ────────────────────────────────

    fun authFailureHint(family: VendorFamily): AuthFailureHint = when (family) {
        VendorFamily.OPLUS -> AuthFailureHint.OPLUS_PERMISSION_MONITOR
        VendorFamily.XIAOMI -> AuthFailureHint.XIAOMI_SECURE_USB_DEBUGGING
        else -> AuthFailureHint.GENERIC
    }
}
