package com.dshpocket.agent

import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dshpocket.MainActivity
import com.dshpocket.agent.core.CollectedScreen
import com.dshpocket.agent.core.Workspace
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class PreflightReviewTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext
    private val runtime get() = AgentRuntime.get(app)
    private val settings get() = AgentSettingsStore(app)

    @Before fun isolatedBundle() {
        assumeTrue(app.packageName == "com.dshoutpost.p1.r2310" && Build.HARDWARE in setOf("ranchu", "goldfish"))
        app.startActivity(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        until("review activity resumed") { com.dshpocket.runtime.RuntimeSupervisor.isAppForeground() }
    }

    private fun until(label: String, test: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + 18000
        while (SystemClock.elapsedRealtime() < end) {
            if (test()) return
            SystemClock.sleep(100)
        }
        fail(label)
    }

    @Test fun concurrentVoiceOriginsKeepTheirModelKeyApprovalAndService() {
        settings.confirmOverlayDataNotice()
        val a = runtime.createSession("review A").getString("activeSessionId")
        val laneA = AgentRuntime.get(app, a)
        fun profile(name: String) = settings.saveProfile(null, name, "openai_compat", "http://127.0.0.1:29563/$name", name,
            "fixture-" + name, false, "off", true).getString("activeProfileId")
        val alpha = profile("alpha")
        laneA.setSessionProfile(a, alpha)
        val b = runtime.createSession("review B").getString("activeSessionId")
        val laneB = AgentRuntime.get(app, b)
        val beta = profile("beta")
        laneB.setSessionProfile(b, beta)
        assertNotEquals(alpha, beta)
        val workfile = File(app.filesDir, "agent-workspace/review-beta.txt")
        workfile.delete()
        val first = AgentService.launchCloud(app, "review alpha", null, voiceOrigin = a).getString("runId")
        val second = AgentService.launchCloud(app, "review beta", null, voiceOrigin = b).getString("runId")
        val manager = app.getSystemService(NotificationManager::class.java)
        try {
            until("both independent approvals") { laneA.pendingNotices().keys.containsAll(listOf(first, second)) }
            until("both high-priority notifications") { manager.activeNotifications.map { it.tag }.containsAll(listOf(first, second)) }
            laneB.openAttention(first)
            assertEquals(a, runtime.threadId)
            val approved = laneA.overlaySnapshot().getJSONObject("pendingApproval")
            assertFalse(approved.toString().contains("fixture-private-value"))
            assertEquals("STALE_APPROVAL", laneB.decide(approved.getString("callId"), approved.getString("digest"), true, first).optString("code"))
            val queued = laneA.startCloud("queued alpha")
            assertTrue(queued.toString(), queued.optBoolean("ok", true))
            laneA.stopNotificationRun(first, "voice-turn-ended")
            until("queued manual message survived voice interruption") { laneA.thread().toString().contains("answer for queued alpha") }
            assertTrue(laneB.hasServiceRuns()); assertTrue(laneB.hasActiveRun())
            val pending = laneB.overlaySnapshot().getJSONObject("pendingApproval")
            laneB.decide(pending.getString("callId"), pending.getString("digest"), true, second)
            until("last run finished") { !laneB.hasServiceRuns() }
            until("foreground service and notices retired") { manager.activeNotifications.none { it.id in 4201..4202 } }
            assertTrue(File(app.filesDir, "agent-workspace/review-beta.txt").isFile)
            assertFalse(File(app.filesDir, "agent-workspace/review-alpha.txt").exists())
        } finally {
            if (laneA.hasActiveRun()) laneA.stop()
            if (laneB.hasActiveRun()) laneB.stop()
            workfile.delete()
        }
    }

    @Test fun compactionCannotRemoveANewerMessageOrReuseDeletedSession() {
        val store = AgentThreadStore(app)
        val id = store.createSession("compaction review").getString("activeSessionId")
        repeat(8) { store.appendToSession(id, "assistant", "row $it") }
        val read = store.compactionContext(id)
        store.appendToSession(id, "assistant", "newer")
        try { store.applyCompactionSummary(read, "old summary", 6); fail("stale summary was applied") }
        catch (failure: IllegalStateException) { assertEquals("THREAD_CHANGED", failure.message) }
        assertEquals(9, store.compactionContext(id).messages.size)
        val fresh = store.compactionContext(id)
        assertEquals(3, store.applyCompactionSummary(fresh, "first three", 6))
        assertEquals("newer", store.compactionContext(id).messages.last().text)
        val rows = store.sessionsStateJson().getJSONArray("sessions")
        for (i in 0 until rows.length()) store.deleteSession(rows.getJSONObject(i).getString("id"))
        assertNotEquals("default", store.activeSessionId()); assertFalse(store.hasSession(id))
        assertTrue(runCatching { store.setPreferredProfile(id, "retired") }.isFailure)
        assertNull(store.preferredProfileId(store.activeSessionId()))
    }

    @Test fun voiceFocusLossClosesTheMicrophoneServiceAndRestoresMode() {
        val audio = app.getSystemService(android.media.AudioManager::class.java)
        val before = audio.mode
        val fixtures = File(app.filesDir, "voice-call-test").apply { mkdirs() }
        File(fixtures, "timed-voice").createNewFile()
        val controller = VoiceCallController.get(app)
        fun state(): String {
            var value = ""
            inst.runOnMainSync { value = JSONObject(controller.snapshot()).getString("state") }
            return value
        }
        val focus = android.media.AudioFocusRequest.Builder(android.media.AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setOnAudioFocusChangeListener { }.build()
        try {
            inst.runOnMainSync { controller.start() }
            until("call connected") { state() == "Listening" }
            val manager = app.getSystemService(NotificationManager::class.java)
            until("microphone foreground service") { manager.activeNotifications.any { it.id == 4210 } }
            assertEquals(android.media.AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(focus))
            until("focus loss ends the call") { state() == "Error" }
            until("microphone notification removed") { manager.activeNotifications.none { it.id == 4210 } }
            until("audio mode restored") { audio.mode == before }
        } finally {
            audio.abandonAudioFocusRequest(focus)
            inst.runOnMainSync { controller.finish() }
        }
    }

    private var restoreAccessibility: (() -> Unit)? = null

    @After fun restoreTestService() { restoreAccessibility?.invoke() }

    @Test fun accessibilityCaptureAndSkipUseTheLiveFixtureWindow() {
        val automation = inst.getUiAutomation(android.app.UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
        val key = android.provider.Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        val enabled = android.provider.Settings.Secure.ACCESSIBILITY_ENABLED
        val resolver = app.contentResolver
        val previous = android.provider.Settings.Secure.getString(resolver, key)
        val previousEnabled = android.provider.Settings.Secure.getString(resolver, enabled)
        val own = android.content.ComponentName(app, OutpostAccessibilityService::class.java).flattenToString()
        fun setServices(services: String?, active: String?) {
            automation.adoptShellPermissionIdentity(android.Manifest.permission.WRITE_SECURE_SETTINGS)
            try {
                check(android.provider.Settings.Secure.putString(resolver, key, services))
                check(android.provider.Settings.Secure.putString(resolver, enabled, active))
            } finally { automation.dropShellPermissionIdentity() }
        }
        restoreAccessibility = { setServices(previous, previousEnabled) }
        val others = previous.orEmpty().split(':').filter { it.isNotBlank() && it != own }
        if (previous.orEmpty().split(':').contains(own) && OutpostAccessibilityService.instance == null) {
            setServices(others.joinToString(":"), if (others.isEmpty()) "0" else "1")
            SystemClock.sleep(800)
        }
        setServices((others + own).joinToString(":"), "1")
        until("accessibility service connected") { OutpostAccessibilityService.instance != null }
        val service = requireNotNull(OutpostAccessibilityService.instance)
        val reader = "com.example.rurea.r21fixture"
        fun readerPage() = Intent.makeRestartActivityTask(android.content.ComponentName(reader, reader + ".ReaderActivity"))
        app.startActivity(readerPage())
        until("reader content exposed") { service.snapshot().let { it.packageName == reader && it.elements.any { e -> e.text == "Open favorites" } } }
        val screen = service.snapshot()
        assertTrue("ordinary reader window is verifiable", screen.pixelsVerified)
        assertTrue(requireNotNull(service.captureCapsuleWindow(screen.windowId)).isNotEmpty())
        fun privatePage(secure: Boolean) = app.startActivity(readerPage().putExtra("privateArticle", secure))
        privatePage(true)
        until("protected article visible") { service.snapshot().elements.any { it.text == "Protected reading page" } }
        SystemClock.sleep(550)
        assertNull(service.captureCapsuleWindow(service.snapshot().windowId))
        privatePage(false)
        until("password window denied") { service.snapshot().let { it.packageName == reader && (it.sensitive || !it.pixelsVerified) } }
        val skip = AndroidQuickPass.store(app)
        val prior = skip.config()
        val pkg = reader
        try {
            skip.update(true, com.dshpocket.agent.core.QuickPassScope.ALWAYS)
            inst.runOnMainSync { service.setDemonstrationEvents(true); service.setDemonstrationEvents(false) }
            assertTrue(service.serviceInfo.eventTypes and android.view.accessibility.AccessibilityEvent.TYPE_VIEW_CLICKED != 0)
            fun open(scene: String) = app.startActivity(readerPage().putExtra("skipScene", scene))
            fun textOnPage() = service.snapshot().takeIf { it.packageName == pkg }?.elements?.joinToString(" ") { it.text }.orEmpty()
            open("ordinary"); until("ordinary skip completes") { textOnPage().contains("ordinary complete") }
            assertTrue(skip.splashMemory.ids(pkg).isEmpty())
            for (scene in listOf("otp", "password", "large")) {
                open(scene); until("fixture negative $scene") { textOnPage().contains("$scene ready") || service.snapshot().sensitive }
                SystemClock.sleep(1050)
                val live = service.snapshot()
                assertTrue(live.sensitive || textOnPage().contains("$scene ready"))
                assertTrue(skip.splashMemory.ids(pkg).isEmpty())
            }
            open("external")
            until("external target visible") { service.snapshot().packageName == "com.android.settings" }
            SystemClock.sleep(1000)
            assertTrue(skip.splashMemory.ids(pkg).isEmpty())
        } finally { skip.update(prior.enabled, prior.scope) }
    }

    @Test fun capturedDraftIsKeptOutOfUploadsAndReapedOnRestart() {
        val id = runtime.threadId
        val img = File(app.cacheDir, "review-tiny.jpg")
        val bitmap = android.graphics.Bitmap.createBitmap(12, 12, android.graphics.Bitmap.Config.ARGB_8888)
        try { img.outputStream().use { assertTrue(bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, it)) } }
        finally { bitmap.recycle() }
        val store = AgentAttachmentStore(app, Workspace(File(app.filesDir, "agent-workspace").toPath()))
        val args = JSONArray().put(JSONObject().put("name", "review-tiny.jpg").put("uri", android.net.Uri.fromFile(img).toString()).put("kind", "image"))
        val meta = store.stageItems(id, args, listOf(CollectedScreen("example.review", "sample", "page", img))).getJSONObject(0)
        val copy = File(meta.getString("localPath")); assertTrue(copy.isFile)
        assertFalse(File(app.filesDir, "agent-workspace/uploads/review-tiny.jpg").exists())
        store.reapCollectedScreens(emptySet()); assertFalse(copy.exists())
        val media = android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val values = android.content.ContentValues().apply {
            put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, "review-image.jpg")
            put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
        }
        val resolver = app.contentResolver
        val uri = requireNotNull(resolver.insert(media, values))
        val workspace = Workspace(File(app.cacheDir, "review-gallery").toPath())
        try {
            requireNotNull(resolver.openOutputStream(uri)).use { stream -> img.inputStream().use { it.copyTo(stream) } }
            val data = AndroidPhoneData(app)
            val args = mapOf("imageId" to android.content.ContentUris.parseId(uri), "path" to "photo.jpg")
            assertEquals(img.length(), data.copy(workspace, args).getLong("bytes"))
            assertArrayEquals(img.readBytes(), workspace.resolve("photo.jpg").toFile().readBytes())
            assertTrue(runCatching { data.copy(workspace, args) }.isFailure)
            assertTrue(runCatching { data.copy(workspace, args + ("path" to "SOUL.md")) }.isFailure)
        } finally {
            resolver.delete(uri, null, null)
            workspace.resolve("photo.jpg").toFile().delete()
            img.delete()
        }
    }
}
