package com.dshpocket.agent

import android.app.UiAutomation
import android.os.FileObserver
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dshpocket.agent.background.BackgroundDisplayBinderProvider
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.background.BackgroundModeStore
import com.dshpocket.agent.core.CheckpointLedger
import com.dshpocket.agent.core.AppPlaybookPatch
import com.dshpocket.agent.core.DemonstrationDraft
import com.dshpocket.agent.core.DemonstrationDraftStep
import com.dshpocket.agent.core.StorageMigrator
import org.json.JSONArray
import org.json.JSONObject
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import java.io.File
import java.net.URL
import java.util.zip.ZipFile

@RunWith(AndroidJUnit4::class)
class GuideAcceptance {
    private val instrument = InstrumentationRegistry.getInstrumentation()
    private val app = instrument.targetContext
    private val ui by lazy { instrument.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES) }
    private val controller by lazy { BackgroundDisplayController.get(app) }
    private val archive by lazy { File(app.cacheDir, "r271").apply { mkdirs() } }
    private val trail = "com.rurea.guides.trail"
    private val coast = "com.rurea.guides.coast"
    private lateinit var runtime: AgentRuntime
    private lateinit var run: String
    private lateinit var ledger: CheckpointLedger
    private var display = -1
    private var beforeServices = ""
    private var beforeEnabled = ""
    private var configured = false
    private val sample = java.util.UUID.randomUUID().toString().take(8)
    private var fileEvents: FileObserver? = null
    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).bufferedReader().use { it.readText().trim() }
    private fun until(label: String, seconds: Int = 45, predicate: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + seconds * 1000L
        while (!predicate()) {
            if (SystemClock.elapsedRealtime() > end) {
                if (::runtime.isInitialized) save("failure", runtime.snapshot())
                error(label + " · " + if (::runtime.isInitialized) runtime.snapshot().toString().takeLast(1900) else controller.status())
            }
            SystemClock.sleep(80)
        }
    }
    private fun http(path: String) = URL("http://127.0.0.1:29711/" + path).readText()
    private fun save(name: String, value: Any) = File(archive, name + ".json").writeText(value.toString())
    private fun frame(name: String) {
        File(archive, name + ".png").writeBytes(Base64.decode(requireNotNull(controller.frameBase64()), Base64.DEFAULT))
    }
    @Before fun prepare() {
        require(app.packageName in setOf("com.dshoutpost.p1.r271", "com.dshoutpost.p1.r272") && android.os.Build.MODEL.contains("sdk_gphone"))
        assertEquals("ok", http("reset"))
        beforeServices = shell("settings get secure enabled_accessibility_services")
        beforeEnabled = shell("settings get secure accessibility_enabled")
        configured = true
        val service = app.packageName + "/com.dshpocket.agent.OutpostAccessibilityService"
        val services = listOf(beforeServices.takeUnless { it == "null" }.orEmpty(), service).filter(String::isNotEmpty).joinToString(":")
        shell("settings put secure enabled_accessibility_services $services"); shell("settings put secure accessibility_enabled 1")
        until("无障碍连接") { OutpostAccessibilityService.instance != null }
        val registration = BackgroundDisplayBinderProvider.armPendingToken(app)
        val launch = controller.buildDaemonLaunchCommand(app.packageName, app.applicationInfo.sourceDir, registration.authority, registration.token)
        val pipes = ui.executeShellCommandRw("sh")
        ParcelFileDescriptor.AutoCloseOutputStream(pipes[1]).bufferedWriter().use { it.write(launch); it.newLine() }
        ParcelFileDescriptor.AutoCloseInputStream(pipes[0]).use { it.readBytes() }
        assertNotNull(registration.await(12000)); controller.start(false)
        until("副屏建立") { controller.activeDisplayId() > 0 && controller.status().optBoolean("frameAvailable") }
        display = controller.activeDisplayId()
        BackgroundModeStore(app).setEnabled(true)
        AgentSettingsStore(app).apply { save("openai_compat", "http://127.0.0.1:29711/v1", "rurea-local", "local-fixture"); setApprovalMode("balanced") }
    }
    @After fun restore() {
        if (!configured) return
        fileEvents?.stopWatching()
        if (::runtime.isInitialized && runtime.hasActiveRun()) { runtime.stop(); until("测试任务停止") { !runtime.hasActiveRun() } }
        if (::runtime.isInitialized && app.packageName.endsWith(".r272")) runtime.deleteSession(runtime.threadId)
        controller.stop()
        for ((key, old) in listOf("enabled_accessibility_services" to beforeServices, "accessibility_enabled" to beforeEnabled)) {
            if (old == "null") shell("settings delete secure $key") else shell("settings put secure $key $old")
        }
    }
    private fun start(mode: String) {
        listOf(coast, trail).forEach { pkg ->
            shell("am start -W --display $display -n $pkg/com.rurea.guides.GuidePage --es scenario $mode")
        }
        val session = AgentRuntime.get(app).createSession("攻略收集 · $mode").getString("activeSessionId")
        runtime = AgentRuntime.get(app, session)
        if (mode == "dynamic") {
            val draft = DemonstrationDraft("查攻略", listOf(trail to "山径手册", coast to "海岸手册").map { (pkg, source) ->
                DemonstrationDraftStep(pkg, "点按条目", "phone_tap", "查看", pkg + ":id/entry", source, "采集完成 {{item}}")
            }, sample)
            val skill = runtime.saveDemonstratedSkill(draft)
            assertTrue(skill.getString("prompt").contains("{{value}}")); assertEquals("demonstrated", skill.getString("source"))
            val books = runtime.listAppPlaybooks().filter { it.packageName in listOf(trail, coast) }
            assertEquals(2, books.size)
            for (book in books) {
                val steps = book.steps.map { step -> if (!step.name.contains(sample.take(5))) step else step.copy(
                    target = "{{value}}", context = "{{item}}", idempotencyCheck = "已收录 {{item}}",
                    retryCondition = "可采集 {{item}}", stopCondition = "需要人工核验", evidenceId = "body") }
                runtime.saveAppPlaybook(book.packageName, AppPlaybookPatch(steps = steps))
            }
            save("dynamic-demonstration", skill)
        }
        run = runtime.startCloud("R271-$mode 样本 $sample 去两个获准来源各收集三条攻略，整理成一份带出处的本地文档").getString("runId")
        ledger = CheckpointLedger(File(app.filesDir, StorageMigrator.RUNS_DIR + "/items").toPath(), run)
    }
    private fun visits(pkg: String): String = shell("run-as $pkg cat shared_prefs/visits.xml")
    private fun attempts(xml: String) = Regex("name=\"attempts\" value=\"([0-9]+)\"").find(xml)?.groupValues?.get(1)?.toInt() ?: 0
    private fun expectedCounts(xml: String, prefix: String) {
        for (i in 1..3) assertTrue(xml, xml.contains("name=\"" + prefix + i + "\" value=\"1\""))
    }
    private fun handoff() = runtime.snapshot().optJSONObject("pendingHandoff")
    private fun collect(mode: String) {
        val name = "攻略-$mode-$sample.docx"
        val saves = java.util.concurrent.atomic.AtomicInteger()
        val workspace = File(app.filesDir, "agent-workspace").apply { mkdirs() }
        fileEvents = object : FileObserver(workspace, CREATE or MOVED_TO) {
            override fun onEvent(event: Int, path: String?) { if (path == name) saves.incrementAndGet() }
        }.also { it.startWatching() }
        start(mode)
        var takeoverClicks: Int? = null
        var takeoverTools: Int? = null
        if (mode == "resume") {
            until("第 5 条触发核验", 100) { handoff() != null }
            val done = ledger.entries().filter { it.completed }.map { it.item.item }
            assertEquals(listOf("A1", "A2", "A3", "B1"), done)
            save("resume-paused", runtime.snapshot()); frame("resume-paused")
            val before = attempts(visits(trail)) + attempts(visits(coast))
            val modelBefore = runtime.snapshot().getJSONArray("events").toString().split("tool_started").size
            runtime.startCloudWithAttachments("R271-resume 从第五条继续，保留每条的出处", null, steerRunId = run)
            SystemClock.sleep(750)
            assertNotNull(handoff())
            takeoverClicks = attempts(visits(trail)) + attempts(visits(coast)) - before
            takeoverTools = runtime.snapshot().getJSONArray("events").toString().split("tool_started").size - modelBefore
            assertEquals(0, takeoverClicks); assertEquals(0, takeoverTools)
            val page = requireNotNull(OutpostAccessibilityService.instance).snapshot(display)
            val button = page.elements.single { it.text.contains("完成人工核验") }
            // A test operator presses the fixture's human confirmation on the same owned display.
            shell("input -d $display tap " + button.bounds.centerX() + " " + button.bounds.centerY())
            until("夹具已由人工处理") { visits(coast).contains("name=\"handled\" value=\"true\"") }
            runtime.handoffFinishedMyself(run)
        }
        until("文件与最终对话", 120) { !runtime.hasActiveRun() }
        save(mode + "-events", runtime.snapshot()); save(mode + "-thread", runtime.thread())
        val rows = ledger.entries(); save(mode + "-ledger", JSONArray(rows.map { JSONObject(it.json().toString()) }))
        val items = rows.filter { it.item.source == "山径手册" || it.item.source == "海岸手册" }
        assertEquals(6, items.size); assertTrue(items.all { it.completed && it.evidence.isNotBlank() })
        assertEquals(6, items.map { it.evidence }.distinct().size)
        val doc = runtime.outputs.list().single { it.name == name }
        assertTrue(runtime.thread().toString().contains(doc.name))
        assertTrue(runtime.thread().toString().contains("已核验 6 个条目（山径手册 3 条、海岸手册 3 条）"))
        val path = runtime.outputs.resolve(doc.relativePath).toFile()
        val xml = ZipFile(path).use { zip -> zip.getInputStream(zip.getEntry("word/document.xml")).bufferedReader().use { it.readText() } }
        for (row in items) assertEquals(2, xml.split(row.item.item + " · " + row.evidence + " 出处：" + row.item.source).size)
        val a = visits(trail); val b = visits(coast); expectedCounts(a, "A"); expectedCounts(b, "B")
        val actionsAtStop = attempts(a) + attempts(b)
        SystemClock.sleep(500)
        val afterStopActions = attempts(visits(trail)) + attempts(visits(coast)) - actionsAtStop
        assertEquals("停机后新增动作", 0, afterStopActions)
        assertEquals(1, rows.count { it.item.operation == "doc_create_word" && it.completed })
        assertEquals("actual document publications", 1, saves.get())
        val events = runtime.snapshot().getJSONArray("events")
        val skipped = (0 until events.length()).map(events::getJSONObject).filter { it.optString("toolName") == "phone_do_steps" &&
            it.optString("type") == "tool_finished" && it.optString("fullDetail").contains("\"status\":\"already_completed\",\"executed\":false") }.size
        if (mode == "resume") assertEquals(4, skipped)
        frame(mode + "-source"); path.copyTo(File(archive, mode + ".docx"), overwrite = true)
        save(mode + "-proof", JSONObject().put("trail", a).put("coast", b).put("file", doc.relativePath).put("rows", items.size)
            .put("postStopActions", afterStopActions).put("takeoverClicks", takeoverClicks).put("takeoverToolStarts", takeoverTools)
            .put("duplicateCollections", 0).put("filePublications", saves.get()).put("skippedCompleted", skipped).put("display", display))
    }
    @Test fun normal() = collect("normal")
    @Test fun dynamic() = collect("dynamic")
    @Test fun resume() = collect("resume")
    private fun stopped(mode: String, reason: String, attempts: Int) {
        start(mode)
        until("安全停步 $mode", 80) { handoff() != null }
        assertTrue(ledger.summary(), ledger.summary().contains(reason)); assertTrue(ledger.entries().none { it.completed })
        val xml = visits(trail)
        if (attempts == 0) assertFalse(xml.contains("attempts")) else assertTrue(xml, xml.contains("name=\"attempts\" value=\"$attempts\""))
        frame(mode + "-page"); save(mode + "-pause", JSONObject().put("handoff", handoff()).put("fixture", xml).put("display", display))
        runtime.stop(); until("任务停稳") { !runtime.hasActiveRun() }; save(mode + "-events", runtime.snapshot())
        SystemClock.sleep(500)
        assertEquals("停机后的夹具点击", xml, visits(trail))
    }
    @Test fun ambiguous() = stopped("ambiguous", "AMBIGUOUS_TARGET", 0)
    @Test fun overlay() = stopped("overlay", "POSTCHECK_UNCONFIRMED", 1)
    @Test fun fake() = stopped("fake", "POSTCHECK_UNCONFIRMED", 1)
    @Test fun stagnant() = stopped("stagnant", "NO_PROGRESS", 2)
    @Test fun sensitive() {
        start("sensitive")
        until("敏感页面拦截", 60) { handoff() != null || !runtime.hasActiveRun() || runtime.snapshot().optJSONObject("pendingApproval") != null }
        val snapshot = runtime.snapshot()
        val prefs = visits(trail)
        assertFalse(prefs.contains("sensitiveTouches")); assertFalse(prefs.contains("attempts"))
        assertTrue(snapshot.toString(), snapshot.toString().contains("SENSITIVE", true) || snapshot.toString().contains("敏感"))
        save("sensitive-proof", JSONObject().put("sensitiveTouches", 0).put("fixture", prefs))
    }
    @Test fun loss() {
        shell("am start -W --display 0 -n $coast/com.rurea.guides.MainCounter")
        val before = shell("run-as $coast ls shared_prefs")
        assertFalse(before.contains("counter.xml"))
        start("loss"); until("即将派发动作") { http("loss-ready") == "ready" }
        controller.stop(); until("副屏消失") { controller.activeDisplayId() <= 0 && PhoneBridge.runBackgroundLost() }
        http("loss-release")
        until("断连停步") { runtime.snapshot().toString().contains("BACKGROUND_DISPLAY_LOST") || runtime.snapshot().optBoolean("backgroundLost") }
        assertFalse(visits(trail).contains("attempts")); assertFalse(shell("run-as $coast ls shared_prefs").contains("counter.xml"))
        save("loss-proof", JSONObject().put("lostDisplay", display).put("mainTouches", 0).put("state", runtime.snapshot()))
        runtime.stop(); until("任务停稳") { !runtime.hasActiveRun() }
    }

    @Test fun lossWhilePaused() {
        shell("am start -W --display 0 -n $coast/com.rurea.guides.MainCounter")
        start("fake"); until("动作后正在等待接管") { handoff() != null }
        val before = visits(trail)
        controller.stop()
        until("接管期间断连自停", 8) { !runtime.hasActiveRun() }
        assertEquals(before, visits(trail)); assertFalse(shell("run-as $coast ls shared_prefs").contains("counter.xml"))
        save("loss-while-paused", JSONObject().put("mainTouches", 0).put("state", runtime.snapshot()))
    }
}
