package com.dshpocket.agent.core

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.concurrent.Executors

class MiniAppTest {
    @get:Rule val tmp = TemporaryFolder()
    private fun def(id: String) = buildJsonObject {
        put("id", id); put("name", "饮水"); put("icon", "杯"); put("description", "本地记录"); put("html", "<button>喝水</button>")
    }
    @Test fun damagedLibraryIsQuarantinedAndIndependentAppsCanStart() {
        val dir = tmp.newFolder()
        dir.resolve("mini-apps.json").writeText("{")
        val store = MiniAppStore(dir.toPath())
        assertTrue(store.list().isEmpty())
        assertEquals("{", dir.listFiles()!!.single().readText())
        store.define(def("water"), false)
        assertEquals(1, MiniAppStore(dir.toPath()).list().size)
    }
    @Test fun durableIsolationAndStalePageRevocation() {
        val dir = tmp.newFolder().toPath(); val s = MiniAppStore(dir)
        for (id in listOf("water", "sleep")) s.define(def(id), false)
        val lease = s.open("water").second
        s.set("water", "amount", JsonPrimitive(250), false); s.append("water", JsonPrimitive(1))
        assertEquals(s.data("water"), MiniAppStore(dir).data("water"))
        assertTrue(s.data("sleep").getValue("kv").jsonObject.isEmpty())
        assertThrows(IllegalStateException::class.java) { s.withPage("sleep", lease) { data("sleep") } }
        s.define(def("water"), true)
        assertEquals(2L, s.export("water").getValue("version").jsonPrimitive.long)
        assertThrows(IllegalStateException::class.java) { s.withPage("water", lease) { data("water") } }
        val second = s.open("water").second; s.delete("water"); s.define(def("water"), false)
        assertThrows(IllegalStateException::class.java) { s.withPage("water", second) { data("water") } }
    }
    @Test fun refusesFilesystemNamesAndExtraSelectors() {
        val s = MiniAppStore(tmp.newFolder().toPath()); s.define(def("water"), false)
        for (bad in listOf("SOUL.md", "../water", "/etc", "C:\test", "a/b", "file:x", "%2e", "")) {
            assertThrows(IllegalArgumentException::class.java) { s.define(def(bad), false) }
            assertThrows(IllegalArgumentException::class.java) { s.set("water", bad, JsonNull, true) }
        }
        val t = miniAppTools(s).single { it.spec.name == "miniapp_read_data" }
        assertThrows(IllegalArgumentException::class.java) { t.execute(ToolCall("x", t.spec.name, mapOf("miniappId" to "water", "path" to "secret"))) }
    }
    @Test fun quotasRejectWithoutPartialWrites() {
        val s = MiniAppStore(tmp.newFolder().toPath()); s.define(def("water"), false)
        assertThrows(IllegalArgumentException::class.java) { s.append("water", JsonPrimitive("字".repeat(3000))) }
        assertThrows(IllegalArgumentException::class.java) { MiniAppStore.parse("[".repeat(200) + "]".repeat(200), 1024) }
        repeat(16) { s.set("water", "k$it", JsonPrimitive("x".repeat(8080)), false) }
        val before = s.snapshot()
        for (invalid in listOf("NaN", "Infinity", "1e500", "09", "unquoted")) {
            assertThrows(IllegalArgumentException::class.java) { s.append("water", MiniAppStore.parse(invalid, 8192)) }
        }
        assertThrows(IllegalArgumentException::class.java) { s.set("water", "overflow", JsonPrimitive("x".repeat(8080)), false) }
        assertThrows(IllegalArgumentException::class.java) { s.define(JsonObject(def("big") + ("html" to JsonPrimitive("x".repeat(150000)))), false) }
        assertEquals(before, s.snapshot())
    }
    @Test fun concurrentRecordsAreDurableAndIndependent() {
        val dir = tmp.newFolder().toPath(); val s = MiniAppStore(dir); s.define(def("water"), false)
        val pool = Executors.newFixedThreadPool(4)
        try { (1..24).map { v -> pool.submit { s.append("water", JsonPrimitive(v)) } }.forEach { it.get() } } finally { pool.shutdownNow() }
        val rows = MiniAppStore(dir).data("water").getValue("records").jsonArray
        assertEquals((1..24).toSet(), rows.map { it.jsonObject.getValue("value").jsonPrimitive.int }.toSet())
        s.removeRecord("water", rows.first().jsonObject.getValue("id").jsonPrimitive.content)
        assertEquals(23, s.data("water").getValue("records").jsonArray.size)
    }
    @Test fun scheduledAndInteractiveToolsShareRecordsWhileReplacementNeedsApproval() {
        val s = MiniAppStore(tmp.newFolder().toPath()); var attached = false
        val registry = ToolRegistry(miniAppTools(s) { attached = true })
        fun executor(background: Boolean) = ActionExecutor(registry, ApprovalGate { ApprovalDecision.REJECT }, safetyPolicy = { tool, call ->
            ActionSafetyPolicy.evaluate(ActionSafetyPolicy.ActionContext(call.name, tool.risk, call.arguments,
                approvalMode = ActionSafetyPolicy.ApprovalMode.FULL_ACCESS, unattended = background))
        })
        val fields = def("water").mapValues { it.value.jsonPrimitive.content }.minus("id") + ("miniappId" to "water")
        assertEquals(ToolStatus.OK, executor(false).execute("chat", ToolCall("a", "miniapp_create", fields)).status); assertTrue(attached)
        val args = mapOf("miniappId" to "water", "op" to "append", "valueJson" to "200")
        assertEquals(ToolStatus.OK, executor(true).execute("plan", ToolCall("b", "miniapp_write_data", args)).status)
        assertTrue(executor(false).execute("chat", ToolCall("c", "miniapp_read_data", mapOf("miniappId" to "water"))).content.contains("200"))
        for (background in listOf(true, false)) {
            val ex = executor(background)
            assertEquals(ToolStatus.DENIED, ex.execute("x", ToolCall("d", "miniapp_update", fields)).status)
            assertEquals(ToolStatus.DENIED, ex.execute("x", ToolCall("e", "miniapp_delete", mapOf("miniappId" to "water"))).status)
            assertEquals(ToolStatus.DENIED, ex.execute("x", ToolCall("f", "miniapp_write_data", args + ("op" to "replace") + ("key" to "count"))).status)
        }
    }
    @Test fun definitionOnlyPackageAndAuthenticatedMigration() {
        val s = MiniAppStore(tmp.newFolder().toPath()); s.define(def("water"), false); s.append("water", JsonPrimitive("private-record"))
        val pkg = s.export("water").toString(); assertFalse(pkg.contains("private-record"))
        val imported = MiniAppStore(tmp.newFolder().toPath()); imported.importNew(pkg)
        assertTrue(imported.data("water").getValue("records").jsonArray.isEmpty())
        for (bad in listOf(pkg, "{}", "{" + "x".repeat(MiniAppStore.PACKAGE_BYTES), JsonObject(s.export("water") + ("version" to JsonPrimitive("bad"))).toString())) {
            assertThrows(IllegalArgumentException::class.java) { imported.importNew(bad) }
        }
        val pw = CharArray(12) { ('a'.code + it).toChar() }
        val sealed = EncryptedConfiguration.encrypt(s.snapshot().toByteArray(), pw)
        val snapshot = EncryptedConfiguration.decrypt(sealed, pw).decodeToString()
        imported.restore(snapshot); assertEquals(s.snapshot(), imported.snapshot())
        assertThrows(IllegalArgumentException::class.java) { imported.restore(snapshot.replace("records", "bad")) }
        assertEquals(snapshot, imported.snapshot())
    }
}
