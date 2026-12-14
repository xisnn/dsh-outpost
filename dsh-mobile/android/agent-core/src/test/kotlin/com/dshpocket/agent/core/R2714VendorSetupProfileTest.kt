package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** R27.14 第一层：厂商适配表四张表。 */
class R2714VendorSetupProfileTest {

    private fun props(vararg pairs: Pair<String, String>) = SystemPropertyReader { name ->
        pairs.firstOrNull { it.first == name }?.second
    }

    private fun profile(family: VendorFamily, skin: SystemSkin, major: Int) =
        VendorDeviceProfile(family, skin, 14, major, "raw")

    @Test
    fun familyRecognitionCoversEveryVendor() {
        assertEquals(VendorFamily.GOOGLE, VendorSetupProfile.family("Google", "google", "raven"))
        assertEquals(VendorFamily.XIAOMI, VendorSetupProfile.family("Xiaomi", "Redmi", "ruby"))
        assertEquals(VendorFamily.XIAOMI, VendorSetupProfile.family("Xiaomi", "POCO", "poco"))
        assertEquals(VendorFamily.OPLUS, VendorSetupProfile.family("OPPO", "OPPO", "pizza"))
        assertEquals(VendorFamily.OPLUS, VendorSetupProfile.family("OnePlus", "OnePlus", "lemon"))
        assertEquals(VendorFamily.OPLUS, VendorSetupProfile.family("realme", "realme", "rmx"))
        assertEquals(VendorFamily.VIVO, VendorSetupProfile.family("vivo", "iQOO", "pd"))
        assertEquals(VendorFamily.HONOR, VendorSetupProfile.family("HONOR", "HONOR", "magic"))
        assertEquals(VendorFamily.HUAWEI, VendorSetupProfile.family("HUAWEI", "HUAWEI", "harmony"))
        assertEquals(VendorFamily.SAMSUNG, VendorSetupProfile.family("samsung", "samsung", "dm"))
        assertEquals(VendorFamily.GENERIC, VendorSetupProfile.family("Acme", "Acme", "acme"))
    }

    @Test
    fun officialEmulatorCountsAsGoogle() {
        assertEquals(VendorFamily.GOOGLE, VendorSetupProfile.family("unknown", "unknown", "sdk_gphone64_x86_64"))
        assertEquals(VendorFamily.GOOGLE, VendorSetupProfile.family("unknown", "unknown", "sdk_phone_x86"))
    }

    @Test
    fun skinReadsOnlyTheRecognizedFamilyProperties() {
        assertEquals(
            SystemSkin.HYPEROS,
            VendorSetupProfile.skin(VendorFamily.XIAOMI, props("ro.mi.os.version.name" to "OS1.0")),
        )
        assertEquals(
            SystemSkin.MIUI,
            VendorSetupProfile.skin(VendorFamily.XIAOMI, props("ro.miui.ui.version.name" to "V14")),
        )
        assertEquals(
            SystemSkin.COLOR_OS,
            VendorSetupProfile.skin(VendorFamily.OPLUS, props("ro.build.version.opporom" to "V11")),
        )
        assertEquals(
            SystemSkin.REALME_UI,
            VendorSetupProfile.skin(VendorFamily.OPLUS, props("ro.build.version.realmeui" to "V5")),
        )
        assertEquals(
            SystemSkin.OXYGEN_OS,
            VendorSetupProfile.skin(VendorFamily.OPLUS, props("ro.oxygen.version" to "13")),
        )
        assertEquals(
            SystemSkin.MAGIC_OS,
            VendorSetupProfile.skin(VendorFamily.HONOR, props("ro.build.version.magic" to "MagicOS 8.0")),
        )
        assertEquals(
            SystemSkin.ORIGIN_OS,
            VendorSetupProfile.skin(VendorFamily.VIVO, props("ro.vivo.os.build.display.id" to "OriginOS 5")),
        )
        assertEquals(
            SystemSkin.ONE_UI,
            VendorSetupProfile.skin(VendorFamily.SAMSUNG, props("ro.build.version.oneui" to "60101")),
        )
        assertEquals(
            SystemSkin.HARMONY_OS,
            VendorSetupProfile.skin(VendorFamily.HUAWEI, props("hw_sc.build.platform.version" to "4.2")),
        )
        assertEquals(
            SystemSkin.EMUI,
            VendorSetupProfile.skin(VendorFamily.HUAWEI, props("ro.build.version.emui" to "EmotionUI 12")),
        )
        // 认不出的族不读任何属性
        assertEquals(SystemSkin.AOSP, VendorSetupProfile.skin(VendorFamily.GENERIC, props()))
    }

    @Test
    fun skinMajorExtraction() {
        assertEquals(14, VendorSetupProfile.skinMajor(SystemSkin.MIUI, "V14"))
        assertEquals(13, VendorSetupProfile.skinMajor(SystemSkin.COLOR_OS, "V13.1"))
        // HyperOS 的属性值形如 OS1.0.4，大版本就是 1
        assertEquals(1, VendorSetupProfile.skinMajor(SystemSkin.HYPEROS, "OS1.0.4"))
        assertEquals(2, VendorSetupProfile.skinMajor(SystemSkin.HYPEROS, "OS2.0"))
        // One UI 的值形如 60101，大版本 = code / 10000
        assertEquals(6, VendorSetupProfile.skinMajor(SystemSkin.ONE_UI, "60101"))
        // OriginOS Ocean 直接算 2
        assertEquals(2, VendorSetupProfile.skinMajor(SystemSkin.ORIGIN_OS, "OriginOS Ocean 3.0"))
        assertEquals(0, VendorSetupProfile.skinMajor(SystemSkin.MIUI, null))
        assertEquals(0, VendorSetupProfile.skinMajor(SystemSkin.MIUI, "unknown"))
    }

    @Test
    fun routesInsideVerifiedRanges() {
        val hyper = VendorSetupProfile.developerOptions(profile(VendorFamily.XIAOMI, SystemSkin.HYPEROS, 2))
        assertNotNull(hyper)
        assertEquals(RouteStart.ABOUT_PHONE, hyper!!.start)
        assertTrue(hyper.targetLabels.contains("OS 版本"))
        assertEquals(WirelessLayout.DETAILS_SWITCH, hyper.wirelessLayout)

        val samsung = VendorSetupProfile.developerOptions(profile(VendorFamily.SAMSUNG, SystemSkin.ONE_UI, 6))
        assertEquals("软件信息", samsung!!.intermediateLabel)

        val oplus = VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.COLOR_OS, 13))
        assertEquals("版本信息", oplus!!.intermediateLabel)
        assertEquals(WirelessLayout.DETAILS_SWITCH, oplus.wirelessLayout)

        val honor = VendorSetupProfile.developerOptions(profile(VendorFamily.HONOR, SystemSkin.MAGIC_OS, 9))
        assertNotNull(honor)
        assertEquals(WirelessLayout.DETAILS_SWITCH, honor!!.wirelessLayout)

        // OriginOS：不连点版本号，直接开开发者选项总开关
        val vivo = VendorSetupProfile.developerOptions(profile(VendorFamily.VIVO, SystemSkin.ORIGIN_OS, 5))
        assertEquals(RouteStart.DEVELOPER_OPTIONS, vivo!!.start)
        assertEquals(RouteAction.ENABLE_SWITCH, vivo.action)
    }

    @Test
    fun rangesOutsideVerifiedListReturnNull() {
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.XIAOMI, SystemSkin.HYPEROS, 5)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.XIAOMI, SystemSkin.MIUI, 11)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.XIAOMI, SystemSkin.MIUI, 15)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.COLOR_OS, 10)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.COLOR_OS, 18)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.REALME_UI, 1)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.REALME_UI, 8)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.HONOR, SystemSkin.MAGIC_OS, 12)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.VIVO, SystemSkin.ORIGIN_OS, 8)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.SAMSUNG, SystemSkin.ONE_UI, 0)))
        // OxygenOS 全手动
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.OXYGEN_OS, 13)))
        // 认不出的厂商族同样 null：没有核对过的走法就不代点（复审补）
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.GENERIC, SystemSkin.AOSP, 0)))
        assertNull(VendorSetupProfile.developerOptions(profile(VendorFamily.GENERIC, SystemSkin.AOSP, 14)))
    }

    @Test
    fun tapLimitsAreNineWithAospOverrideSeven() {
        assertEquals(
            VendorSetupProfile.AOSP_MAX_TAPS,
            VendorSetupProfile.developerOptions(profile(VendorFamily.GOOGLE, SystemSkin.AOSP, 0))!!.maxTaps,
        )
        assertEquals(
            VendorSetupProfile.AOSP_MAX_TAPS,
            VendorSetupProfile.developerOptions(profile(VendorFamily.HUAWEI, SystemSkin.EMUI, 12))!!.maxTaps,
        )
        assertEquals(
            VendorSetupProfile.DEFAULT_MAX_TAPS,
            VendorSetupProfile.developerOptions(profile(VendorFamily.XIAOMI, SystemSkin.MIUI, 13))!!.maxTaps,
        )
        assertEquals(
            VendorSetupProfile.DEFAULT_MAX_TAPS,
            VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.COLOR_OS, 12))!!.maxTaps,
        )
    }

    @Test
    fun wirelessLayoutDependsOnSkinMajor() {
        assertEquals(
            WirelessLayout.DEVELOPER_OPTIONS_SWITCH,
            VendorSetupProfile.developerOptions(profile(VendorFamily.XIAOMI, SystemSkin.MIUI, 12))!!.wirelessLayout,
        )
        assertEquals(
            WirelessLayout.DETAILS_SWITCH,
            VendorSetupProfile.developerOptions(profile(VendorFamily.XIAOMI, SystemSkin.MIUI, 14))!!.wirelessLayout,
        )
        assertEquals(
            WirelessLayout.DEVELOPER_OPTIONS_SWITCH,
            VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.COLOR_OS, 16))!!.wirelessLayout,
        )
        assertEquals(
            WirelessLayout.DETAILS_SWITCH,
            VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.COLOR_OS, 15))!!.wirelessLayout,
        )
        assertEquals(
            WirelessLayout.DEVELOPER_OPTIONS_SWITCH,
            VendorSetupProfile.developerOptions(profile(VendorFamily.OPLUS, SystemSkin.REALME_UI, 7))!!.wirelessLayout,
        )
        assertEquals(
            WirelessLayout.STANDARD,
            VendorSetupProfile.developerOptions(profile(VendorFamily.GOOGLE, SystemSkin.AOSP, 0))!!.wirelessLayout,
        )
    }

    @Test
    fun authFailureHintTable() {
        assertEquals(
            AuthFailureHint.OPLUS_PERMISSION_MONITOR,
            VendorSetupProfile.authFailureHint(VendorFamily.OPLUS),
        )
        assertEquals(
            AuthFailureHint.XIAOMI_SECURE_USB_DEBUGGING,
            VendorSetupProfile.authFailureHint(VendorFamily.XIAOMI),
        )
        assertEquals(AuthFailureHint.GENERIC, VendorSetupProfile.authFailureHint(VendorFamily.SAMSUNG))
        assertEquals(AuthFailureHint.GENERIC, VendorSetupProfile.authFailureHint(VendorFamily.GENERIC))
    }

    @Test
    fun resolveFallsBackToBuildDisplay() {
        val resolved = VendorSetupProfile.resolve(
            manufacturer = "Xiaomi",
            brand = "Xiaomi",
            product = "ruby",
            display = "V14.0.1.0",
            property = props("ro.miui.ui.version.name" to "V14"),
            androidMajor = 14,
        )
        assertEquals(VendorFamily.XIAOMI, resolved.family)
        assertEquals(SystemSkin.MIUI, resolved.skin)
        assertEquals(14, resolved.skinMajor)

        val fallback = VendorSetupProfile.resolve(
            manufacturer = "Acme",
            brand = "Acme",
            product = "acme",
            display = "V12",
            property = props(),
            androidMajor = 14,
        )
        assertEquals(VendorFamily.GENERIC, fallback.family)
        assertEquals(SystemSkin.AOSP, fallback.skin)
        assertEquals(12, fallback.skinMajor)
    }
}
