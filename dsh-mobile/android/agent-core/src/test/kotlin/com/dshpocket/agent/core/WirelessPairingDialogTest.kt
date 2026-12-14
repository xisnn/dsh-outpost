package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WirelessPairingDialogTest {
    private val settings = "com.android.settings"

    @Test fun preservesLeadingZerosAndOnlyUsesPairingDialogPort() {
        val fields = WirelessPairingDialog.read(settings, listOf("Wi-Fi 配对码", "012345", "IP 地址和端口", "192.168.1.3:37812"))!!
        assertEquals("012345", fields.code)
        assertEquals(37812, fields.port)
        assertNull(WirelessPairingDialog.read(settings, listOf("Wi-Fi pairing code: 654321", "10.0.0.1:65536"))!!.port)
    }

    @Test fun readsRealHyperOsWirelessPairingDialogAndResourceIds() {
        val hyperOsLines = listOf("与设备配对", "WLAN 配对码", "532216", "IP 地址和端口", "172.27.63.29:37223", "取消")
        val byLabel = WirelessPairingDialog.read(settings, hyperOsLines)!!
        assertEquals("532216", byLabel.code)
        assertEquals(37223, byLabel.port)

        val byIds = WirelessPairingDialog.read(
            packageName = settings,
            lines = listOf("与设备配对", "取消"),
            codeById = "048291",
            endpointById = "172.27.63.29:41873",
        )!!
        assertEquals("048291", byIds.code)
        assertEquals(41873, byIds.port)

        assertNull(WirelessPairingDialog.read("com.evil.app", emptyList(), codeById = "048291", endpointById = "127.0.0.1:41873"))
    }

    @Test fun rejectsWrongPackageUnrelatedNumbersAndAmbiguousCodes() {
        assertNull(WirelessPairingDialog.read("example.settings", listOf("配对码", "123456")))
        for (labels in listOf(listOf("验证码", "123456"), listOf("配对码", "1234567"), listOf("使用配对码配对设备", "123456"),
            listOf("配对码", "123456", "配对码", "234567"), listOf("配对码", "12", "3456"))) {
            assertNull(WirelessPairingDialog.read(settings, labels))
        }
    }
}
