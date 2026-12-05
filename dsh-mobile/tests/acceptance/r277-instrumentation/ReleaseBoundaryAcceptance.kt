package com.dshpocket.agent

import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dshpocket.agent.core.*
import com.facebook.react.bridge.ReactApplicationContext
import java.io.File
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ReleaseBoundaryAcceptance {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext

    @Before fun verifyTarget() {
        assertEquals("com.dshoutpost.p1.r277", app.packageName)
        assertEquals(36, Build.VERSION.SDK_INT)
        assertEquals("x86_64", Build.SUPPORTED_ABIS.first())
    }

    @Test fun scopedSearchPrivateRepliesAndConcurrentAppends() {
        val store = AgentThreadStore(app)
        val first = "buddy-" + UUID.randomUUID()
        val second = "buddy-" + UUID.randomUUID()
        val child = "task-" + UUID.randomUUID()
        val ordinary = store.createSession("花园").getString("activeSessionId")
        store.createSession("山间", first, id = first)
        store.createSession("海边", second, id = second)
        store.createSession("巡查", first, first, child)
        val owners = listOf(ordinary, first, second)
        val pool = Executors.newFixedThreadPool(3)
        try {
            val jobs = owners.map { owner -> Callable {
                repeat(4) { n -> store.appendToSession(owner, "user", "林间记录 $n") }
            } }
            pool.invokeAll(jobs).forEach { it.get() }
        } finally { pool.shutdownNow() }
        for (owner in owners) {
            val hits = store.search("林间记录", if (owner == ordinary) null else owner)
            assertEquals(4, hits.length())
            assertTrue((0 until hits.length()).all { hits.getJSONObject(it).getString("sessionId") == owner })
        }
        store.appendToSession(child, "user", "密码框里的合成样例", runId = "private-turn")
        store.appendToSession(child, "assistant", "晚霞归舟", runId = "private-turn")
        store.appendToSession(first, "assistant", "晚霞归舟", runId = "private-turn", childId = child)
        store.appendToSession(second, "assistant", "不属于这个伙伴的回传", runId = "private-turn", childId = child)
        assertEquals(0, store.search("晚霞归舟", first).length())
        assertFalse(store.safeTurns(first, 0, 100).any { "晚霞归舟" in it.text })
        val receipt = store.compactionContext(first).messages.single { it.childId == child }
        assertTrue(receipt.excludeFromMemory && "晚霞归舟" !in receipt.text)
        assertFalse(store.compactionContext(second).messages.any { it.childId == child })
        val stale = store.compactionContext(first)
        store.appendToSession(first, "user", "补充观测")
        assertEquals("THREAD_CHANGED", runCatching { store.applyCompactionSummary(stale, "旧快照", 2) }.exceptionOrNull()?.message)
        assertTrue(store.applyCompactionSummary(store.compactionContext(first), "山间记录", 2) > 0)
        store.deleteSession(first, cascade = true)
        assertEquals(0, store.search("林间记录", first).length())
        assertEquals(4, store.search("林间记录", second).length())
    }

    @Test fun newCredentialRemovesOldTopicFromIndexAndProtectsOriginalCardDuringDream() {
        val directory = Files.createTempDirectory(app.cacheDir.toPath(), "topic-check-").toFile()
        val sample = "落叶与书签"
        var protect = false
        val policy = { (if (protect) "updated" else "initial") to { text: String -> ChatSearchText.safe(text) && (!protect || sample !in text) } }
        BuddyTopics(app, directory, policy).use { topics ->
            topics.edit("习惯与偏好", sample, "")
            assertTrue(topics.recall("书签", policy().second).contains(sample))
            protect = true
            topics.refreshPrivacy()
            assertEquals("", topics.recall("书签", policy().second))
            topics.readableDatabase.rawQuery("SELECT COUNT(*) FROM card_search", null).use { it.moveToFirst(); assertEquals(0, it.getInt(0)) }
            protect = false
            topics.refreshPrivacy()
            assertEquals("", topics.recall("书签", policy().second))
            topics.dream { _, _ -> listOf(AgentThreadMessage("user", "我喜欢绿茶。", 1)) }
            assertEquals(sample, topics.state().getJSONArray("cards").getJSONObject(0).getString("body"))
        }
    }

    @Test fun privateSteerThroughRunningChatKeepsItsReplyOutOfHistoryAndSearch() {
        val loopback = java.net.InetAddress.getByName("127.0.0.1")
        val server = java.net.ServerSocket(0, 2, loopback).apply { soTimeout = 20_000 }
        val received = java.util.concurrent.CountDownLatch(1)
        val steered = java.util.concurrent.CountDownLatch(1)
        val executor = Executors.newSingleThreadExecutor()
        val reply = "白鹤掠过芦苇塘"
        val privateInput = "请核对密码框里的合成样例"
        try {
            val requests = executor.submit(Callable {
                repeat(2) { turn -> server.accept().use { socket ->
                    socket.soTimeout = 15_000
                    val input = java.io.DataInputStream(socket.getInputStream().buffered())
                    var bytes = 0
                    while (true) {
                        @Suppress("DEPRECATION") val header = input.readLine() ?: error("Missing request headers")
                        if (header.isEmpty()) break
                        if (header.startsWith("Content-Length:", true)) bytes = header.substringAfter(':').trim().toInt()
                    }
                    require(bytes in 1..2_000_000)
                    val body = ByteArray(bytes).also(input::readFully).toString(Charsets.UTF_8)
                    if (turn == 0) {
                        received.countDown()
                        check(steered.await(15, TimeUnit.SECONDS))
                    } else {
                        val messages = JSONObject(body).getJSONArray("messages")
                        assertTrue((0 until messages.length()).any { messages.getJSONObject(it).optString("content").contains(privateInput) })
                    }
                    val answer = if (turn == 0) "收到日程" else reply
                    val payload = ("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"" + answer +
                        "\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").toByteArray()
                    try {
                        val output = socket.getOutputStream()
                        output.write(("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: " + payload.size +
                            "\r\nConnection: close\r\n\r\n").toByteArray())
                        output.write(payload); output.flush()
                    } catch (closed: java.io.IOException) { if (turn != 0) throw closed }
                } }
            })
            AgentSettingsStore(app).save(ModelProtocol.OPENAI_COMPAT.name, "http://127.0.0.1:" + server.localPort + "/v1", "fixture", "local-fixture")
            val session = AgentRuntime.get(app).createSession("河岸记事").getString("activeSessionId")
            val lane = AgentRuntime.get(app, session)
            val id = lane.startCloud("查看散步日程").getString("runId")
            assertTrue(received.await(15, TimeUnit.SECONDS))
            assertEquals(id, lane.startCloudWithAttachments(privateInput, null, steerRunId = id).getString("runId"))
            steered.countDown()
            requests.get(30, TimeUnit.SECONDS)
            val store = AgentThreadStore(app)
            val deadline = android.os.SystemClock.elapsedRealtime() + 10_000
            while (lane.snapshot().optBoolean("active") && android.os.SystemClock.elapsedRealtime() < deadline) android.os.SystemClock.sleep(50)
            assertEquals("completed", lane.snapshot().getString("phase"))
            val turn = store.compactionContext(session).messages.single { it.role == "assistant" && it.runId == id }
            assertEquals(reply, turn.text)
            assertTrue(turn.excludeFromMemory)
            assertEquals(0, store.search(reply, null).length())
            val rows = lane.history()
            val history = (0 until rows.length()).map(rows::getJSONObject).single { it.getString("runId") == id }
            assertEquals(FileRunStore.PRIVATE_TURN, history.getString("resultText"))
            assertFalse(history.toString().contains(reply))
        } finally {
            steered.countDown(); server.close(); executor.shutdownNow()
            assertTrue(executor.awaitTermination(20, TimeUnit.SECONDS))
        }
        assertTrue(server.isClosed)
    }

    @Test fun attachmentPrivacySurvivesLaterSteersAndFileHistoryReload() {
        val thread = AgentThreadStore(app)
        val session = thread.createSession("候鸟").getString("activeSessionId")
        val id = UUID.randomUUID().toString()
        val root = Files.createTempDirectory(app.cacheDir.toPath(), "turn-check-")
        val localRuns = FileRunStore(root) { thread.memoryPolicy().second }
        localRuns.begin(RunSpec(id, "先查看日程", sessionId = session))
        thread.appendToSession(session, "user", "先查看日程", runId = id)
        localRuns.withhold(id)
        thread.appendToSession(session, "user", "请读附件", runId = id, excludeFromMemory = true)
        thread.appendToSession(session, "user", "请继续", runId = id)
        thread.appendToSession(session, "assistant", "白鹭停在河岸", runId = id)
        localRuns.setResult(id, "白鹭停在河岸")
        assertTrue(id in thread.privateRunIds())
        assertEquals(0, thread.search("白鹭停在河岸", null).length())
        assertFalse(thread.safeTurns(null, 0, 30, session).any { "白鹭停在河岸" in it.text })
        assertEquals(FileRunStore.PRIVATE_TURN, FileRunStore(root) { thread.memoryPolicy().second }.snapshot(id)?.resultText)
    }

    @Test fun configuredPrivateTextAndItsReplyStayOutOfDerivedStorage() {
        val store = AgentThreadStore(app)
        val session = store.createSession("平原").getString("activeSessionId")
        val marker = "orchard" + "-meadow" + "-lantern"
        store.appendToSession(session, "user", marker)
        store.appendToSession(session, "assistant", "蓝色风铃")
        assertEquals(1, store.search("蓝色风铃", null).length())
        AgentSettingsStore(app).save(ModelProtocol.OPENAI_COMPAT.name, "https://example.invalid/v1", "fixture", marker)
        store.repairSearchIndex()
        assertEquals(0, store.search("蓝色风铃", null).length())
        assertTrue(store.safeTurns(null, 0, 100, session).isEmpty())
        val root = Files.createTempDirectory(app.cacheDir.toPath(), "history-check-")
        val runs = FileRunStore(root) { store.memoryPolicy().second }
        runs.begin(RunSpec("run", marker, sessionId = session))
        runs.setResult("run", "蓝色风铃")
        val journal = CheckpointLedger(root.resolve("items"), "run", privacy = store::journalFilter)
        val item = CheckpointLedger.Item("巡检", marker, "app/check")
        journal.confirm(item, "signature", marker)
        assertTrue(requireNotNull(journal.get(item)).completed)
        assertFalse(root.resolve("items/run/ledger.json").toFile().readText().contains(marker))
        val record = runs.snapshot("run")!!
        assertEquals(FileRunStore.PRIVATE_TURN, record.resultText)
        val persisted = root.resolve("run.properties").toFile().readText()
        assertFalse(persisted.contains(marker))
    }

    @Test fun downgradeLeavesLaterFileIntactAndLegacySummarySurvivesPrivacyMigration() {
        val dir = Files.createTempDirectory(app.cacheDir.toPath(), "version-check-").toFile()
        val local = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getFilesDir(): File = dir
            override fun getDatabasePath(name: String): File = File(dir, name)
        }
        val target = File(dir, StorageMigrator.THREAD_FILE)
        val session = JSONObject().put("id", "existing").put("compactedSummary", "沿海观测笔记")
        val payload = JSONObject().put("version", 999).put("activeSessionId", "existing")
            .put("sessions", org.json.JSONArray().put(session)).put("futureField", "preserve")
        val original = payload.toString()
        target.writeText(original)
        val readOnly = AgentThreadStore(local, writable = false)
        assertEquals("existing", readOnly.activeSessionId())
        assertEquals(original, target.readText())
        target.writeText(payload.put("version", StorageMigrator.CURRENT_SCHEMA_VERSION).toString())
        assertEquals("沿海观测笔记", AgentThreadStore(local).compactionContext("existing").summary)
    }

    @Test fun registeredLegacyFileAtOutputDirectoryNameRemainsReadable() {
        val id = "buddy-" + UUID.randomUUID()
        val dir = BuddyFiles.directory(app, id)
        val legacy = Workspace(File(dir, "workspace").toPath())
        legacy.resolve("sandbox-outputs").toFile().writeText("原有笔记")
        OutputLibrary(legacy, File(dir, "outputs.json").toPath()).record("sandbox-outputs")
        val store = AgentThreadStore(app)
        repeat(2) {
            BuddyFiles(app, id, store::memoryPolicy).use { files ->
                assertEquals("原有笔记", files.outputs.resolve("sandbox-outputs").toFile().readText())
                assertEquals(OutputLibrary.LEGACY_OUTPUT_FILE, files.outputs.list().single().relativePath)
                assertEquals("原有笔记", files.outputs.resolve(OutputLibrary.LEGACY_OUTPUT_FILE).toFile().readText())
            }
        }
    }

    @Test fun migratedPublishedOfficeFileCanBeReadEditedAndRetainedByOwner() {
        val id = "buddy-" + UUID.randomUUID()
        val dir = BuddyFiles.directory(app, id)
        val legacy = Workspace(File(dir, "workspace").toPath())
        val path = "sandbox-outputs/trip.docx"
        val created = DocCreateWordTool(legacy).execute(ToolCall("create", "doc_create_word", mapOf("path" to path, "title" to "海岸",
            "blocks" to listOf(mapOf("type" to "paragraph", "text" to "本地考察记录")))))
        assertEquals(ToolStatus.OK, created.status)
        val original = Files.readAllBytes(legacy.resolve(path))
        OutputLibrary(legacy, File(dir, "outputs.json").toPath()).record(path)
        val thread = AgentThreadStore(app)
        BuddyFiles(app, id, thread::memoryPolicy).use { files ->
            assertFalse(Files.exists(legacy.resolve(path)))
            assertArrayEquals(original, Files.readAllBytes(files.outputs.resolve(path)))
            files.outputs.record(path)
            assertEquals(ToolStatus.OK, OfficePreviewTool(files.workspace).execute(ToolCall("view", "doc_preview", mapOf("path" to path))).status)
            val edited = DocEditWordTool(files.workspace).execute(ToolCall("edit", "doc_edit_word", mapOf("sourcePath" to path,
                "outputPath" to "new.docx", "operations" to listOf(mapOf("type" to "append_paragraph", "text" to "第二次记录")))))
            assertEquals(ToolStatus.OK, edited.status)
            assertArrayEquals(original, Files.readAllBytes(files.outputs.resolve(path)))
            val publicDir = Files.createTempDirectory(app.cacheDir.toPath(), "public-check-")
            val public = Workspace(publicDir.resolve("files"))
            val library = OutputLibrary(public, publicDir.resolve("library.json"))
            files.preserve(public, library)
            assertArrayEquals(original, Files.readAllBytes(library.resolve("保留的产出/$id/$path")))
        }
    }

    @Test fun nativeRunnerReportsInstalledKernelAndTerminalReadiness() {
        val sandbox = AndroidLinuxSandbox.get(app)
        val preferences = app.getSharedPreferences("rurea-sandbox", Context.MODE_PRIVATE)
        assertTrue(preferences.edit().putBoolean("networkAllowed", true).commit())
        assertFalse(sandbox.isNetworkAllowed())
        assertTrue(runCatching { sandbox.setNetworkAllowed(true) }.isFailure)
        val runner = File(app.applicationInfo.nativeLibraryDir, "librurea_sandbox_runner.so")
        val process = ProcessBuilder(runner.path, "--self-test").redirectErrorStream(true).start()
        try {
            assertTrue(process.waitFor(10, TimeUnit.SECONDS))
            val lines = process.inputStream.bufferedReader().readLines()
            assertEquals(0, process.exitValue())
            assertTrue(lines.containsAll(listOf("runner ok", "seccomp ok", "pty ok")))
        } finally { if (process.isAlive) process.destroy() }
    }

    @Test fun privateAndRetainedLibrariesAfterRuntimeDeletion() {
        val ordinary = AgentRuntime.get(app, "default")
        val library = AgentRuntime.get(app, "library-public").outputs
        for (keep in listOf(false, true)) {
            val id = ordinary.buddyAction("create", JSONObject().put("name", "记录员")).getString("activeSessionId")
            val owner = AgentRuntime.get(app, id)
            owner.writeWorkspaceFile("summary.txt", "工作区纪要")
            val cache = documentCache(app, id)
            val scope = BuddyFiles.directory(app, id)
            owner.buddyAction("delete", JSONObject().put("keep", keep))
            assertFalse(scope.exists())
            assertFalse(cache.exists())
            assertEquals("SESSION_DELETED", runCatching { owner.renderPdfPages("unused.pdf", 1) }.exceptionOrNull()?.message)
            assertFalse(cache.exists())
            assertTrue(runCatching { AgentRuntime.get(app, id) }.isFailure)
            val path = "保留的产出/$id/summary.txt"
            assertEquals(keep, library.list().any { it.relativePath == path })
            if (keep) assertEquals("工作区纪要", library.resolve(path).toFile().readText())
        }
    }

    @Test fun installedDirectInputPolicyChecksScreenAndControlState() {
        val page = BackgroundDirectInputPolicy.Snapshot(3, 480, 800, app.packageName, "org.example.reader", "org.example.reader", pageVerified = true)
        for (action in listOf(BackgroundDirectInputPolicy.ActionKind.TAP, BackgroundDirectInputPolicy.ActionKind.SWIPE)) {
            assertTrue(BackgroundDirectInputPolicy.evaluate(page, action).allowed)
            for (sensitive in listOf(page.copy(hasPaymentTarget = true), page.copy(hasPasswordField = true),
                page.copy(pageVerified = false), page.copy(displayId = 0), page.copy(foregroundPackage = app.packageName, screenPackage = app.packageName))) {
                assertFalse(BackgroundDirectInputPolicy.evaluate(sensitive, action).allowed)
            }
        }
    }

    @Test fun closedMicrophoneAndExplicitDisplayChoice() {
        val turn = PcmVoiceTurn()
        turn.stop(true)
        assertTrue(turn.record { error("closed recording produced a sample") }.isEmpty())
        PhoneBridge.beginRun(true)
        try {
            assertTrue(PhoneBridge.runBackgroundLost())
            assertEquals(-1, PhoneBridge.shareDisplayId())
            PhoneBridge.switchRunToMain()
            assertTrue(PhoneBridge.runSelectedMain())
            assertEquals(0, PhoneBridge.shareDisplayId())
            PhoneBridge.setBackgroundDisplay(3, { "OK" }, { "OK" }, { "OK" }, { _, _ -> "OK" })
            assertFalse(PhoneBridge.bindRunToBackground())
            assertEquals(0, PhoneBridge.currentDisplayId())
            assertEquals(0, PhoneBridge.shareDisplayId())
        } finally { PhoneBridge.clearBackgroundDisplay(); PhoneBridge.endRun() }
    }

    @Test fun concurrentBrandSelectionsLeaveOneLauncher() {
        val launch = requireNotNull(app.packageManager.getLaunchIntentForPackage(app.packageName))
        app.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        val host = requireNotNull((app.applicationContext as com.facebook.react.ReactApplication).reactHost)
        val deadline = android.os.SystemClock.elapsedRealtime() + 30_000
        while (host.currentReactContext == null && android.os.SystemClock.elapsedRealtime() < deadline) android.os.SystemClock.sleep(100)
        val react = requireNotNull(host.currentReactContext as? ReactApplicationContext)
        val launcher = BrandLauncher(react, java.util.concurrent.Executor { it.run() })
        val pool = Executors.newFixedThreadPool(2)
        fun count() = app.packageManager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setPackage(app.packageName), 0).size
        try {
            assertEquals(1, count())
            pool.invokeAll(listOf("rurea", "hotaru", "rurea", "hotaru").map { brand -> Callable { launcher.switchBrand(brand) } }).forEach { assertTrue(it.get()) }
            assertEquals(1, count())
            launcher.switchBrand("rurea")
            assertEquals("rurea", launcher.activeBrand())
            assertEquals(1, count())
        } finally { pool.shutdownNow(); launcher.close() }
    }
}
