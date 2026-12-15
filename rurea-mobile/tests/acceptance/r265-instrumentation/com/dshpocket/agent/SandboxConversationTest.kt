package com.dshpocket.agent

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dshpocket.agent.core.SandboxPackManifest
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SandboxConversationTest {
    @Test fun approvedScriptProducesConversationDocuments() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        require(app.packageName == "com.dshoutpost.p1.r265")
        val host = AndroidLinuxSandbox.get(app)
        val manifest = SandboxPackManifest.parse(File(app.cacheDir, "r265.json").readText())
        File(app.cacheDir, "r265.zip").inputStream().use { host.manager.importSaf(it, manifest) }
        assertTrue(host.verifyInstalled().getBoolean("executionAvailable"))
        val settings = AgentSettingsStore(app)
        settings.save("openai_compat", "http://127.0.0.1:29655/v1", "rurea-local", "local-fixture")
        settings.setApprovalMode("balanced")
        val id = AgentRuntime.get(app).createSession("Alpine report").getString("activeSessionId")
        val runtime = AgentRuntime.get(app, id)
        runtime.startCloudWithAttachments("Create the Alpine workspace report", null)
        val deadline = SystemClock.elapsedRealtime() + 60000
        val approved = mutableSetOf<String>()
        while (SystemClock.elapsedRealtime() < deadline) {
            val snap = runtime.snapshot()
            val pending = snap.optJSONObject("pendingApproval")
            if (pending != null && approved.add(pending.getString("callId"))) {
                assertEquals("sandbox_exec", pending.getString("toolName"))
                runtime.decide(pending.getString("callId"), pending.getString("digest"), true)
            }
            val rows = runtime.outputs.list()
            val doc = rows.find { it.name == "result.docx" && it.kind == "docx" }
            val csv = rows.find { it.name == "total.csv" }
            val messages = runtime.thread().toString().replace("\\/", "/")
            if (doc != null && csv != null && messages.contains(doc.relativePath) && messages.contains(csv.relativePath)) {
                assertEquals(2, approved.size)
                assertEquals("5", runtime.outputs.resolve(csv.relativePath).toFile().readText().trim())
                File(app.cacheDir, "conversation-proof.json").writeText(messages)
                return
            }
            Thread.sleep(150)
        }
        fail("Timed out. " + runtime.snapshot())
    }
}
