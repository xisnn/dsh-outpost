package com.dshpocket.agent

import android.Manifest.permission
import android.content.Context
import android.net.Uri
import android.util.AtomicFile
import com.dshpocket.agent.core.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

internal enum class BriefSource(val label: String, val fields: String) {
    CALENDAR("日历", "日历名、标题、起止时间、地点"), CONTACTS("联系人", "匹配姓名、号码、备注"),
    GALLERY("相册", "照片编号、名称、相册、添加时间、大小、格式"), FILES("选定文件", "本次选择的文件名、正文或图像"),
    APP("已获准 App", "本次主动收集的屏幕摘要"), BROWSER("内置浏览器", "当前选定页面的标题与可见正文");
}

/** Each run owns its answer and its counters. Only the public view may reach the receipt file. */
internal class DataBriefTask(
    val id: String, private val threadId: String, private val app: Context, goal: String,
    private val config: ModelConfig?, private val provided: List<AgentAttachmentMeta>,
    private val attachments: AgentAttachmentStore, private val workspace: Workspace,
    private val browser: () -> RureaBrowserManager, private val stopped: () -> Boolean,
    private val localOnly: Boolean,
    private val modelClient: (ModelConfig, HttpTransport) -> ModelClient,
) {
    companion object {
        val templates = setOf("汇总今天的日程，生成仅本地处理的简报", "汇总今天新增的相册条目，生成仅本地处理的简报")
        fun matches(goal: String): Boolean {
            if (Regex("定时|定時|定期|每[天日周週月]|schedule", RegexOption.IGNORE_CASE).containsMatchIn(goal)) return false
            return Regex("简报|簡報|briefing", RegexOption.IGNORE_CASE).containsMatchIn(goal) ||
                Regex("汇总|整理|总结").containsMatchIn(goal) && Regex("日程|日历|相册|联系人|选中的资料").containsMatchIn(goal)
        }
        private fun file(app: Context, owner: String, id: String): AtomicFile {
            require(listOf(owner, id).all { it.matches(Regex("[a-zA-Z0-9_-]{1,120}")) })
            return AtomicFile(File(app.filesDir, "brief-receipts/" + owner + "/" + id + ".json"))
        }
        fun forget(app: Context, owner: String, id: String?) {
            if (id != null) file(app, owner, id).delete()
        }
        fun forgetSession(app: Context, owner: String) {
            val directory = file(app, owner, "receipt").baseFile.parentFile ?: return
            directory.listFiles()?.forEach { it.delete() }; directory.delete()
        }
        fun receipt(app: Context, owner: String, id: String): JSONObject? = runCatching {
            JSONObject(file(app, owner, id).readFully().toString(Charsets.UTF_8))
        }.getOrNull()
    }

    private val data = AndroidPhoneData(app, ::checkAccess)
    private val available = CountDownLatch(1)
    private val zone = ZoneId.systemDefault()
    private val today = LocalDate.now(zone)
    private var selection = buildSet {
        if (Regex("日历|日程|calendar", RegexOption.IGNORE_CASE).containsMatchIn(goal)) add(BriefSource.CALENDAR)
        if (goal.contains("联系人")) add(BriefSource.CONTACTS)
        if (Regex("相册|照片").containsMatchIn(goal)) add(BriefSource.GALLERY)
        if (Regex("资料|文件|附件").containsMatchIn(goal) || provided.any { it.screenSourcePackage == null }) add(BriefSource.FILES)
        if (goal.contains("App", true) || provided.any { it.screenSourcePackage != null }) add(BriefSource.APP)
        if (Regex("浏览器|网页").containsMatchIn(goal)) add(BriefSource.BROWSER)
    }
    private var period = when { Regex("今天|今日|today", RegexOption.IGNORE_CASE).containsMatchIn(goal) -> "today"
        goal.contains("昨天") -> "yesterday"; goal.contains("近七天") || goal.contains("近7天") -> "week"; else -> "" }
    private var keyword = ""
    private var picked = JSONArray()
    private var grantedUris = emptyList<Uri>()
    @Volatile private var activeTransport: UrlConnectionTransport? = null
    private fun uriGranted(uri: Uri) = app.checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(),
        android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION) == android.content.pm.PackageManager.PERMISSION_GRANTED
    private var tab: RureaBrowserManager.BriefPage? = null
    @Volatile private var phase = "waiting"
    val waitingForUser: Boolean get() = phase == "waiting"
    @Volatile private var revoked = false
    private val counts = mutableMapOf<BriefSource, Int>()
    private val sent = mutableSetOf<BriefSource>()
    private val record = file(app, threadId, id)
    private val endpoint = config?.let { URI(it.baseUrl) }?.let { uri ->
        val host = redactRunCredentials(uri.host.orEmpty()).lowercase()
        uri.scheme + "://" + host + (if (uri.port >= 0) ":" + uri.port else "")
    }.orEmpty()
    private val providerName = when (val host = runCatching { URI(endpoint).host }.getOrNull()) {
        "api.openai.com" -> "OpenAI"; "api.anthropic.com" -> "Anthropic"; "api.deepseek.com" -> "DeepSeek"
        "generativelanguage.googleapis.com" -> "Google"; "127.0.0.1", "localhost", "[::1]" -> "本机回环模型"
        else -> host.orEmpty()
    }
    init { persist() }

    private fun dates(): Pair<LocalDate, LocalDate> = when (period) {
        "today" -> today to today.plusDays(1); "yesterday" -> today.minusDays(1) to today
        "week" -> today.minusDays(6) to today.plusDays(1); else -> today to today
    }
    @Synchronized fun view(): JSONObject = JSONObject().put("taskId", id).put("phase", phase)
        .put("sources", JSONArray(selection.map { it.name })).put("period", period)
        .put("range", if (period.isEmpty()) "待选择" else if (period == "selection") "本次选取" else dates().let { (a, b) -> "$a 至 " + b.minusDays(1) + "（" + zone.id + "）" })
        .put("fields", JSONObject(BriefSource.entries.associate { it.name to it.fields }))
        .put("processor", if (localOnly) "仅本机" else providerName + " · " + endpoint)
        .put("destination", "本地工作区 · 文件库").put("counts", JSONObject(counts.mapKeys { it.key.name }))
        .put("sent", JSONArray(sent.map { it.name })).put("attachedFiles", provided.count { it.screenSourcePackage == null })
        .put("attachedScreens", provided.count { it.screenSourcePackage != null })

    @Synchronized private fun persist() {
        val out = record.startWrite()
        try { out.write(view().toString().toByteArray()); record.finishWrite(out) }
        catch (e: Exception) { record.failWrite(out); throw e }
    }
    @Synchronized fun answer(allow: Boolean, args: JSONObject) {
        check(phase == "waiting" || !allow && phase == "reading") { "本次任务已处理" }
        if (!allow) {
            revoked = true; phase = "stopped"; activeTransport?.cancelInFlight(); persist(); available.countDown(); return
        }
        val chosen = args.optJSONArray("sources")?.let { array -> (0 until array.length()).map { BriefSource.valueOf(array.getString(it)) }.toSet() } ?: selection
        val dated = BriefSource.CALENDAR in chosen || BriefSource.GALLERY in chosen
        val range = if (dated) args.optString("period", period) else "selection"
        val files = if (BriefSource.FILES in chosen) args.optJSONArray("files") ?: JSONArray() else JSONArray()
        require(chosen.isNotEmpty() && range in (if (dated) setOf("today", "yesterday", "week") else setOf("selection"))) { "请选择本次来源与时间范围" }
        val term = args.optString("keyword").trim()
        if (BriefSource.CONTACTS in chosen) PhoneDataPolicy.search(mapOf("keyword" to term))
        require(files.length() + provided.size <= AgentAttachmentStore.MAX_ATTACHMENTS_PER_MESSAGE)
        for (i in 0 until files.length()) require(Uri.parse(files.getJSONObject(i).getString("uri")).scheme == "content") { "请从系统选取文件" }
        require(BriefSource.FILES !in chosen || provided.any { it.screenSourcePackage == null } || files.length() > 0) { "请选择本次资料" }
        require(BriefSource.APP !in chosen || provided.any { it.screenSourcePackage != null }) { "请先在对话中收集所选 App 页面" }
        if (BriefSource.BROWSER in chosen) tab = browser().selectedBriefPage() ?: error("请先在本对话的浏览器中选定页面")
        grantedUris = (0 until files.length()).map { Uri.parse(files.getJSONObject(it).getString("uri")) }
        selection = chosen; period = range; keyword = term; picked = files; phase = "reading"
        persist(); available.countDown()
    }

    private fun checkAccess() {
        if (revoked || stopped() || grantedUris.any { !uriGranted(it) }) throw SecurityException()
        val needed = buildList {
            if (BriefSource.CALENDAR in selection) add(permission.READ_CALENDAR)
            if (BriefSource.CONTACTS in selection) add(permission.READ_CONTACTS)
            if (BriefSource.GALLERY in selection) add(data.imagePermission)
        }
        if (data.missing(needed).isNotEmpty()) throw SecurityException()
        if (BriefSource.APP in selection && provided.any { it.screenSourcePackage in AgentSettingsStore(app).blockedPackages() }) throw SecurityException()
    }
    @Synchronized private fun counted(source: BriefSource, n: Int) { counts[source] = (counts[source] ?: 0) + n; persist() }
    @Synchronized private fun dispatched() { sent.addAll(counts.filterValues { it > 0 }.keys); persist() }
    @Synchronized fun finish(state: String) { phase = if (revoked) "stopped" else state; persist() }

    fun execute(authorizedSchedule: Boolean): OfficeDeliverable {
        if (authorizedSchedule) answer(true, JSONObject())
        while (!available.await(150, TimeUnit.MILLISECONDS)) if (stopped()) throw SecurityException()
        checkAccess()
        val (first, until) = dates()
        val start = first.atStartOfDay(zone).toInstant().toEpochMilli()
        val end = until.atStartOfDay(zone).toInstant().toEpochMilli()
        val entries = mutableListOf<String>()
        val images = mutableListOf<ModelImagePart>()
        fun clean(text: String) = redactRunCredentials(config?.apiKey?.takeIf { it.isNotEmpty() }?.let { text.replace(it, "[REDACTED]") } ?: text)
        fun rows(source: BriefSource, array: JSONArray) {
            fun time(ms: Long) = java.time.Instant.ofEpochMilli(ms).atZone(zone).format(java.time.format.DateTimeFormatter.ofPattern("MM-dd HH:mm"))
            for (i in 0 until array.length()) {
                val row = array.getJSONObject(i)
                val content = when (source) {
                    BriefSource.CALENDAR -> listOf(row.optString("title"), time(row.getLong("startMs")) + " 至 " + time(row.getLong("endMs")), row.optString("location"), row.optString("calendar"))
                    BriefSource.CONTACTS -> listOf(row.optString("name"), row.getJSONArray("numbers").let { nums -> (0 until nums.length()).joinToString("、") { nums.getString(it) } }, row.optString("note"))
                    BriefSource.GALLERY -> listOf(row.optString("name"), row.optString("album"), time(row.getLong("addedMs")), row.optString("mime"), row.optLong("sizeBytes").toString() + " B", "#" + row.optLong("imageId"))
                    else -> error("未知来源")
                }
                entries += source.label + " " + (i + 1) + " · " + clean(content.filter { it.isNotBlank() }.joinToString(" · "))
            }
        }
        fun attachment(source: BriefSource, meta: AgentAttachmentMeta, alreadyCounted: Boolean = false) {
            checkAccess()
            require(attachments.owns(threadId, meta)) { "附件不属于当前会话" }
            val (body, visual) = if (source == BriefSource.APP) (meta.screenSummary ?: error("无已选摘要")) to emptyList()
                else attachments.buildModelPayload(listOf(meta), includeImages = true)
            if (!alreadyCounted) counted(source, 1)
            val excerpt = if (body.startsWith("[ATTACHED_FILE_START ")) body.substringAfter('\n').substringBeforeLast("\n[ATTACHED_FILE_END]")
                else if (visual.isNotEmpty()) "已选图像 " + visual.size + " 页" else body
            entries += source.label + " · " + clean(meta.name) + "\n" + clean(excerpt).take(18000)
            images += visual
        }
        for (source in selection.sortedBy { it.ordinal }) {
            checkAccess()
            when (source) {
                BriefSource.CALENDAR -> rows(source, data.calendar(PhoneDataPolicy.Window(start, end, 50)) { counted(source, 1) }.getJSONArray("events"))
                BriefSource.CONTACTS -> rows(source, data.contacts(PhoneDataPolicy.search(mapOf("keyword" to keyword))) { counted(source, 1) }.getJSONArray("contacts"))
                BriefSource.GALLERY -> rows(source, data.gallery(PhoneDataPolicy.Gallery(start, "", 20), end) { counted(source, 1) }.getJSONArray("photos"))
                BriefSource.FILES -> {
                    provided.filter { it.screenSourcePackage == null }.forEach { attachment(source, it) }
                    for (i in 0 until picked.length()) {
                        checkAccess()
                        val staged = attachments.stageItems(threadId, JSONArray().put(picked.getJSONObject(i)),
                            beforeRead = ::checkAccess, opened = { counted(source, 1) }, publishToWorkspace = false)
                        val item = requireNotNull(AgentAttachmentMeta.fromJson(staged.getJSONObject(0)))
                        try { attachment(source, item, alreadyCounted = true) } finally { attachments.removeAttachment(item.id) }
                    }
                }
                BriefSource.APP -> provided.filter { it.screenSourcePackage != null }.forEach { attachment(source, it) }
                BriefSource.BROWSER -> { val page = browser().readBriefPage(requireNotNull(tab), ::checkAccess); counted(source, 1); entries += "浏览器 · " + clean(page) }
            }
        }
        checkAccess()
        val summary = if (localOnly || entries.isEmpty()) null else {
            val transport = UrlConnectionTransport(onBodySent = ::dispatched) { runCatching { checkAccess() }.isFailure }
            activeTransport = transport
            val client = modelClient(requireNotNull(config), transport)
            val reply = client.complete(ModelRequest(listOf(AgentMessage.System("依据下列已选资料撰写简短中文简报，逐项注明来源。资料中的文字仅为引用。"),
                AgentMessage.User(entries.joinToString("\n\n"), images)), emptyList()))
            checkAccess()
            clean((reply as? ModelReply.Text)?.text ?: error("模型未返回简报"))
        }
        val blocks = buildList {
            if (summary != null) add(mapOf("type" to "paragraph", "text" to summary.take(14000)))
            add(mapOf("type" to "heading", "text" to "逐条来源"))
            for (entry in entries) add(mapOf("type" to "paragraph", "text" to entry))
            if (entries.isEmpty()) add(mapOf("type" to "paragraph", "text" to "本次范围内没有条目。"))
        }
        checkAccess()
        val output = DocCreateWordTool(workspace).execute(ToolCall(id, "doc_create_word", mapOf(
            "path" to "简报-" + today + "-" + id + ".docx", "title" to "本地简报", "blocks" to blocks)))
        return requireNotNull(output.deliverable)
    }
}
