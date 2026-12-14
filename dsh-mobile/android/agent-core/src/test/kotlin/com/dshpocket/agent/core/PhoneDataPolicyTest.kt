package com.dshpocket.agent.core

import java.io.ByteArrayInputStream
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhoneDataPolicyTest {
    @Test fun formattedPhoneNumbersMatchANumericQueryLiterally() {
        for (word in listOf("", " ")) assertTrue(runCatching { PhoneDataPolicy.search(mapOf("keyword" to word)) }.isFailure)
        assertFalse(PhoneDataPolicy.matchesContact("", "Sample", emptyList()))
        val numbers = listOf("+886 900-123-456")
        org.junit.Assert.assertTrue(PhoneDataPolicy.matchesContact("900123", "联系人", numbers))
        org.junit.Assert.assertFalse(PhoneDataPolicy.matchesContact("x123", "联系人", numbers))
        org.junit.Assert.assertFalse(PhoneDataPolicy.matchesContact("%", "联系人", numbers))
    }
    @get:Rule val temp = TemporaryFolder()
    private val day = PhoneDataPolicy.DAY
    private val args = mapOf("startMs" to 0L, "endMs" to 1L, "title" to "  Meeting  ")
    private fun invalid(block: () -> Unit) { assertThrows(IllegalArgumentException::class.java, block) }

    @Test fun calendarDefaultsAndBounds() {
        assertEquals(PhoneDataPolicy.Window(1, 1 + 7 * day, 50), PhoneDataPolicy.window(emptyMap(), 1))
        assertEquals(1, PhoneDataPolicy.window(mapOf("startMs" to 0, "endMs" to 90 * day, "limit" to 1), 5).limit)
        for (end in listOf(-1, 0, 90 * day + 1, Long.MAX_VALUE)) invalid { PhoneDataPolicy.window(mapOf("endMs" to end), 0) }
        for (value in listOf(0, 51, "2", 1.2, null)) invalid { PhoneDataPolicy.window(mapOf("limit" to value), 0) }
        invalid { PhoneDataPolicy.window(mapOf("startMs" to 253402300799999L), 0) }
    }

    @Test fun eventRequiresRealTimesAndBoundedText() {
        assertEquals(PhoneDataPolicy.Event("Meeting", 0, 1, ""), PhoneDataPolicy.event(args))
        assertEquals(500, PhoneDataPolicy.event(args + mapOf("location" to "x".repeat(500), "title" to "x".repeat(200))).location.length)
        assertEquals("", PhoneDataPolicy.event(args + ("location" to " ")).location)
        for (key in args.keys) invalid { PhoneDataPolicy.event(args - key) }
        for ((key, value) in listOf("startMs" to -1, "startMs" to 2, "endMs" to 0, "endMs" to 90 * day + 1,
            "endMs" to 253402300800000L, "title" to 1, "title" to "  ", "title" to "a\nb", "title" to "a".repeat(201),
            "location" to "x".repeat(501), "location" to null)) invalid { PhoneDataPolicy.event(args + (key to value)) }
    }

    @Test fun contactsAndGalleryBoundResults() {
        for (keyword in listOf(null, "", " \t", "x".repeat(129))) invalid { PhoneDataPolicy.search(mapOf("keyword" to keyword)) }
        assertEquals(PhoneDataPolicy.Search("%_", 15), PhoneDataPolicy.search(mapOf("keyword" to " %_ ")))
        invalid { PhoneDataPolicy.search(mapOf("keyword" to "Kim", "limit" to 16)) }
        assertEquals(PhoneDataPolicy.Gallery(0, "", 20), PhoneDataPolicy.gallery(emptyMap(), 1))
        assertEquals(PhoneDataPolicy.Gallery(day, "Trip", 2), PhoneDataPolicy.gallery(mapOf("album" to "Trip", "limit" to 2), 31 * day))
        invalid { PhoneDataPolicy.gallery(mapOf("limit" to 21), 0) }
        invalid { PhoneDataPolicy.gallery(mapOf("sinceMs" to -1), 0) }
        assertEquals(1L, PhoneDataPolicy.imageId(mapOf("imageId" to 1)))
        invalid { PhoneDataPolicy.imageId(mapOf("imageId" to 0)) }
        invalid { PhoneDataPolicy.imageId(mapOf("imageId" to "content://other")) }
    }

    @Test fun copyCreatesOnlyNewCompleteFiles() {
        val workspace = Workspace(temp.root.toPath())
        val args = mapOf("path" to "photos/test.png")
        val bytes = byteArrayOf(1, 2, 3)
        fun copy(size: Long?) = PhoneDataPolicy.copy(workspace, args, size) { bytes.inputStream() }
        assertEquals(3L, copy(null))
        assertThrows(FileAlreadyExistsException::class.java) { copy(3) }
        assertArrayEquals(bytes, Files.readAllBytes(workspace.resolve("photos/test.png")))
        Files.delete(workspace.resolve("photos/test.png"))
        invalid { copy(2) }
        invalid { copy(0) }
        invalid { copy(PhoneDataPolicy.MAX_BYTES + 1) }
        val oversized = ByteArray(PhoneDataPolicy.MAX_BYTES.toInt() + 1)
        invalid { PhoneDataPolicy.copy(workspace, args, null) { ByteArrayInputStream(oversized) } }
        assertEquals(0, workspace.resolve("photos").toFile().list()!!.size)
        assertEquals(PhoneDataPolicy.MAX_BYTES, PhoneDataPolicy.copy(workspace, args, PhoneDataPolicy.MAX_BYTES) {
            ByteArrayInputStream(oversized, 0, oversized.size - 1)
        })
    }

    @Test fun simultaneousCopiesPublishOnlyOneFile() {
        val workspace = Workspace(temp.root.toPath())
        val barrier = java.util.concurrent.CyclicBarrier(2)
        val pool = java.util.concurrent.Executors.newFixedThreadPool(2)
        try {
            val copies = listOf(3, 7).map { value -> pool.submit<Boolean> {
                try {
                    PhoneDataPolicy.copy(workspace, mapOf("path" to "shared.png"), 1) {
                        barrier.await(5, java.util.concurrent.TimeUnit.SECONDS)
                        byteArrayOf(value.toByte()).inputStream()
                    }
                    true
                } catch (_: FileAlreadyExistsException) { false }
            } }
            assertEquals(1, copies.count { it.get(10, java.util.concurrent.TimeUnit.SECONDS) })
            assertTrue(Files.readAllBytes(workspace.resolve("shared.png")).single().toInt() in setOf(3, 7))
        } finally { pool.shutdownNow() }
    }

    @Test fun pathsCannotEscapeOrTargetPersona() {
        val workspace = Workspace(temp.root.toPath())
        for (path in listOf("../a", "/a", "a/../b", "C:/x", "a\\b", "a/.private", "a//b", "")) {
            invalid { PhoneDataPolicy.destination(workspace, mapOf("path" to path)) }
        }
        for (path in listOf("SOUL.md", "pics/sOuL.Md", "x\\SOUL.md")) {
            val error = assertThrows(IllegalArgumentException::class.java) { PhoneDataPolicy.destination(workspace, mapOf("path" to path)) }
            assertTrue(error.message!!.startsWith(SoulPersonaPolicy.RESERVED))
            assertEquals(SoulPersonaPolicy.RESERVED, ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext(
                "phone_gallery_copy_to_workspace", ToolRisk.WRITE, mapOf("path" to path))).code)
        }
    }

    @Test fun calendarApprovalPrecedesWritesAndUnattendedCannotWrite() {
        var writes = 0
        val tool = object : AgentTool {
            override val spec = ToolSpec("phone_calendar_create", "create event", emptyMap())
            override val risk = ToolRisk.WRITE
            override fun execute(call: ToolCall): ToolOutput { writes++; return ToolOutput(ToolStatus.OK, "created") }
        }
        for (mode in ActionSafetyPolicy.ApprovalMode.values()) {
            var allow = false
            var unattended = false
            var prompts = 0
            val executor = ActionExecutor(ToolRegistry(listOf(tool)), ApprovalGate {
                assertEquals(args, it.call.arguments)
                prompts++
                if (allow) ApprovalDecision.ALLOW_ONCE else ApprovalDecision.REJECT
            }, safetyPolicy = { target, call -> ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext(
                target.spec.name, target.risk, call.arguments, approvalMode = mode, unattended = unattended)) })
            val before = writes
            fun call(id: String) = executor.execute("run", ToolCall(id, tool.spec.name, args))
            assertEquals(ToolStatus.DENIED, call("reject").status)
            assertEquals(before, writes)
            allow = true
            assertEquals(ToolStatus.OK, call("allow").status)
            unattended = true
            assertTrue(call("scheduled").content.contains(ActionSafetyPolicy.UNATTENDED_APPROVAL_UNAVAILABLE))
            assertEquals(before + 1, writes)
            assertEquals(2, prompts)
        }
    }

    @Test fun providerToolsNeverAcquireScreenSeat() {
        for (name in listOf("phone_calendar_list", "phone_contacts_search", "phone_gallery_list", "phone_calendar_create", "phone_gallery_copy_to_workspace")) {
            val risk = if (name in setOf("phone_calendar_create", "phone_gallery_copy_to_workspace")) ToolRisk.WRITE else ToolRisk.READ
            assertFalse(BackgroundKeepAlivePolicy.needsPhoneSeat(name, risk))
            assertFalse(BackgroundKeepAlivePolicy.needsMainScreen(name, 0, false))
        }
        assertTrue(BackgroundKeepAlivePolicy.needsPhoneSeat("phone_screen", ToolRisk.READ))
        assertTrue(BackgroundKeepAlivePolicy.needsPhoneSeat("phone_share", ToolRisk.WRITE))
        assertTrue(BackgroundKeepAlivePolicy.needsPhoneSeat("other", ToolRisk.PHONE))
    }
}
