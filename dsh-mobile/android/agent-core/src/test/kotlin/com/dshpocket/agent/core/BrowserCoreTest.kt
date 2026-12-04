package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserCoreTest {
    @Test
    fun everyModeDeniesFinancialDomainsAndControlsBeforeApproval() {
        for (mode in BrowserMode.entries) {
            for (host in listOf("bank.example.org", "online.icbc.com.cn", "checkout.stripe.com")) {
                val tab = BrowserTab("t", "", "https://$host/account")
                val decision = BrowserSecurityPolicy.decide(mode, BrowserAction.READ_PAGE, tab)
                assertEquals("PAYMENT_BANK_HARD_DENIED", decision.code)
                assertFalse(decision.allowed || decision.approvalRequired)
            }
            for (label in listOf("Pay", "Checkout", "确认支付", "立即付款")) {
                val control = BrowserControl("ref-1", "button", label, submit = true)
                val decision =
                    BrowserSecurityPolicy.decide(mode, BrowserAction.CLICK, null, control)
                assertEquals("PAYMENT_HARD_DENIED", decision.code)
                assertFalse(decision.allowed || decision.approvalRequired)
            }
        }
    }

    private fun project(controls: String = "[]", tables: String = "[]") =
        BrowserPageExtractor.project(
            """{"url":"https://example.org","documentId":"document","title":"Report","text":"Local news","controls":$controls,"tables":$tables}"""
        )

    @Test
    fun sensitiveInputNeverReturnsStoredTextOrAcceptsTyping() {
        for (attribute in
            listOf(
                """"type":"password"""",
                """"autocomplete":"current-password"""",
                """"autocomplete":"new-password"""",
            )) {
            val page =
                project(
                    """[{"ref":"r1","kind":"input",$attribute,"label":"private-sentinel","value":"private-sentinel"}]"""
                )
            val control = page.getValue("controls").jsonArray.single().jsonObject
            assertTrue(control.getValue("isPassword").jsonPrimitive.boolean)
            assertFalse(page.toString().contains("private-sentinel"))
            for (mode in BrowserMode.entries) {
                val decision =
                    BrowserSecurityPolicy.decide(
                        mode,
                        BrowserAction.TYPE,
                        control = BrowserControl("r1", "input", "", isPassword = true),
                    )
                assertEquals("PASSWORD_FIELD_DENIED", decision.code)
                assertFalse(decision.allowed || decision.approvalRequired)
            }
        }
    }

    @Test
    fun outwardLinkNeedsInteractiveApprovalEvenWithoutASubmitType() {
        val control = BrowserControl("ref-7", "a", "Publish")
        for (mode in listOf(BrowserMode.BALANCED, BrowserMode.STRICT)) {
            assertTrue(
                BrowserSecurityPolicy.decide(mode, BrowserAction.CLICK, null, control)
                    .approvalRequired
            )
        }
        assertFalse(
            BrowserSecurityPolicy.decide(BrowserMode.UNATTENDED, BrowserAction.CLICK, null, control)
                .allowed
        )
    }

    @Test
    fun parsesSeparateTablesAndKeepsTheLiveDocumentRefs() {
        val tables = """[{"headers":["Town"],"rows":[["East"]]},{"headers":[],"rows":[["10"]]}]"""
        val page =
            project(
                """[{"ref":"document-37","kind":"a","label":"Details","href":"https://example.org/story"}]""",
                tables,
            )
        assertEquals(Json.parseToJsonElement(tables), page["tables"])
        assertEquals("Local news", page["text"]!!.jsonPrimitive.content)
        assertEquals(
            "document-37",
            page["controls"]!!.jsonArray.single().jsonObject["ref"]!!.jsonPrimitive.content,
        )
    }

    @Test
    fun workspacePathsUseTheSameReservedNamePolicyAsOtherFiles() {
        for (path in listOf("x/Soul.md", "folder/soul.md.", "SOUL.md:stream", "files/%53OUL.md")) {
            assertEquals(
                "SOUL_PATH_DENIED",
                runCatching { BrowserSecurityPolicy.validateWorkspacePath(path) }
                    .exceptionOrNull()
                    ?.message,
            )
        }
        for (path in
            listOf(
                ".",
                "..",
                "a/../file",
                "a/./file",
                "C:/file",
                "\\server/file",
                "/absolute",
                "a//file",
                ".hidden/x",
                "a/%2e%2e/file",
            )) {
            assertEquals(
                "BROWSER_PATH_DENIED",
                runCatching { BrowserSecurityPolicy.validateWorkspacePath(path) }
                    .exceptionOrNull()
                    ?.message,
            )
        }
    }

    @Test
    fun toolRegistrationBindsApprovedExecutionToTheExecutorDecision() {
        val receipts = mutableListOf<Pair<BrowserAction, Boolean>>()
        val host =
            object : BrowserToolHost {
                override fun call(
                    action: BrowserAction,
                    call: ToolCall,
                    approved: Boolean,
                ): ToolOutput {
                    receipts += action to approved
                    return ToolOutput(ToolStatus.OK, "ok")
                }
            }
        val registry = ToolRegistry(BrowserTools(host).all())
        assertEquals(9, registry.specs.size)
        val upload = registry.find("browser_upload_from_workspace")!!
        assertEquals(listOf("ref", "path"), upload.spec.parameters["required"])
        val call =
            ToolCall(
                "first",
                upload.spec.name,
                mapOf("ref" to "ref-1", "path" to "example.txt", "approved" to true),
            )
        upload.execute(call)
        val rejection = ActionExecutor(registry, { ApprovalDecision.REJECT }).execute("a", call)
        assertEquals(ToolStatus.DENIED, rejection.status)
        ActionExecutor(registry, { ApprovalDecision.ALLOW_ONCE }).execute("a", call)
        assertEquals(listOf(BrowserAction.UPLOAD to false, BrowserAction.UPLOAD to true), receipts)
    }

    @Test
    fun dangerousSchemesAndPaymentHostsAreHardDenied() {
        assertEquals(
            "BROWSER_SCHEME_DENIED",
            BrowserSecurityPolicy.validateUrl("javascript:alert(1)").code,
        )
        assertEquals(
            "BROWSER_SCHEME_DENIED",
            BrowserSecurityPolicy.validateUrl("file:///tmp/a").code,
        )
        assertEquals(
            "PAYMENT_BANK_HARD_DENIED",
            BrowserSecurityPolicy.validateUrl("https://checkout.example.test/pay").code,
        )
        assertTrue(BrowserSecurityPolicy.isPaymentText("Confirm payment"))
    }

    @Test
    fun rejectsAmbiguousReferencesAndDropsUnrequestedProperties() {
        val one = """{"ref":"r1","kind":"input","value":"private","outerHTML":"private"}"""
        assertFalse(project("[$one]").toString().contains("private"))
        assertEquals(
            "BROWSER_INVALID_REF",
            runCatching { project("[$one,$one]") }.exceptionOrNull()?.message,
        )
        for (mode in BrowserMode.entries) assertTrue(
            BrowserSecurityPolicy.decide(mode, BrowserAction.DOWNLOAD).allowed
        )
    }

    @Test
    fun submitAndUploadRequireApprovalOrAreDeniedUnattended() {
        val submit = BrowserControl("ref-1", "button", "Submit", submit = true)
        assertTrue(
            BrowserSecurityPolicy.decide(BrowserMode.STRICT, BrowserAction.CLICK, null, submit)
                .approvalRequired
        )
        assertEquals(
            "UNATTENDED_SUBMIT_DENIED",
            BrowserSecurityPolicy.decide(BrowserMode.UNATTENDED, BrowserAction.CLICK, null, submit)
                .code,
        )
        assertEquals(
            "UNATTENDED_FILE_TRANSFER_DENIED",
            BrowserSecurityPolicy.decide(BrowserMode.UNATTENDED, BrowserAction.UPLOAD, null).code,
        )
    }

    @Test
    fun soulAndTraversalPathsAreDenied() {
        assertEquals("report.txt", BrowserSecurityPolicy.validateWorkspacePath("report.txt"))
        assertEquals(
            "SOUL_PATH_DENIED",
            runCatching { BrowserSecurityPolicy.validateWorkspacePath("uploads/SOUL.md") }
                .exceptionOrNull()
                ?.message,
        )
        assertEquals(
            "BROWSER_PATH_DENIED",
            runCatching { BrowserSecurityPolicy.validateWorkspacePath("../outside") }
                .exceptionOrNull()
                ?.message,
        )
    }

    @Test
    fun takeoverMachineOnlyReturnsToIdleAfterUserHandsBack() {
        val machine = BrowserTakeoverMachine()
        machine.requireUser("login")
        assertEquals(BrowserTakeoverMachine.State.NEEDS_USER, machine.state)
        machine.returnToAgent()
        assertEquals(BrowserTakeoverMachine.State.NEEDS_USER, machine.state)
        machine.handOver()
        assertEquals(BrowserTakeoverMachine.State.HANDED_OVER, machine.state)
        machine.requireUser("verification")
        assertEquals(BrowserTakeoverMachine.State.HANDED_OVER, machine.state)
        machine.returnToAgent()
        assertEquals(BrowserTakeoverMachine.State.IDLE, machine.state)
        assertTrue(machine.reason == null)
    }
}
