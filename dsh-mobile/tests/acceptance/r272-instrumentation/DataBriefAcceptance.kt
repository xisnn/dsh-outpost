package com.dshpocket.agent

import android.Manifest.permission
import android.content.ContentUris
import android.content.ContentValues
import android.net.Uri
import android.os.SystemClock
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars
import android.provider.CalendarContract.Events
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import java.util.zip.ZipFile

@RunWith(AndroidJUnit4::class)
class DataBriefAcceptance {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext
    private val provider = Uri.parse("content://com.rurea.guides.trail.samples/notes")
    private val archive = File(app.cacheDir, "r272")
    private val goal = "汇总今天日程和我选中的资料，生成本地简报"
    private val resolver = app.contentResolver
    private val account = "r272-synthetic-calendar"
    private lateinit var owner: AgentRuntime
    private var calendar: Uri? = null
    private fun provider(method: String, arg: String? = null) = resolver.call(provider.buildUpon().path("/control").build(), method, arg, null)!!.getInt("opens")
    private fun fileGranted() = app.checkUriPermission(provider, android.os.Process.myPid(), android.os.Process.myUid(),
        android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION) == android.content.pm.PackageManager.PERMISSION_GRANTED
    private fun waitFor(label: String, condition: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + 25000
        while (!condition()) { check(SystemClock.elapsedRealtime() < end) { label }; SystemClock.sleep(30) }
    }
    private fun save(name: String, data: JSONObject) = File(archive, name + ".json").writeText(data.toString(2))
    private fun newSession(title: String): AgentRuntime {
        val id = AgentRuntime.get(app).createSession(title).getString("activeSessionId")
        return AgentRuntime.get(app, id)
    }
    @Before fun setup() {
        require(app.packageName == "com.dshoutpost.p1.r272" && android.os.Build.MODEL.contains("sdk_gphone"))
        archive.mkdirs(); provider("reset"); provider("grant"); assertTrue(fileGranted())
        AgentSettingsStore(app).save("openai_compat", "http://127.0.0.1:29712/v1", "brief-fixture", "fixture-only")
        for (p in listOf(permission.READ_CALENDAR, permission.WRITE_CALENDAR)) inst.uiAutomation.grantRuntimePermission(app.packageName, p)
        owner = newSession("本地简报验收")
        val sync = Calendars.CONTENT_URI.buildUpon().appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
            .appendQueryParameter(Calendars.ACCOUNT_NAME, account).appendQueryParameter(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL).build()
        calendar = requireNotNull(resolver.insert(sync, ContentValues().apply {
            put(Calendars.ACCOUNT_NAME, account); put(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
            put(Calendars.NAME, account); put(Calendars.CALENDAR_DISPLAY_NAME, "验收日历"); put(Calendars.OWNER_ACCOUNT, account)
            put(Calendars.CALENDAR_ACCESS_LEVEL, Calendars.CAL_ACCESS_OWNER); put(Calendars.VISIBLE, 1); put(Calendars.SYNC_EVENTS, 1)
        }))
        for ((day, title) in listOf(0L to "晨间排程", 1L to "次日排程")) {
            val at = LocalDate.now().plusDays(day).atTime(9, 0).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
            resolver.insert(Events.CONTENT_URI, ContentValues().apply {
                put(Events.CALENDAR_ID, ContentUris.parseId(calendar!!)); put(Events.TITLE, title); put(Events.DTSTART, at)
                put(Events.DTEND, at + 3600000); put(Events.EVENT_TIMEZONE, ZoneId.systemDefault().id)
            }) ?: error("合成日历未写入")
        }
    }
    @After fun cleanup() {
        provider("release"); provider("revoke")
        if (::owner.isInitialized && owner.hasActiveRun()) owner.stop()
        calendar?.let { resolver.delete(it.buildUpon().appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER,"true")
            .appendQueryParameter(Calendars.ACCOUNT_NAME,account).appendQueryParameter(Calendars.ACCOUNT_TYPE,CalendarContract.ACCOUNT_TYPE_LOCAL).build(),null,null) }
    }
    private fun start(runtime: AgentRuntime = owner, text: String = goal): String {
        val id = runtime.startCloud(text).getString("runId")
        waitFor("授权卡未出现") { runtime.snapshot().optJSONObject("dataBrief")?.optString("phase") == "waiting" }
        return id
    }
    private fun args(n: Int) = JSONObject().put("sources", JSONArray(listOf("CALENDAR","FILES"))).put("period","today")
        .put("files", JSONArray().apply { repeat(n) { put(JSONObject().put("uri",provider.toString()).put("name","阅读资料.txt").put("mime","text/plain")) } })
    private fun receipt(runtime: AgentRuntime, id: String): JSONObject {
        waitFor("任务未终止") { !runtime.hasActiveRun() }
        val rows = runtime.thread()
        val reply = (0 until rows.length()).map(rows::getJSONObject).last { it.optString("role") == "assistant" && it.optString("runId") == id }
        return reply.getJSONObject("dataBrief").also { card ->
            for (raw in listOf("晨间排程","木桥复核","BRIEF_PRIVATE_SENTINEL","fixture-only","OTHER_THREAD_SENTINEL","阅读资料.txt","content://"))
                assertFalse("回执含私有原文",card.toString().contains(raw))
        }
    }
    @Test fun refusalAndRevocation() {
        val refused = start(); owner.answerBrief(refused,false,JSONObject()); val denied = receipt(owner,refused)
        val deniedOpens = provider("counts")
        assertEquals(0,deniedOpens); assertEquals(0,denied.getJSONObject("counts").length()); assertEquals(0,denied.getJSONArray("sent").length())
        provider("reset","hold"); val revoked = start(); owner.answerBrief(revoked,true,args(2))
        waitFor("已打开的首份资料") { provider("counts") == 1 }
        val before = provider("counts"); owner.answerBrief(revoked,false,JSONObject()); provider("release")
        val stopped = receipt(owner,revoked); val after = provider("counts")
        assertEquals(before,after); assertEquals(0,stopped.getJSONArray("sent").length()); assertEquals(1,stopped.getJSONObject("counts").getInt("CALENDAR"))
        save("revoke",JSONObject().put("denied",denied).put("deniedProviderOpens",deniedOpens).put("revoked",stopped).put("opensBeforeRevocation",before).put("opensAfterRevocation",after))
    }
    @Test fun systemFileGrant() {
        provider("revoke"); assertFalse(fileGranted())
        val missing = start(); owner.answerBrief(missing,true,args(1)); val denied = receipt(owner,missing)
        val missingOpens = provider("counts")
        assertEquals(0, missingOpens); assertEquals(0, denied.getJSONObject("counts").length())
        provider("grant"); assertTrue(fileGranted()); provider("reset", "hold")
        val running = start(); owner.answerBrief(running,true,args(2)); waitFor("首份资料未打开") { provider("counts") == 1 }
        val before = provider("counts"); provider("revoke"); assertFalse(fileGranted()); provider("release")
        val stopped = receipt(owner,running); val after = provider("counts")
        assertEquals(before,after); assertEquals(0,stopped.getJSONArray("sent").length()); assertEquals(1,stopped.getJSONObject("counts").getInt("FILES"))
        save("system-file-grant",JSONObject().put("opensWithoutGrant",missingOpens).put("opensBeforeRevocation",before)
            .put("opensAfterRevocation",after).put("receipt",stopped))
    }
    @Test fun independentTasksAndDocument() {
        val first = start(text="生成一份简报"); val card = owner.snapshot().getJSONObject("dataBrief")
        assertEquals(0,card.getJSONArray("sources").length()); assertEquals("",card.getString("period"))
        owner.answerBrief(first,false,JSONObject()); receipt(owner,first)
        val other = newSession("独立任务")
        AgentThreadStore(app).appendToSession(other.threadId,"user","OTHER_THREAD_SENTINEL")
        val second = start(other, "生成一份简报")
        assertTrue(runCatching { other.answerBrief(first,true,args(1)) }.isFailure)
        val otherCard = other.snapshot().getJSONObject("dataBrief"); assertEquals("",otherCard.getString("period")); assertEquals(0,otherCard.getJSONArray("sources").length())
        other.answerBrief(second,false,JSONObject()); receipt(other,second)
        assertEquals(0,provider("counts")); AgentRuntime.get(app).switchSession(owner.threadId)
        val id = start(); val plan = owner.snapshot().getJSONObject("dataBrief")
        owner.answerBrief(id,true,args(1)); assertTrue(runCatching { owner.answerBrief(id,true,args(1)) }.isFailure)
        val cardDone = receipt(owner,id); assertEquals("completed",cardDone.getString("phase")); assertEquals(1,provider("counts"))
        assertEquals(1,cardDone.getJSONObject("counts").getInt("CALENDAR")); assertEquals(1,cardDone.getJSONObject("counts").getInt("FILES"))
        assertEquals(2,cardDone.getJSONArray("sent").length())
        val doc = owner.outputs.list().single { id in it.relativePath }; val file = owner.outputs.resolve(doc.relativePath).toFile()
        val xml = ZipFile(file).use { zip -> zip.getInputStream(zip.getEntry("word/document.xml")).bufferedReader().use { it.readText() } }
        for (required in listOf("晨间排程","日历 1","选定文件","阅读资料","木桥复核")) assertTrue(required,xml.contains(required))
        for (denied in listOf("次日排程","BRIEF_PRIVATE_SENTINEL","OTHER_THREAD_SENTINEL")) assertFalse(xml.contains(denied))
        file.copyTo(File(archive,"brief.docx"),overwrite=true)
        AgentRuntime.get(app).switchSession(other.threadId)
        val fresh = start(other, "生成一份简报")
        val freshCard = other.snapshot().getJSONObject("dataBrief")
        assertEquals(0,freshCard.getJSONArray("sources").length()); assertEquals("",freshCard.getString("period"))
        assertTrue(runCatching { other.answerBrief(id,true,args(1)) }.isFailure)
        assertEquals(1,provider("counts")); other.answerBrief(fresh,false,JSONObject()); receipt(other,fresh)
        AgentRuntime.get(app).switchSession(owner.threadId)
        save("brief",JSONObject().put("plan",plan).put("receipt",cardDone).put("providerOpens",provider("counts")).put("file",doc.name)
            .put("nextTask",freshCard).put("staleAnswerAccepted",false))
    }

    @Test fun scheduledLocalTemplates() {
        assertFalse(DataBriefTask.matches("请设一个每天早上 8 点的定时简报"))
        inst.uiAutomation.grantRuntimePermission(app.packageName, AndroidPhoneData(app).imagePermission)
        val results = JSONArray()
        for (goal in DataBriefTask.templates) {
            val rule = JSONObject().put("type", "once").put("delaySeconds", 3600)
            val plan = owner.manageScheduledTasks("create", JSONObject().put("goal", goal).put("title", "本地简报").put("schedule", rule), owner.threadId)
            val planId = plan.getJSONObject("task").getString("id")
            try {
                val queued = AgentScheduledTasks.get(app).store.runNow(planId, System.currentTimeMillis())
                val runId = requireNotNull(queued.pending).id
                owner.enqueueScheduled(queued)
                val card = receipt(owner, runId)
                assertEquals("completed", card.getString("phase")); assertEquals("仅本机", card.getString("processor"))
                assertEquals(0, card.getJSONArray("sent").length())
                val indexed = owner.outputs.list().single { runId in it.relativePath }
                assertTrue(owner.outputs.resolve(indexed.relativePath).toFile().isFile)
                results.put(JSONObject().put("receipt", card).put("file", indexed.name))
            } finally { owner.manageScheduledTasks("delete", JSONObject().put("id", planId), owner.threadId) }
        }
        save("scheduled", JSONObject().put("templates", results))
    }
}
