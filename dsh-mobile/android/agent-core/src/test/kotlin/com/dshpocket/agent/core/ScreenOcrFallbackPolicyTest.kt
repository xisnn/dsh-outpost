package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class ScreenOcrFallbackPolicyTest {
    private val s = StepScreen("example.app",0,1,"",emptyList(),true)
    @Test fun explicitReadCannotOverrideSafety() {
        val dense = s.copy(labels = listOf("a","b","c")); assertFalse(ScreenOcrFallbackPolicy.eligible(dense,false)); assertTrue(ScreenOcrFallbackPolicy.eligible(dense,true))
        for (bad in listOf(s.copy(pkg = "com.eg.android.AlipayGphone"),s.copy(complete = false),s.copy(pkg = null),s.copy(denial = "APP_BLOCKED"),s.copy(denial = "PASSWORD_FIELD_BLOCKED")))
            assertFalse(ScreenOcrFallbackPolicy.eligible(bad,true))
    }
    @Test fun masksWholeLineAndAnyMaskedNodeIntersection() {
        val a = ScreenOcrFallbackPolicy.Region(1,1,100,30); val b = a.copy(top=40,bottom=60); val c = a.copy(top=70,bottom=99)
        val lines = listOf(ScreenOcrFallbackPolicy.Line("Open",a),ScreenOcrFallbackPolicy.Line("密 码 ABC",b),ScreenOcrFallbackPolicy.Line("private",c))
        val safe = ScreenOcrFallbackPolicy.sanitize(lines,listOf(c)); assertEquals(listOf("Open",ScreenSensitivity.MASK,ScreenSensitivity.MASK), safe.map { it.text }); assertEquals(b,safe[1].region)
    }
    @Test fun paymentConfirmationSuppressesAllOcrText() {
        assertTrue(ScreenOcrFallbackPolicy.sanitize(listOf(ScreenOcrFallbackPolicy.Line("确认支付", ScreenOcrFallbackPolicy.Region(0,0,100,30))), emptyList()).isEmpty())
    }
}
