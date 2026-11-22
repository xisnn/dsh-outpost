package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalAssistantPolicyTest {
    @Test
    fun readOnlyLocalToolsEvaluateAutonomous() {
        for (toolName in listOf("phone_device_info", "phone_clipboard_read", "memory_search")) {
            val verdict = ActionSafetyPolicy.evaluate(
                ActionSafetyPolicy.ActionContext(
                    toolName = toolName,
                    risk = ToolRisk.READ,
                ),
            )
            assertEquals(ActionSafetyPolicy.Tier.AUTONOMOUS, verdict.tier)
            assertEquals("READ_AUTONOMOUS", verdict.code)
        }
    }

    @Test
    fun clipboardWriteAndReminderAndMemorySaveRequireApproval() {
        val clipVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "phone_clipboard_write",
                risk = ToolRisk.WRITE,
                arguments = mapOf("text" to "hello"),
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, clipVerdict.tier)
        assertEquals("CLIPBOARD_WRITE_APPROVAL", clipVerdict.code)

        val remindVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "phone_remind",
                risk = ToolRisk.WRITE,
                arguments = mapOf("title" to "drink water", "delaySeconds" to 60),
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, remindVerdict.tier)
        assertEquals("REMINDER_APPROVAL", remindVerdict.code)

        val memVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "memory_save",
                risk = ToolRisk.WRITE,
                arguments = mapOf("key" to "pref", "value" to "brief"),
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, memVerdict.tier)
        assertEquals("MEMORY_WRITE_APPROVAL", memVerdict.code)
    }

    @Test
    fun openUrlSafeLinkRequiresApprovalAndShareIsOutwardApproval() {
        val urlVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "phone_open_url",
                risk = ToolRisk.WRITE,
                arguments = mapOf("url" to "https://example.com/docs"),
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, urlVerdict.tier)
        assertEquals("OPEN_URL_APPROVAL", urlVerdict.code)

        val shareVerdict = ActionSafetyPolicy.evaluate(
            ActionSafetyPolicy.ActionContext(
                toolName = "phone_share",
                risk = ToolRisk.WRITE,
                arguments = mapOf("text" to "summary notes"),
            ),
        )
        assertEquals(ActionSafetyPolicy.Tier.REQUIRE_APPROVAL, shareVerdict.tier)
        assertEquals("OUTWARD_ACTION_APPROVAL", shareVerdict.code)
    }

    @Test
    fun openUrlPaymentSchemesAndPaymentTextAreHardDenied() {
        for (url in listOf(
            "alipays://platformapi/startapp?saId=10000007",
            "weixin://dl/business/?ticket=abc",
            "https://example.com/checkout/pay-now",
        )) {
            val verdict = ActionSafetyPolicy.evaluate(
                ActionSafetyPolicy.ActionContext(
                    toolName = "phone_open_url",
                    risk = ToolRisk.WRITE,
                    arguments = mapOf("url" to url),
                ),
            )
            assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, verdict.tier)
            assertEquals("PAYMENT_HARD_DENIED", verdict.code)
        }
    }

    @Test
    fun urlPolicyAcceptsAllowedSchemes() {
        for (url in listOf(
            "https://example.com/path?q=1",
            " http://localhost:8080/health ",
            "mailto:ops@example.com",
            "geo:31.2304,121.4737",
        )) {
            val res = LocalActionUrlPolicy.validateUrl(url)
            assertTrue("expected allowed for $url, got ${res.error}", res.allowed)
            assertEquals(url.trim(), res.normalizedUrl)
        }
    }

    @Test
    fun urlPolicyRejectsUnsafeAndPaymentSchemes() {
        val alipay = LocalActionUrlPolicy.validateUrl("alipays://platformapi/startapp")
        assertFalse(alipay.allowed)
        assertTrue(alipay.isPaymentScheme)

        for (bad in listOf(
            "",
            "   ",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "intent:#Intent;end",
            "content://settings/system",
            "https:///no-host",
            "http://",
        )) {
            val res = LocalActionUrlPolicy.validateUrl(bad)
            assertFalse("expected rejected for '$bad'", res.allowed)
        }
    }

    @Test
    fun reminderPolicyValidatesDelayAndComputesTrigger() {
        val now = 1_700_000_000_000L
        val okMin = ReminderSchedulePolicy.validate(" 喝水提醒 ", " 休息一下 ", 5L, now)
        assertEquals("喝水提醒", okMin.title)
        assertEquals("休息一下", okMin.body)
        assertEquals(5L, okMin.delaySeconds)
        assertEquals(now + 5_000L, okMin.triggerAtMs)

        val okMax = ReminderSchedulePolicy.validate("周报", null, ReminderSchedulePolicy.MAX_DELAY_SECONDS, now)
        assertEquals("", okMax.body)
        assertEquals(now + ReminderSchedulePolicy.MAX_DELAY_SECONDS * 1000L, okMax.triggerAtMs)
    }

    @Test
    fun reminderPolicyRejectsInvalidInputs() {
        val invalidCases = listOf(
            Triple("", "", 10L),
            Triple("a".repeat(81), "", 10L),
            Triple("ok", "b".repeat(401), 10L),
            Triple("too soon", "", 4L),
            Triple("too late", "", ReminderSchedulePolicy.MAX_DELAY_SECONDS + 1L),
        )
        for ((title, body, delay) in invalidCases) {
            val thrown = try {
                ReminderSchedulePolicy.validate(title, body, delay, 1000L)
                false
            } catch (_: IllegalArgumentException) {
                true
            }
            assertTrue("expected IllegalArgumentException for title='$title' delay=$delay", thrown)
        }
    }

    @Test
    fun skillSlugPolicyNormalizesValidSlugs() {
        assertEquals("brief", SkillSlugPolicy.normalize("/Brief"))
        assertEquals("daily_note-2", SkillSlugPolicy.normalize("  /daily_note-2  "))
        assertEquals("ab", SkillSlugPolicy.normalize("AB"))
    }

    @Test
    fun skillSlugPolicyRejectsInvalidSlugs() {
        for (bad in listOf("", "/", "a", "-lead", "_lead", "has space", "中文", "a".repeat(33))) {
            val thrown = try {
                SkillSlugPolicy.normalize(bad)
                false
            } catch (_: IllegalArgumentException) {
                true
            }
            assertTrue("expected IllegalArgumentException for '$bad'", thrown)
        }
    }
}
