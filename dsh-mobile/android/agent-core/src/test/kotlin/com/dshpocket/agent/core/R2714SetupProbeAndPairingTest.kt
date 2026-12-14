package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** R27.14 检测改推送 / 配对码读取 / 厂商 ROM 字符串 / 高亮跳转。 */
class R2714SetupProbeAndPairingTest {

    // ── B6 检测改推送 ─────────────────────────────────────────

    @Test
    fun accessibilityHasThreeStatesNotTwo() {
        assertEquals(
            SetupStateProbe.AccessibilityTriState.OFF,
            SetupStateProbe.triState(enabled = false, running = false),
        )
        // 系统设置里开着、服务却没在跑
        assertEquals(
            SetupStateProbe.AccessibilityTriState.ENABLED_NOT_RUNNING,
            SetupStateProbe.triState(enabled = true, running = false),
        )
        assertEquals(
            SetupStateProbe.AccessibilityTriState.ON,
            SetupStateProbe.triState(enabled = true, running = true),
        )
    }

    @Test
    fun restrictedSettingOnlyAppliesFromAndroid13() {
        assertEquals(
            SetupStateProbe.RestrictedSetting.NOT_APPLICABLE,
            SetupStateProbe.restrictedSetting(sdkInt = 31, appOpsMode = 1),
        )
        assertEquals(
            SetupStateProbe.RestrictedSetting.RESTRICTED,
            SetupStateProbe.restrictedSetting(sdkInt = 34, appOpsMode = 1),
        )
        assertEquals(
            SetupStateProbe.RestrictedSetting.ALLOWED,
            SetupStateProbe.restrictedSetting(sdkInt = 34, appOpsMode = SetupStateProbe.APP_OPS_MODE_ALLOWED),
        )
    }

    @Test
    fun observerWatchesTheFourSettingsKeys() {
        val keys = SetupStateProbe.OBSERVED_KEYS.map { "${it.namespace}:${it.key}" }
        assertEquals(4, keys.size)
        assertTrue(keys.contains("secure:enabled_accessibility_services"))
        assertTrue(keys.contains("global:development_settings_enabled"))
        assertTrue(keys.contains("global:adb_wifi_enabled"))
        assertTrue(keys.contains("global:adb_enabled"))
    }

    @Test
    fun onlyRealChangesArePushed() {
        val first = SetupStateProbe.snapshot(34, accessibilityEnabled = true, accessibilityRunning = true)
        assertTrue(SetupStateProbe.changed(null, first))
        assertFalse(SetupStateProbe.changed(first, first))
        val second = first.copy(wirelessDebugging = true)
        assertTrue(SetupStateProbe.changed(first, second))
    }

    @Test
    fun nextStepFollowsSeverityOrder() {
        val allOff = SetupStateProbe.snapshot(34, accessibilityEnabled = false, accessibilityRunning = false)
        assertEquals(SetupStateProbe.NextStep.ACCESSIBILITY, SetupStateProbe.nextStep(allOff))

        val accessibilityOnly = allOff.copy(accessibility = SetupStateProbe.AccessibilityTriState.ON)
        assertEquals(SetupStateProbe.NextStep.DEVELOPER_OPTIONS, SetupStateProbe.nextStep(accessibilityOnly))

        val withDeveloper = accessibilityOnly.copy(developerOptions = true)
        assertEquals(SetupStateProbe.NextStep.USB_DEBUGGING, SetupStateProbe.nextStep(withDeveloper))

        val withUsb = withDeveloper.copy(usbDebugging = true)
        assertEquals(SetupStateProbe.NextStep.WIRELESS_DEBUGGING, SetupStateProbe.nextStep(withUsb))

        val ready = withUsb.copy(wirelessDebugging = true)
        assertEquals(SetupStateProbe.NextStep.NONE, SetupStateProbe.nextStep(ready))
    }

    // ── B9 配对码 ─────────────────────────────────────────────

    @Test
    fun pairingCodeIsSixDigitsAndAmbiguityMeansUnread() {
        assertEquals("123456", PairingCode.readCode("配对码 123456"))
        assertNull(PairingCode.readCode("配对码 123456 654321"))
        assertNull(PairingCode.readCode("没有配对码"))
        assertNull(PairingCode.readCode(null))
        // 5 位端口不是配对码
        assertNull(PairingCode.readCode("192.168.1.10:55555"))
        assertTrue(PairingCode.isValid("123456"))
        assertFalse(PairingCode.isValid("12345"))
        assertFalse(PairingCode.isValid("12345a"))
    }

    @Test
    fun addressAndPortAreReadFromTheSameScreen() {
        val address = PairingCode.readAddress("IP 地址 192.168.1.10:55555")
        assertEquals("192.168.1.10:55555", address)
        assertEquals(55555, PairingCode.portOf(address))
        assertNull(PairingCode.readAddress("192.168.1.10:55555 与 192.168.1.11:55556"))
        assertNull(PairingCode.readAddress("没有地址"))
    }

    // ── B5 厂商 ROM 字符串 ────────────────────────────────────

    @Test
    fun romStringsPreferTheVendorResourceThenFallBack() {
        val lookup = VendorRomStrings.RomResourceLookup { name ->
            when (name) {
                "os_version" -> "OS 版本"
                else -> null
            }
        }
        assertEquals(
            "OS 版本",
            VendorRomStrings.resolveLabel(
                lookup,
                SystemSkin.HYPEROS,
                VendorRomStrings.RomStringKey.BUILD_NUMBER,
                listOf("版本号"),
            ),
        )
        // 厂商删改资源名时靠内置译名兜底
        assertEquals(
            "版本号",
            VendorRomStrings.resolveLabel(
                lookup,
                SystemSkin.MIUI,
                VendorRomStrings.RomStringKey.BUILD_NUMBER,
                listOf("版本号"),
            ),
        )
        // 两边都没有 → 不代点
        assertNull(
            VendorRomStrings.resolveLabel(
                VendorRomStrings.RomResourceLookup { null },
                SystemSkin.AOSP,
                VendorRomStrings.RomStringKey.BUILD_NUMBER,
                emptyList(),
            ),
        )
        assertTrue(
            VendorRomStrings.candidates(SystemSkin.AOSP, VendorRomStrings.RomStringKey.USB_DEBUGGING)
                .contains("enable_adb"),
        )
        assertTrue(
            VendorRomStrings.candidates(SystemSkin.AOSP, VendorRomStrings.RomStringKey.WIRELESS_DEBUGGING)
                .contains("wireless_debugging_main_switch_title"),
        )
        assertTrue(
            VendorRomStrings.candidates(SystemSkin.AOSP, VendorRomStrings.RomStringKey.PAIRING_CODE)
                .contains("adb_pair_method_code_title"),
        )
    }

    // ── B4 高亮跳转 ───────────────────────────────────────────

    @Test
    fun pairingSettingsTargetsRespectDeveloperOptionsAndVendorEntry() {
        assertEquals(SettingsIntentPlan.SettingsTarget.ABOUT_PHONE, SettingsIntentPlan.pairingSettingsTarget(false, false))
        assertEquals(SettingsIntentPlan.SettingsTarget.DEVELOPER_OPTIONS, SettingsIntentPlan.pairingSettingsTarget(false, true))
        assertEquals(SettingsIntentPlan.SettingsTarget.WIRELESS_DEBUGGING, SettingsIntentPlan.pairingSettingsTarget(true, false))
        assertEquals(SettingsIntentPlan.SettingsTarget.WIRELESS_DEBUGGING, SettingsIntentPlan.pairingSettingsTarget(true, true))
    }

    @Test
    fun highlightedJumpCarriesTheUndocumentedExtras() {
        val usb = SettingsIntentPlan.plan(SettingsIntentPlan.SettingsTarget.USB_DEBUGGING, "com.dshpocket")
        assertEquals(SettingsIntentPlan.KEY_USB_DEBUGGING, usb.highlightKey)
        assertEquals(SettingsIntentPlan.ACTION_DEVELOPMENT, usb.action)
        assertEquals(SettingsIntentPlan.ACTION_SETTINGS, usb.fallbackAction)
        assertEquals(":settings:fragment_args_key", SettingsIntentPlan.EXTRA_FRAGMENT_ARGS_KEY)
        assertEquals(":settings:show_fragment_args", SettingsIntentPlan.EXTRA_SHOW_FRAGMENT_ARGS)

        val wireless = SettingsIntentPlan.plan(SettingsIntentPlan.SettingsTarget.WIRELESS_DEBUGGING, "com.dshpocket")
        assertEquals(SettingsIntentPlan.KEY_WIRELESS_DEBUGGING, wireless.highlightKey)

        val about = SettingsIntentPlan.plan(SettingsIntentPlan.SettingsTarget.ABOUT_PHONE, "com.dshpocket")
        assertEquals(SettingsIntentPlan.ACTION_DEVICE_INFO, about.action)
        assertNull(about.highlightKey)

        val appInfo = SettingsIntentPlan.plan(SettingsIntentPlan.SettingsTarget.APP_INFO, "com.dshpocket")
        assertEquals("package:com.dshpocket", appInfo.dataUri)

        // 无障碍页没有更浅的一层，所以没有兜底
        assertFalse(SettingsIntentPlan.hasFallback(SettingsIntentPlan.SettingsTarget.ACCESSIBILITY))
        assertTrue(SettingsIntentPlan.hasFallback(SettingsIntentPlan.SettingsTarget.WIFI))
        assertNotNull(SettingsIntentPlan.plan(SettingsIntentPlan.SettingsTarget.WIFI, "com.dshpocket"))
    }
}
