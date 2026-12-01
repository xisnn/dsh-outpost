package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class StopSummaryBuilderTest {
    @Test fun onlyConfirmedActionsCountAndOnlyLabelsAppear() {
        val ledger = StopSummaryBuilder(); ledger.finished("phone_screen",true,elements = 7)
        ledger.finished("phone_type",true,true); ledger.finished("phone_share",false,true)
        val answer = ledger.build(4); assertEquals(4,answer.lines().size); assertTrue(answer.contains("2 项")); assertTrue(answer.contains("7 个")); assertTrue(answer.contains("1 次")); assertTrue(answer.contains("第 4 步"))
    }
    @Test fun unknownToolAndEmptyRunDoNotEchoContent() {
        val ledger = StopSummaryBuilder(); ledger.started("password=SAMPLE-CREDENTIAL"); val answer = ledger.build(0)
        assertFalse(answer.contains("SAMPLE")); assertTrue(answer.contains("尚无已完成")); assertTrue(answer.contains("0 次"))
    }
}
