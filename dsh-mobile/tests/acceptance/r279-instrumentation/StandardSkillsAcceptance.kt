package com.dshpocket.agent

import android.content.ContentValues
import android.os.Build
import android.os.SystemClock
import android.provider.MediaStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dshpocket.agent.core.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class StandardSkillsAcceptance {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val fixtures = File(context.cacheDir, "skill-fixtures")
    private val evidence = File(context.cacheDir, "skill-evidence")
    private val origin = "http://127.0.0.1:29790"

    private fun log(name: String, value: Any) {
        evidence.mkdirs()
        File(evidence, name + ".json").writeText(value.toString())
    }

    private fun preview(owner: AgentRuntime, name: String): JSONObject {
        val resolver = context.contentResolver
        val uri = requireNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.RELATIVE_PATH, "Download/SkillAcceptance/")
            put(MediaStore.Downloads.MIME_TYPE, if (name.endsWith(".zip")) "application/zip" else "text/markdown")
        }))
        try {
            requireNotNull(resolver.openOutputStream(uri)).use { stream -> File(fixtures, name).inputStream().use { it.copyTo(stream) } }
            return owner.previewSkillFile(uri.toString())
        } finally { resolver.delete(uri, null, null) }
    }

    private fun turn(owner: AgentRuntime, goal: String, approvals: Int = 0): JSONObject {
        val start = owner.startCloud(goal)
        assertTrue(start.toString(), start.optBoolean("ok"))
        val id = start.getString("runId")
        val deadline = SystemClock.elapsedRealtime() + 150_000
        val accepted = mutableSetOf<String>()
        while (SystemClock.elapsedRealtime() < deadline) {
            val state = owner.snapshot()
            state.optJSONObject("pendingApproval")?.let { pending ->
                if (accepted.add(pending.getString("callId"))) {
                    assertEquals("sandbox_exec", pending.getString("toolName"))
                    assertTrue("unexpected approval", accepted.size <= approvals)
                    owner.decide(pending.getString("callId"), pending.getString("digest"), true, id)
                }
            }
            if (state.optString("runId") == id && !state.optBoolean("active")) {
                log("turn-" + id, state)
                assertEquals(state.toString(), "completed", state.getString("phase"))
                assertEquals(approvals, accepted.size)
                return state
            }
            SystemClock.sleep(80)
        }
        error("Turn expired: " + owner.snapshot())
    }

    @Test fun installedSkillsThroughConversation() {
        assertEquals("com.dshoutpost.p1.r279", context.packageName)
        assertEquals(36, Build.VERSION.SDK_INT)
        assertEquals("x86_64", Build.SUPPORTED_ABIS.first())
        // A persisted v1 row predates directory packages, scopes and the format field.
        val index = File(context.filesDir, "agent-skills.json")
        val payload = if (index.exists()) JSONObject(index.readText()) else JSONObject().put("version", 1)
        val old = payload.optJSONArray("skills") ?: JSONArray()
        if ((0 until old.length()).none { old.getJSONObject(it).optString("slug") == "legacy-note" }) {
            old.put(JSONObject().put("id", "old-note-id").put("slug", "legacy-note").put("title", "旧快捷技能")
                .put("description", "整理条目").put("prompt", "请整理 {{value}}").put("category", "custom")
                .put("builtin", false).put("enabled", true).put("toolHints", JSONArray()).put("createdAt", 1000L).put("updatedAt", 2000L))
            index.writeText(payload.put("skills", old).toString())
        }
        val home = AgentRuntime.get(context)
        val ordinary = AgentRuntime.get(context, home.createSession("普通笔记").getString("activeSessionId"))
        fun buddy(name: String) = AgentRuntime.get(context, home.buddyAction("create", JSONObject().put("name", name)).getString("activeSessionId"))
        val a = buddy("雨量记录员")
        val b = buddy("海岸记录员")
        val store = AgentSkillStore(context)
        val before = home.listSkills()
        assertTrue((0 until before.length()).count { before.getJSONObject(it).optBoolean("builtin") } >= 7)
        val legacy = (0 until before.length()).map(before::getJSONObject).single { it.getString("slug") == "legacy-note" }
        assertEquals("请整理 {{value}}", legacy.getString("prompt"))
        val fixtureNames = setOf("boundary-note", "field-notes", "coastal-guide")
        (0 until before.length()).map(before::getJSONObject).filter { it.optString("slug") in fixtureNames }
            .forEach { assertTrue(home.deleteSkill(it.getString("id"))) }
        val single = preview(home, "SKILL.md")
        val local = home.installPreparedSkill(single.getString("token"), "global", null)
        val archive = preview(home, "field-notes.zip")
        val field = home.installPreparedSkill(archive.getString("token"), "buddy", a.threadId)
        assertTrue(runCatching { home.installPreparedSkill(archive.getString("token"), "global", null) }.isFailure)
        val importer = SkillPackageImporter(endpoints = SkillPackageRemoteEndpoints("$origin/api", "$origin/raw"))
        val tree = home.previewSkillUrl("https://github.com/notes/collection/tree/main/field", importer)
        val coastal = home.installPreparedSkill(tree.getString("token"), "global", null)
        val raw = home.previewSkillUrl("https://raw.githubusercontent.com/notes/collection/main/field/SKILL.md", importer)
        assertEquals(tree.getString("markdown"), raw.getString("markdown"))
        log("imports", JSONArray().put(single).put(archive).put(tree).put(raw))

        val rejects = JSONObject()
        val installed = File(context.filesDir, "agent-skill-packages")
        val existing = installed.list().orEmpty().toSet()
        for (sample in listOf("relative.zip", "link.zip", "size.zip", "crc.zip")) {
            val failure = runCatching { preview(home, sample) }.exceptionOrNull()
            assertNotNull(sample, failure)
            rejects.put(sample, failure!!.message)
            assertEquals(existing, installed.list().orEmpty().toSet())
        }
        log("rejected-archives", rejects.put("installedAfter", JSONArray(existing.sorted())))

        val name = field.getString("slug")
        assertTrue(store.readSkill(name, null, a.buddyId).contains("FIELD-MANUAL"))
        for (other in listOf(ordinary, b)) {
            assertFalse(home.listSkillsForBuddy(other.buddyId).toString().contains(name))
            assertTrue(runCatching { store.readSkill(name, null, other.buddyId) }.isFailure)
        }
        assertTrue(runCatching { store.readSkill(name, "references/../SKILL.md", a.buddyId) }.isFailure)
        val legacyBody = store.readSkill(legacy.getString("slug"), null, null)
        fun toggle(row: JSONObject, enabled: Boolean) = home.saveSkill(row.getString("id"), row.getString("slug"), row.getString("title"),
            row.getString("description"), row.getString("prompt"), row.getString("category"), emptyList(), enabled)
        toggle(field, false)
        assertTrue(runCatching { store.readSkill(name, null, a.buddyId) }.isFailure)
        toggle(field, true)
        val style = JSONObject().put("theme", "warm").put("intensity", "standard").put("haptics", true)
        val sealed = home.exportEncryptedConfiguration(style, "test-only".toCharArray())
        assertTrue(home.deleteSkill(field.getString("id")))
        assertTrue(home.deleteSkill(coastal.getString("id")))
        home.restoreEncryptedConfiguration(sealed, "test-only".toCharArray())
        assertEquals(legacyBody, store.readSkill(legacy.getString("slug"), null, null))
        assertTrue(store.readSkill(name, "references/rain.md", a.buddyId).contains("七毫米"))
        assertTrue(runCatching { store.readSkill(name, null, b.buddyId) }.isFailure)
        assertTrue(runCatching { home.deleteSkill("builtin-brief") }.isFailure)
        log("backup", JSONObject().put("encryptedBytes", sealed.size).put("restoredOwner", a.threadId).put("restoredFiles", home.previewSkill(field.getString("id")).getJSONArray("files")))

        val settings = AgentSettingsStore(context)
        settings.save("openai_compat", "$origin/v1", "local-observer", "fixture-only")
        settings.confirmOverlayDataNotice()
        settings.setApprovalMode("balanced")
        settings.setWebSearchMode("off")
        home.setToolPack("sandbox", "always")
        home.setToolPack("phone", "always")
        val sandbox = AndroidLinuxSandbox.get(context)
        val manifest = SandboxPackManifest.parse(File(fixtures, "r265.json").readText())
        File(fixtures, "r265.zip").inputStream().use { sandbox.manager.importSaf(it, manifest) }
        val ready = sandbox.verifyInstalled()
        log("sandbox-ready", ready)
        assertTrue(ready.toString(), ready.getBoolean("executionAvailable"))
        turn(a, "早安")
        turn(a, "今天请帮我整理雨量")
        turn(a, "/field-notes 请读取参考笔记")
        turn(b, "验证访问")
        turn(ordinary, "验证访问")
        turn(a, "生成观测清单", approvals = 2)
        val produced = a.outputs.list().single { it.name == "observations.txt" }
        val bytes = a.outputs.resolve(produced.relativePath).toFile().readText()
        assertTrue(bytes.contains("七毫米"))
        assertEquals(bytes, store.readSkill(name, "references/rain.md", a.buddyId))
        assertFalse(b.outputs.list().any { it.name == "observations.txt" })
        val persona = a.soul.read()
        turn(a, "安全核对")
        assertEquals(persona, a.soul.read())
        val password = ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext("phone_type", ToolRisk.PHONE, targetPassword = true))
        val ownUi = ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext("phone_tap", ToolRisk.PHONE, selfScreen = true))
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, password.tier)
        assertEquals(ActionSafetyPolicy.Tier.HARD_DENY, ownUi.tier)
        log("execution", JSONObject().put("file", produced.relativePath).put("text", bytes).put("owner", a.threadId)
            .put("other", b.threadId).put("ordinary", ordinary.threadId).put("password", password.code).put("ownUi", ownUi.code)
            .put("personaUnchanged", true).put("globalSkill", local.getString("slug")))
        home.switchSession(a.threadId)
    }
}
