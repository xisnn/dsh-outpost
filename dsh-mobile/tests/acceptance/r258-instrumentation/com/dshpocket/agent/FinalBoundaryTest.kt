package com.dshpocket.agent

import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dshpocket.agent.core.EncryptedConfiguration
import com.dshpocket.agent.core.SandboxExecRequest
import com.dshpocket.agent.core.SandboxPackManifest
import com.dshpocket.agent.core.SandboxPackPolicy
import com.dshpocket.agent.core.ToolStatus
import com.dshpocket.agent.core.Workspace
import com.dshpocket.agent.core.SoulPersonaStore
import java.nio.file.Files
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class FinalBoundaryTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.also {
        require(it.packageName == "com.dshoutpost.p1.r258")
    }

    @Test fun encryptedTransferRestoresPersonaAndExcludesTheConfiguredModelKey() {
        val runtime = AgentRuntime.get(app)
        val settings = AgentSettingsStore(app)
        val modelKey = java.util.UUID.randomUUID().toString()
        settings.save("openai_compat", "https://model.example.invalid", "fixture", modelKey)
        val passphrase = java.util.UUID.randomUUID().toString().toCharArray()
        val body = "迁移验收人格"
        val style = JSONObject().put("theme", "warm").put("intensity", "standard").put("haptics", true)
        try {
            runtime.soul.save(false, body)
            val archive = runtime.exportEncryptedConfiguration(style, passphrase)
            assertFalse(archive.toString(Charsets.UTF_8).contains(body))
            val data = EncryptedConfiguration.decrypt(archive, passphrase)
            val snapshot = try { JSONObject(data.toString(Charsets.UTF_8)) } finally { data.fill(0) }
            assertFalse(snapshot.toString().contains(modelKey))
            assertEquals(body, snapshot.getJSONObject("soul").getString("text"))
            runtime.soul.save(true, "当前人格")
            assertTrue(runCatching { runtime.restoreEncryptedConfiguration(archive, charArrayOf('x')) }.isFailure)
            assertEquals("当前人格", runtime.soul.read().text)
            assertEquals("warm", runtime.restoreEncryptedConfiguration(archive, passphrase).getString("theme"))
            assertEquals(body, runtime.soul.read().text)
            assertFalse(runtime.soul.read().enabled)
            snapshot.remove("soul")
            val older = EncryptedConfiguration.encrypt(snapshot.toString().toByteArray(), passphrase)
            runtime.soul.save(true, "仅本机")
            runtime.restoreEncryptedConfiguration(older, passphrase)
            assertEquals("仅本机", runtime.soul.read().text)
            assertFalse(java.io.File(app.noBackupFilesDir, "pending-config-restore.json").exists())
        } finally { passphrase.fill('\u0000'); settings.clear() }
    }

    @Test fun personaAndWorkspaceRejectLinkedFilesOnAndroid() {
        val scratch = Files.createTempDirectory(app.cacheDir.toPath(), "persona-check-")
        val persona = SoulPersonaStore(scratch)
        val workspace = Workspace(scratch.resolve("workspace"))
        try {
            val target = Files.write(scratch.resolve("fixture.md"), "sentinel".toByteArray())
            val linked = Files.createSymbolicLink(scratch.resolve("SOUL.md"), target)
            Files.createSymbolicLink(workspace.root.resolve("notes.md"), linked)
            assertTrue(runCatching { workspace.resolve("notes.md") }.isFailure)
            assertTrue(runCatching { persona.read() }.isFailure)
            assertTrue(runCatching { persona.save(true, "new") }.isFailure)
            assertEquals("sentinel", Files.readAllBytes(target).toString(Charsets.UTF_8))
        } finally { scratch.toFile().deleteRecursively() }
    }

    @Test fun documentPickerRejectsApplicationOwnedProvider() {
        val local = Uri.parse("content://" + app.packageName + ".rurea.bgdisplay/")
        assertNotNull(app.packageManager.resolveContentProvider(local.authority!!, 0))
        assertTrue(runCatching { app.externalDocument(local) }.exceptionOrNull() is IllegalArgumentException)
    }

    @Test fun installedPackWithoutIsolationCannotStartAProcess() {
        val host = AndroidLinuxSandbox.get(app)
        val bytes = ByteArrayOutputStream().also { out ->
            ZipOutputStream(out).use { zip -> zip.putNextEntry(ZipEntry("rootfs/")); zip.closeEntry() }
        }.toByteArray()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        val pack = SandboxPackManifest("review", "1", host.deviceAbi, digest, bytes.size.toLong())
        try {
            host.manager.importSaf(bytes.inputStream(), pack)
            assertFalse(host.statusJson().getBoolean("executionAvailable"))
            assertEquals(SandboxPackPolicy.ISOLATION_UNAVAILABLE, host.selfTest().getString("code"))
            assertEquals(ToolStatus.DENIED, host.executor().execute(SandboxExecRequest("pwd")).status)
        } finally { host.uninstall() }
    }

    @Test fun deletingConversationReleasesWebViewAndProfile() {
        val runtime = AgentRuntime.get(app)
        val created = runtime.createSession("浏览器回收验收")
        val id = created.getString("activeSessionId")
        val browser = AgentRuntime.get(app, id).browser
        val tab = browser.command("new_tab", null, null) { false }.getString("activeTabId")
        assertNotNull(RureaBrowserManager.view(tab))
        val name = "rurea-" + java.util.UUID.nameUUIDFromBytes(id.toByteArray())
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val site = "https://example.invalid/"
        instrumentation.runOnMainSync {
            val cookies = androidx.webkit.ProfileStore.getInstance().getOrCreateProfile(name).cookieManager
            cookies.setCookie(site, "fixture=session")
            assertEquals("fixture=session", cookies.getCookie(site))
        }
        runtime.deleteSession(id)
        instrumentation.runOnMainSync {
            val store = androidx.webkit.ProfileStore.getInstance()
            if (name in store.allProfileNames) assertNull(store.getOrCreateProfile(name).cookieManager.getCookie(site))
        }
        assertNull(RureaBrowserManager.view(tab))
        assertTrue(runCatching { browser.command("new_tab", null, null) { false } }.isFailure)
    }
}
