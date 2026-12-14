package com.dshpocket.agent

import android.content.Context
import com.dshpocket.agent.core.AgentMessage
import com.dshpocket.agent.core.ContextCompactor
import com.dshpocket.agent.core.FileRunStore
import com.dshpocket.agent.core.OfficeDeliverable
import com.dshpocket.agent.core.ResearchCollector
import com.dshpocket.agent.core.StorageMigrator
import com.dshpocket.agent.core.ThreadMessageDeletionPolicy
import com.dshpocket.agent.core.ThreadMessageRef
import com.dshpocket.agent.core.TokenEstimator
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

data class AgentThreadMessage(
    val role: String,
    val text: String,
    val at: Long,
    val attachments: List<AgentAttachmentMeta> = emptyList(),
    val deliverables: List<OfficeDeliverable> = emptyList(),
    val runId: String? = null,
    val steerStatus: String? = null,
    val miniApps: List<JSONObject> = emptyList(),
    val anchor: String = UUID.randomUUID().toString(),
    val childId: String? = null,
    val clockLabel: String? = null,
    val excludeFromMemory: Boolean = false,
    /**
     * R27.12：这一轮**实际发给模型**的用户文本（不含时间后缀）。
     *
     * 界面展示的 [text] 可能与发给模型的字节不同（无人值守的「定时任务 ·」前缀、
     * 12k 截断、附件说明、召回的主题卡、插话 checkpoint）。跨轮回放必须还原真实字节，
     * 否则整段历史前缀缓存失效。
     *
     * 只作模型回放：UI 聊天列表、全文搜索 [ChatIndex] 与伙伴做梦仍然只读干净的 [text]，
     * 绝不展示或沉淀这些段落。
     */
    val modelContext: String? = null,
)

internal fun modelTimeSuffix(label: String?) = com.dshpocket.agent.core.ModelUserText.timeSuffix(label)

/**
 * R27.12：把一轮的用户文本拼成**发给模型**的最终字节。
 *
 * 唯一实现在 agent-core 的 [com.dshpocket.agent.core.ModelUserText] —— 写侧（AgentRuntime 发请求）
 * 与回放侧（本文件读回 prior）共用同一份拼装逻辑，保证 Turn N 发送给模型的 User 消息
 * === Turn N+1 的 prior[k]，逐字节一致。
 */
internal fun composeModelUserText(
    body: String,
    appendix: String = "",
    recalled: String = "",
    checkpoint: String = "",
    clockLabel: String? = null,
): String = com.dshpocket.agent.core.ModelUserText.compose(body, appendix, recalled, checkpoint, clockLabel)

internal fun deliverablesJson(items: List<OfficeDeliverable>): JSONArray = JSONArray().apply {
    for (item in items) put(JSONObject(item.toJsonString()))
}

/**
 * Multi-session local conversation store (schema v2).
 *
 * Each session holds user goals, assistant final answers, optional rolling
 * compaction summary of older evicted turns, and a preferred model profile id.
 * Persists via fd.sync() atomic swaps without breaking schema v2 compatibility.
 */
class AgentThreadStore(context: Context, private val writable: Boolean = true) {
    private val file = File(context.applicationContext.filesDir, StorageMigrator.THREAD_FILE)
    private val quarantined = LinkedHashSet<String>()
    private val app = context.applicationContext
    private val index = ChatIndex(app)
    private val mcpCredentials = AgentMcpStore(app)
    private val voiceCredentials = VoiceProfileStore(app)
    private var credentialVersion = ""
    private var exclusions: List<String> = emptyList()

    private fun exclusionsMetadata() = (AgentSettingsStore(app).searchExclusions() + mcpCredentials.searchExclusions() +
        voiceCredentials.searchExclusions()).sortedBy { it.ciphertext }

    private fun stamp(entries: List<SearchExclusion>): String {
        val bytes = java.security.MessageDigest.getInstance("SHA-256").digest(entries.joinToString(";") { it.ciphertext }.toByteArray())
        return android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
    }

    private fun updateExclusions() {
        val entries = exclusionsMetadata()
        val version = stamp(entries)
        if (version == credentialVersion) return
        exclusions = entries.flatMap { it.values() }.filter(String::isNotEmpty).distinct()
        credentialVersion = version
    }

    @Synchronized fun memoryPolicy(): Pair<String, (String) -> Boolean> {
        updateExclusions()
        val secrets = exclusions
        return credentialVersion to { text -> com.dshpocket.agent.core.ChatSearchText.safe(text) && secrets.none(text::contains) }
    }

    @Synchronized fun journalFilter(): (String) -> Boolean {
        updateExclusions()
        val secrets = exclusions
        return { text -> com.dshpocket.agent.core.ChatSearchText.safeJournalLabel(text) && secrets.none(text::contains) }
    }

    @Synchronized fun summaryFilter(): (String) -> Boolean {
        updateExclusions()
        val secrets = exclusions
        return { text -> com.dshpocket.agent.core.ChatSearchText.safeQuote(text) && secrets.none(text::contains) }
    }

    private fun searchable(text: String) = com.dshpocket.agent.core.ChatSearchText.safe(text) && exclusions.none(text::contains)

    private fun outputPathSearchable(path: String) = exclusions.none(path::contains) &&
        com.dshpocket.agent.core.ChatSearchText.safeOutputPath(path, ::searchable)

    @Synchronized internal fun safeOutputPath(path: String): Boolean {
        updateExclusions()
        return outputPathSearchable(path)
    }

    @Synchronized internal fun acceptsDeliverable(file: OfficeDeliverable): Boolean {
        updateExclusions()
        return outputPathSearchable(file.relativePath) && searchable(file.name) && searchable(file.summary)
    }

    private data class SessionRecord(
        val id: String,
        var title: String,
        val createdAt: Long,
        var updatedAt: Long,
        val messages: MutableList<AgentThreadMessage>,
        var compactedSummary: String? = null,
        var compactedCount: Int = 0,
        var compactedAt: Long? = null,
        var preferredProfileId: String? = null,
        var project: String? = null,
        val buddyId: String? = null,
        val parentId: String? = null,
        var avatar: String = "leaf",
        val compactedAttachmentIds: MutableSet<String> = mutableSetOf(),
        val archived: MutableList<AgentThreadMessage> = mutableListOf(),
        val systemInbox: Boolean = false,
        val excludeFromMemory: Boolean = false,
    )

    private data class ThreadState(
        var activeSessionId: String,
        val sessions: MutableList<SessionRecord>,
        var revision: String = "legacy",
        var privacyVersion: String = "",
    )

    private var selectedId: String? = null
    private val indexRetry = android.os.Handler(android.os.Looper.getMainLooper())
    private val repair = Runnable { java.util.concurrent.ForkJoinPool.commonPool().execute { runCatching { repairSearchIndex() } } }
    private var sourceRevision = ""
    private data class Metadata(val owner: String?, val parent: String?, val title: String, val project: String?, val profile: String?,
        val systemInbox: Boolean = false, val excludeFromMemory: Boolean = false)
    private var sessionMetadata = emptyMap<String, Metadata>()
    private fun metadata(): Map<String, Metadata> {
        if (sourceRevision.isEmpty()) loadState()
        return sessionMetadata
    }
    private fun remember(state: ThreadState) {
        if (sourceRevision == state.revision) return
        selectedId = state.activeSessionId
        sourceRevision = state.revision
        sessionMetadata = state.sessions.associate { it.id to Metadata(it.buddyId, it.parentId, it.title, it.project, it.preferredProfileId, it.systemInbox, it.excludeFromMemory) }
    }

    @Synchronized
    fun activeSessionId(): String = selectedId ?: loadState().activeSessionId.also { selectedId = it }

    @Synchronized
    fun recordModelAttempt(session: String, attempt: com.dshpocket.agent.core.ModelAttempt) {
        if (writable && hasSession(session)) index.addAttempt(session, attempt)
    }

    @Synchronized
    fun answerIn(origin: String, id: String): String? = loadState().sessions.find { it.id == origin }
        ?.messages?.lastOrNull { it.runId == id && it.role == "assistant" }?.text

    @Synchronized
    fun projectOf(id: String?) = metadata()[id]?.project

    @Synchronized
    fun bindProject(id: String, name: String) {
        val state = loadState()
        val session = activeSession(state)
        require(session.id == id && session.project == null) { "对话或项目已更改，请刷新" }
        require(name.isNotBlank() && name.length <= 80 && name.none { it.isISOControl() }) { "项目名称须为 1 至 80 个字符" }
        session.project = name.trim()
        saveState(state)
    }

    @Synchronized
    fun titleOf(id: String): String? = metadata()[id]?.title

    @Synchronized
    fun hasSession(sessionId: String): Boolean = metadata().containsKey(sessionId)

    @Synchronized
    fun priorMessagesIn(
        sessionId: String,
        attachmentStore: AgentAttachmentStore?,
        outputAvailable: (String) -> Boolean = { true },
    ): List<AgentMessage> = loadState().sessions.firstOrNull { it.id == sessionId }
        ?.let { priorMessagesForSession(it, attachmentStore, outputAvailable) }.orEmpty()

    @Synchronized
    internal fun hasDeliverable(sessionId: String, relativePath: String): Boolean {
        val session = loadState().sessions.firstOrNull { it.id == sessionId } ?: return false
        return (session.messages.asSequence() + session.archived.asSequence()).any { message ->
            message.role == "assistant" && message.deliverables.any { it.relativePath == relativePath }
        }
    }

    @Synchronized
    fun list(): List<AgentThreadMessage> {
        val state = loadState()
        return activeSession(state).messages.toList()
    }

    @Synchronized
    fun append(role: String, text: String, attachments: List<AgentAttachmentMeta> = emptyList()) {
        appendToSession(null, role, text, attachments)
    }

    @Synchronized
    fun appendToSession(
        sessionId: String?,
        role: String,
        text: String,
        attachments: List<AgentAttachmentMeta> = emptyList(),
        deliverables: List<OfficeDeliverable> = emptyList(),
        runId: String? = null,
        steerStatus: String? = null,
        miniApps: List<JSONObject> = emptyList(),
        childId: String? = null,
        clockLabel: String? = null,
        excludeFromMemory: Boolean = false,
        modelContext: String? = null,
        publicationAnchor: String? = null,
    ) {
        if (role !in setOf("user", "assistant", "voice_marker")) return
        val clean = text.trim()
        val files = if (role == "assistant") deliverables.takeLast(FileRunStore.MAX_REFERENCES) else emptyList()
        if (clean.isEmpty() && attachments.isEmpty() && files.isEmpty() && miniApps.isEmpty()) return
        val state = loadState()
        val target = if (sessionId == null) activeSession(state) else {
            state.sessions.firstOrNull { it.id == sessionId } ?: return
        }
        if (target.systemInbox) return
        if (role == "assistant" && runId != null && target.messages.any { it.role == role && it.runId == runId }) return
        if (publicationAnchor != null && hasPublication(target, publicationAnchor)) return
        val now = System.currentTimeMillis()
        if (role == "user" && target.messages.none { it.role != "voice_marker" } && target.title == NEW_SESSION_TITLE) {
            val firstLine = clean.lineSequence().firstOrNull()?.trim().orEmpty()
            val titleSource = firstLine.ifEmpty {
                attachments.firstOrNull()?.name?.let { "附件：$it" }.orEmpty()
            }
            if (titleSource.isNotEmpty()) {
                target.title = titleSource.take(AUTO_TITLE_MAX_CHARS)
            }
        }
        val end = if (runId != null && role != "voice_marker") target.messages.indexOfFirst {
            it.role == "voice_marker" && it.runId == runId
        } else -1
        val source = childId?.let { child -> state.sessions.singleOrNull { it.id == child && it.parentId == target.id && it.buddyId == target.buddyId } }
        if (childId != null && source == null) return
        val full = AgentThreadMessage(role, clean, now, attachments, files, runId, steerStatus, miniApps, childId = childId, clockLabel = clockLabel, modelContext = modelContext?.takeIf { it.isNotBlank() })
        val prompts = (target.messages.asReversed().asSequence() + target.archived.asReversed().asSequence()).filter { it.role == "user" }
        val prompt = if (role == "assistant") (runId?.let { id -> prompts.firstOrNull { it.runId == id } } ?: prompts.firstOrNull()) else null
        val sensitive = excludeFromMemory || files.any { !outputPathSearchable(it.relativePath) } || fields(target.id, full).filter(String::isNotBlank).any { !searchable(it) } ||
            (prompt?.excludeFromMemory == true) || (role == "assistant" && runId != null && prompts.any { it.runId == runId && it.excludeFromMemory }) ||
            (source != null && (source.archived + source.messages).lastOrNull { it.role == "assistant" && it.runId == runId }?.excludeFromMemory != false)
        // A private turn must not leave its original prompt, attachment appendix, recalls, or
        // dynamic context in a second plaintext field. Redaction at replay time is too late.
        val message = if (sensitive && childId != null) privateReceipt(full) else full.copy(
            text = clean.take(12_000),
            anchor = publicationAnchor ?: full.anchor,
            excludeFromMemory = sensitive,
            modelContext = full.modelContext.takeUnless { sensitive },
        )
        target.messages.add(if (end < 0) target.messages.size else end, message)
        trimSessionMessages(target, now)
        target.updatedAt = now
        saveState(state)
    }

    @Synchronized
    fun deleteMessage(index: Int, role: String, at: Long): Pair<AgentThreadMessage, Set<String>> {
        val state = loadState()
        val active = activeSession(state)
        val otherRetained = buildSet {
            addAll(active.compactedAttachmentIds)
            for (session in state.sessions) {
                if (session.id == active.id) continue
                addAll(session.compactedAttachmentIds)
                for (msg in session.messages) msg.attachments.mapTo(this) { it.id }
            }
        }
        val refs = active.messages.map { msg ->
            ThreadMessageRef(
                role = msg.role,
                at = msg.at,
                attachmentIds = msg.attachments.mapTo(mutableSetOf()) { it.id },
            )
        }
        val plan = ThreadMessageDeletionPolicy.plan(refs, index, role, at, otherRetained)
            ?: throw IllegalArgumentException("MESSAGE_NOT_FOUND")
        val removed = active.messages.removeAt(plan.targetIndex)
        active.updatedAt = System.currentTimeMillis()
        saveState(state)
        return removed to plan.orphanAttachmentIds
    }

    @Synchronized
    fun clear() {
        val state = loadState()
        val active = activeSession(state)
        active.messages.clear()
        active.archived.clear()
        active.compactedAttachmentIds.clear()
        active.compactedSummary = null
        active.compactedCount = 0
        active.compactedAt = null
        active.updatedAt = System.currentTimeMillis()
        saveState(state)
        index.clearUsage(active.id)
    }

    @Synchronized
    fun attachmentIdsBySession(): Map<String, Set<String>> = loadState().sessions.associate { session ->
        session.id to buildSet {
            addAll(session.compactedAttachmentIds)
            for (message in session.messages) message.attachments.mapTo(this) { it.id }
        }
    }

    @Synchronized
    fun priorMessages(attachmentStore: AgentAttachmentStore? = null): List<AgentMessage> =
        priorMessagesForSession(activeSession(loadState()), attachmentStore)

    @Synchronized
    fun appendQuickInbox(card: com.dshpocket.agent.core.FloatingQuickCard, sourceLabel: String, requestId: String) {
        if (!writable) return
        val message = ResearchCollector.floatingMessage(card, sourceLabel, requestId)
        val state = loadState()
        val now = System.currentTimeMillis()
        val inbox = state.sessions.firstOrNull { it.id == message.sessionId && it.systemInbox } ?: SessionRecord(
            id = message.sessionId, title = QUICK_INBOX_TITLE, createdAt = now, updatedAt = now,
            messages = mutableListOf(), avatar = "inbox", systemInbox = true, excludeFromMemory = true,
        ).also(state.sessions::add)
        if (hasPublication(inbox, message.anchor)) return
        if (inbox.messages.size >= MAX_MESSAGES) inbox.archived += inbox.messages.removeAt(0)
        inbox.messages += AgentThreadMessage("assistant", message.text, now, anchor = message.anchor,
            excludeFromMemory = message.excludeFromMemory)
        inbox.updatedAt = now
        saveState(state)
    }

    private fun hasPublication(session: SessionRecord, anchor: String): Boolean =
        (session.messages.asSequence() + session.archived.asSequence()).any { it.anchor == anchor }

    data class CompactionInput(val sessionId: String, val summary: String?, val messages: List<AgentThreadMessage>, val privacyVersion: String)

    @Synchronized
    fun compactionContext(sessionId: String): CompactionInput {
        val state = loadState()
        val session = state.sessions.first { it.id == sessionId }
        return CompactionInput(sessionId, session.compactedSummary, session.messages.toList(), state.privacyVersion)
    }

    @Synchronized
    fun applyCompactionSummary(input: CompactionInput, summary: String, keepRecent: Int): Int {
        val cleanSummary = summary.trim().take(MAX_SUMMARY_CHARS)
        if (cleanSummary.isEmpty()) return 0
        val state = loadState()
        val target = state.sessions.firstOrNull { it.id == input.sessionId }
        check(input.privacyVersion == state.privacyVersion && target != null && target.compactedSummary == input.summary && target.messages.size == input.messages.size &&
            target.messages.indices.all { i -> messageJson(target.messages[i]).toString() == messageJson(input.messages[i]).toString() }) { "THREAD_CHANGED" }
        val kept = keepRecent.coerceAtLeast(2)
        val turns = target.messages.withIndex().filter { it.value.role != "voice_marker" }
        if (turns.size <= kept) return 0
        val dropCount = turns.size - kept
        repeat(turns[dropCount - 1].index + 1) {
            val removed = target.messages.removeAt(0)
            target.archived += removed
            removed.attachments.mapTo(target.compactedAttachmentIds) { it.id }
        }
        val now = System.currentTimeMillis()
        target.compactedSummary = cleanSummary
        target.compactedCount += dropCount
        target.compactedAt = now
        target.updatedAt = now
        saveState(state)
        return dropCount
    }

    @Synchronized
    fun setPreferredProfile(sessionId: String?, profileId: String?): JSONObject {
        val state = loadState()
        val target = if (sessionId == null) activeSession(state) else state.sessions.firstOrNull { it.id == sessionId }
            ?: throw IllegalArgumentException("SESSION_DELETED")
        target.preferredProfileId = profileId?.trim()?.takeIf { it.isNotEmpty() }
        saveState(state)
        return buildSessionsStateJson(state)
    }

    @Synchronized
    fun preferredProfileId(sessionId: String? = null): String? {
        return metadata()[sessionId ?: activeSessionId()]?.profile
    }

    @Synchronized
    fun json(): JSONArray = JSONArray().apply {
        for (item in list()) {
            put(
                JSONObject()
                    .put("role", item.role)
                    .put("text", item.text)
                    .put("at", item.at)
                    .put(
                        "attachments",
                        JSONArray().apply {
                            for (att in item.attachments) put(att.toJson())
                        },
                    )
                    .putDeliveryFields(item),
            )
        }
    }

    @Synchronized
    fun sessionsStateJson(): JSONObject = buildSessionsStateJson(loadState())

    @Synchronized
    fun createSession(title: String? = null, buddyId: String? = null, parentId: String? = null,
                      id: String = "s-" + UUID.randomUUID().toString().take(8), avatar: String = "leaf"): JSONObject {
        val state = loadState()
        if (buddyId == null && state.sessions.count { it.buddyId == null } >= MAX_SESSIONS) {
            throw IllegalArgumentException("SESSION_LIMIT_REACHED")
        }
        require(state.sessions.none { it.id == id })
        if (parentId != null) require(state.sessions.any { it.id == parentId && it.buddyId == buddyId && it.parentId == null })
        val cleanTitle = title?.trim()?.take(MAX_TITLE)?.ifEmpty { null } ?: NEW_SESSION_TITLE
        val now = System.currentTimeMillis()
        val created = SessionRecord(
            id = id, buddyId = buddyId, parentId = parentId, avatar = avatar,
            title = cleanTitle,
            createdAt = now,
            updatedAt = now,
            messages = mutableListOf(),
        )
        state.sessions += created
        if (parentId == null) state.activeSessionId = created.id
        saveState(state)
        return buildSessionsStateJson(state)
    }

    @Synchronized
    fun buddyOf(id: String): String? = metadata()[id]?.owner

    @Synchronized fun ownerSessions(owner: String?): List<String> = metadata().filterValues { it.owner == owner }.keys.toList()

    /** Restore just the identities needed for private skill bindings on a new device. */
    @Synchronized internal fun restoreSkillOwners(owners: Map<String, String>) {
        if (owners.isEmpty()) return
        val state = loadState()
        val missing = owners.filterKeys { id -> state.sessions.none { it.id == id } }
        if (missing.isEmpty()) return
        val now = System.currentTimeMillis()
        missing.forEach { (id, name) ->
            state.sessions += SessionRecord(id = id, buddyId = id, title = name, avatar = "leaf", createdAt = now,
                updatedAt = now, messages = mutableListOf())
        }
        saveState(state)
    }
    @Synchronized fun mainlines(): List<String> = metadata().filterValues { it.owner != null && it.parent == null }.keys.toList()
    @Synchronized fun parentOf(id: String): String? = metadata()[id]?.parent
    @Synchronized fun editBuddy(id: String, name: String, avatar: String): JSONObject {
        val state = loadState()
        val row = state.sessions.single { it.id == id && it.buddyId == id && it.parentId == null }
        require(name.trim().length in 1..MAX_TITLE) { "伙伴名称须为 1 至 40 个字符" }
        row.title = name.trim()
        row.avatar = avatar
        saveState(state)
        return buildSessionsStateJson(state)
    }

    @Synchronized fun safeText(text: String): Boolean { updateExclusions(); return searchable(text) }

    @Synchronized fun safeTurns(owner: String?, after: Long, limit: Int, sessionId: String? = null, seen: Set<String>? = null): List<AgentThreadMessage> {
        metadata()
        val expected = sourceRevision + stamp(exclusionsMetadata())
        return index.recent(owner.orEmpty(), after, limit, expected, sessionId, seen)
    }

    @Synchronized
    fun switchSession(sessionId: String): JSONObject {
        val state = loadState()
        if (state.sessions.none { it.id == sessionId }) {
            throw IllegalArgumentException("SESSION_NOT_FOUND")
        }
        state.activeSessionId = sessionId
        saveState(state)
        return buildSessionsStateJson(state)
    }

    @Synchronized
    fun renameSession(sessionId: String, title: String): JSONObject {
        val cleanTitle = title.trim()
        require(cleanTitle.isNotEmpty() && cleanTitle.length <= MAX_TITLE) {
            "session title must be 1-$MAX_TITLE characters"
        }
        val state = loadState()
        val target = state.sessions.firstOrNull { it.id == sessionId }
            ?: throw IllegalArgumentException("SESSION_NOT_FOUND")
        target.title = cleanTitle
        saveState(state)
        return buildSessionsStateJson(state)
    }

    @Synchronized
    fun deleteSession(sessionId: String, cascade: Boolean = false): JSONObject {
        val state = loadState()
        val target = state.sessions.firstOrNull { it.id == sessionId } ?: error("SESSION_NOT_FOUND")
        require(!target.systemInbox) { "SYSTEM_INBOX_RETAINED" }
        require(cascade || target.buddyId != target.id) { "请在伙伴设置中选择产出文件的去向" }
        val removed = state.sessions.filter { it.id == sessionId || (cascade && it.buddyId == sessionId) }
        state.sessions.removeAll(removed.toSet())
        val now = System.currentTimeMillis()
        if (state.sessions.isEmpty()) {
            state.sessions += SessionRecord(
                id = java.util.UUID.randomUUID().toString(),
                title = DEFAULT_SESSION_TITLE,
                createdAt = now,
                updatedAt = now,
                messages = mutableListOf(),
            )
            state.activeSessionId = state.sessions.single().id
        } else if (state.sessions.none { it.id == state.activeSessionId }) {
            state.activeSessionId = (state.sessions.filter { it.buddyId == null }.maxByOrNull { it.updatedAt }
                ?: state.sessions.first { it.parentId == null }).id
        }
        saveState(state)
        removed.forEach { index.clearUsage(it.id) }
        return buildSessionsStateJson(state)
    }

    @Synchronized
    fun quarantinedFiles(): List<String> = quarantined.toList()

    private fun priorMessagesForSession(
        session: SessionRecord,
        attachmentStore: AgentAttachmentStore? = null,
        outputAvailable: (String) -> Boolean = { true },
    ): List<AgentMessage> = buildList {
        val summary = session.compactedSummary?.trim()
        val recentPaths = session.messages.asSequence().filterNot { it.excludeFromMemory }
            .flatMap { it.deliverables.asSequence() }.map { it.relativePath }.toSet()
        val archivedPaths = session.archived.asReversed().asSequence().filter { it.role == "assistant" && !it.excludeFromMemory && it.childId == null }
            .flatMap { it.deliverables.asReversed().asSequence() }.map { it.relativePath }.distinct()
            .filterNot { it in recentPaths }.filter { outputPathSearchable(it) && outputAvailable(it) }.take(8).toList()
        if (!summary.isNullOrEmpty() || archivedPaths.isNotEmpty()) {
            val countTag = if (session.compactedCount > 0) "（已归档 ${session.compactedCount} 条）" else ""
            val archiveContext = buildList {
                if (!summary.isNullOrEmpty()) add("[历史对话压缩摘要$countTag]\n$summary")
                if (archivedPaths.isNotEmpty()) add("[归档对话的工作区交付文件: " + archivedPaths.joinToString(", ") + "]")
            }.joinToString("\n\n")
            add(AgentMessage.User(archiveContext))
            add(AgentMessage.Assistant("已了解历史上下文摘要，我将继续处理。", closesCompactedHistory = true))
        }
        val turns = session.messages.filter { it.role != "voice_marker" }.map {
            // 敏感轮次回放时连同 modelContext 一起抹掉：召回的主题卡与附件说明不得随脱敏文本一起回流。
            if (it.excludeFromMemory && !session.systemInbox) {
                it.copy(text = "[REDACTED]", attachments = emptyList(), deliverables = emptyList(), modelContext = null)
            } else {
                it
            }
        }
        val lastUserWithAttachmentsIdx = turns.indexOfLast {
            it.role == "user" && it.attachments.isNotEmpty()
        }
        for ((idx, item) in turns.withIndex()) {
            if (item.role == "user") {
                if (item.modelContext != null) {
                    // R27.12：本轮真实发给模型的字节已持久化（不含时间后缀）。
                    // 用与写侧同一个 composeModelUserText 补回同一份时间后缀 → 逐字节一致。
                    val replayed = composeModelUserText(item.modelContext, clockLabel = item.clockLabel)
                    if (item.attachments.isEmpty()) {
                        add(AgentMessage.User(replayed))
                    } else if (attachmentStore != null && idx == lastUserWithAttachmentsIdx && idx >= turns.size - 2) {
                        // 图片沿用既有「仅最近一轮」策略重挂，避免无谓的内存/Token 膨胀。
                        val (_, imgs) = attachmentStore.buildModelPayload(item.attachments, includeImages = true)
                        add(AgentMessage.User(replayed, imgs))
                    } else {
                        add(AgentMessage.User(replayed))
                    }
                } else if (item.attachments.isEmpty()) {
                    // 旧数据（无 modelContext）：保持既有回放，避免把旧会话的历史字节全部改写。
                    add(AgentMessage.User(item.text + modelTimeSuffix(item.clockLabel)))
                } else if (
                    attachmentStore != null &&
                    idx == lastUserWithAttachmentsIdx &&
                    idx >= turns.size - 2
                ) {
                    val (_, imgs) = attachmentStore.buildModelPayload(item.attachments, includeImages = true)
                    val tag = item.attachments.joinToString("、") { att ->
                        att.workspacePath?.let { "${att.name} (工作区: $it)" } ?: att.name
                    }
                    val mergedText = listOf(item.text, "[上轮附件: $tag]")
                        .filter { it.isNotBlank() }
                        .joinToString("\n")
                    add(AgentMessage.User(mergedText + modelTimeSuffix(item.clockLabel), imgs))
                } else {
                    val tag = item.attachments.joinToString("、") { att ->
                        att.workspacePath?.let { "${att.name} (工作区路径: $it)" } ?: att.name
                    }
                    val mergedText = listOf(item.text, "[历史已附文件: $tag]")
                        .filter { it.isNotBlank() }
                        .joinToString("\n")
                    add(AgentMessage.User(mergedText + modelTimeSuffix(item.clockLabel)))
                }
            } else {
                val files = item.deliverables.map { it.relativePath }.filter { outputPathSearchable(it) && outputAvailable(it) }
                    .takeIf { it.isNotEmpty() }?.joinToString(", ")
                val text = if (files == null) item.text else "${item.text}\n\n[工作区交付文件: $files]".trimStart()
                add(AgentMessage.Assistant(text))
            }
        }
    }

    private fun privateReceipt(item: AgentThreadMessage) = item.copy(text = "后台任务已结束，请在该任务中查看详情。",
        attachments = emptyList(), deliverables = emptyList(), miniApps = emptyList(), excludeFromMemory = true, modelContext = null)

    private fun messageJson(item: AgentThreadMessage) = JSONObject().put("role", item.role).put("text", item.text)
        .put("at", item.at).put("attachments", JSONArray(item.attachments.map { it.toJson() })).putDeliveryFields(item)

    private fun fields(session: String, item: AgentThreadMessage): List<String> = buildList {
        add(item.deliverables.fold(item.text) { text, file ->
            if (outputPathSearchable(file.relativePath)) text.replace(file.relativePath, file.name) else text
        })
        item.deliverables.forEach { add(it.name); add(it.summary) }
        item.attachments.forEach { add(it.name) }
        item.miniApps.forEach { add(it.optString("name")); add(it.optString("title")); add(it.optString("description")) }
        if (item.role == "assistant" && item.runId != null) DataBriefTask.receipt(app, session, item.runId)?.let { receipt ->
            add("透明读取回执")
            add(receipt.optString("range"))
            add(receipt.optString("destination"))
            val sources = receipt.optJSONArray("sources") ?: return@let
            val fields = receipt.optJSONObject("fields")
            for (i in 0 until sources.length()) fields?.optString(sources.optString(i))?.let(::add)
        }
    }

    @Synchronized fun privateRunIds(): Set<String> = loadState().sessions.flatMapTo(mutableSetOf()) { session ->
        (session.archived.asSequence() + session.messages.asSequence()).filter { it.excludeFromMemory }.mapNotNull { it.runId }.asIterable()
    }

    @Synchronized fun repairSearchIndex() { syncIndex(loadState()) }

    private fun syncIndex(state: ThreadState) {
        if (!writable) return
        updateExclusions()
        index.reconcile(state.revision + credentialVersion) { sequence {
            for (session in state.sessions) {
                var previousSensitive = false
                for (message in session.archived.asSequence() + session.messages.asSequence()) {
                    if (message.role == "voice_marker") continue
                    val parts = fields(session.id, message).filter { it.isNotBlank() }
                    if (parts.isEmpty()) continue
                    val sensitive = message.excludeFromMemory || parts.any { !searchable(it) }
                    if (parts.isNotEmpty() && message.role != "voice_marker") {
                        val body = if (sensitive || (message.role == "assistant" && previousSensitive)) null else parts.joinToString("\n")
                        yield(SearchMessage(session.id, message.anchor, body, session.buddyId.orEmpty(), message.role, message.at, message.text))
                    }
                    previousSensitive = sensitive
                }
            }
        } }
    }

    @Synchronized fun search(query: String, owner: String?): JSONArray {
        val state = loadState()
        syncIndex(state)
        if (exclusions.any(query::contains)) return JSONArray()
        val sessions = state.sessions.associateBy { it.id }
        return JSONArray(index.search(query, owner.orEmpty()).mapNotNull { (id, anchor) ->
            val session = sessions[id]?.takeIf { it.buddyId == owner } ?: return@mapNotNull null
            val message = (session.messages.asSequence() + session.archived.asSequence()).firstOrNull { it.anchor == anchor } ?: return@mapNotNull null
            val field = fields(id, message).firstOrNull { it.contains(query.trim(), ignoreCase = true) } ?: return@mapNotNull null
            val start = (field.indexOf(query.trim(), ignoreCase = true) - 25).coerceAtLeast(0)
            JSONObject().put("sessionId", id).put("anchor", anchor).put("role", message.role)
                .put("title", session.title.takeIf(::searchable) ?: "对话")
                .put("snippet", field.drop(start).take(140)).put("at", message.at)
        })
    }

    @Synchronized fun anchorWindow(sessionId: String, anchor: String): JSONArray {
        val session = loadState().sessions.firstOrNull { it.id == sessionId } ?: error("SESSION_NOT_FOUND")
        val messages = session.archived + session.messages
        val i = messages.indexOfFirst { it.anchor == anchor }
        require(i >= 0) { "MESSAGE_NOT_FOUND" }
        return JSONArray(messages.subList(maxOf(0, i-4), minOf(messages.size, i+5)).map(::messageJson))
    }

    private fun buildSessionsStateJson(state: ThreadState): JSONObject {
        val cacheUsage = try { if (writable) index.usage(state.activeSessionId) else null } catch (_: android.database.sqlite.SQLiteException) { null }
        val ordered = state.sessions.sortedWith(
            compareByDescending<SessionRecord> { it.updatedAt }
                .thenByDescending { it.createdAt }
                .thenBy { it.id },
        )
        return JSONObject()
            .put("activeSessionId", state.activeSessionId)
            .put(
                "sessions",
                JSONArray().apply {
                    for (session in ordered) {
                        val lastMsg = session.messages.lastOrNull()
                        val rawPreview = lastMsg?.let { msg ->
                            msg.text.ifBlank {
                                if (msg.attachments.isNotEmpty()) {
                                    "[附件] ${msg.attachments.joinToString("、") { it.name }}"
                                } else {
                                    ""
                                }
                            }
                        }.orEmpty()
                        val preview = rawPreview
                            .replace('\n', ' ')
                            .trim()
                            .take(60)
                        val estimated = TokenEstimator.estimateMessagesTokens(priorMessagesForSession(session))
                        put(
                            JSONObject()
                                .put("id", session.id).put("buddyId", session.buddyId).put("parentId", session.parentId).put("avatar", session.avatar)
                                .apply { if (session.id == state.activeSessionId && cacheUsage != null) put("cacheUsage", cacheUsage) }
                                .put("project", session.project)
                                .put("systemInbox", session.systemInbox)
                                .put("excludeFromMemory", session.excludeFromMemory)
                                .put("title", session.title)
                                .put("messageCount", session.messages.size)
                                .put("preview", preview)
                                .put("compactedCount", session.compactedCount)
                                .put(
                                    "compactedSummaryPreview",
                                    session.compactedSummary?.replace('\n', ' ')?.trim()?.take(120) ?: JSONObject.NULL,
                                )
                                .put("estimatedTokens", estimated)
                                .put("preferredProfileId", session.preferredProfileId ?: JSONObject.NULL)
                                .put("createdAt", session.createdAt)
                                .put("updatedAt", session.updatedAt),
                        )
                    }
                },
            )
    }

    private fun activeSession(state: ThreadState): SessionRecord =
        state.sessions.firstOrNull { it.id == state.activeSessionId } ?: state.sessions.first()

    private fun loadState(): ThreadState {
        val state = readState()
        var scrubbedModelContext = false
        for (session in state.sessions) for (rows in listOf(session.archived, session.messages)) {
            for (i in rows.indices) {
                val item = rows[i]
                val sensitiveContext = item.modelContext != null &&
                    (session.excludeFromMemory || item.excludeFromMemory || !searchable(item.modelContext))
                if (sensitiveContext) {
                    rows[i] = item.copy(excludeFromMemory = true, modelContext = null)
                    scrubbedModelContext = true
                }
            }
        }
        if (!writable) return state.also(::remember)
        updateExclusions()
        val version = "2/" + credentialVersion
        if (state.privacyVersion != version || scrubbedModelContext) {
            val withheld = index.withheldAnchors()
            val replies = mutableMapOf<Pair<String, String?>, Boolean>()
            for (session in state.sessions.sortedBy { it.parentId == null }) {
                var privatePrompt = false
                val promptByRun = mutableMapOf<String, Boolean>()
                for (rows in listOf(session.archived, session.messages)) for (i in rows.indices) {
                    val item = rows[i]
                    if (item.role == "voice_marker") continue
                    val sensitive = session.excludeFromMemory || item.excludeFromMemory || item.deliverables.any { !outputPathSearchable(it.relativePath) } || (session.id to item.anchor) in withheld ||
                        fields(session.id, item).filter(String::isNotBlank).any { !searchable(it) }
                    if (item.role == "user") {
                        privatePrompt = sensitive
                        item.runId?.let { promptByRun[it] = sensitive || promptByRun[it] == true }
                    }
                    val privateReply = item.role == "assistant" && ((promptByRun[item.runId] == true || privatePrompt) ||
                        (item.childId != null && replies[item.childId to item.runId] != false))
                    if (sensitive || privateReply) rows[i] = if (item.childId != null) privateReceipt(item) else item.copy(excludeFromMemory = true, modelContext = null)
                    if (session.parentId != null && item.role == "assistant") replies[session.id to item.runId] = rows[i].excludeFromMemory
                }
                val summary = session.compactedSummary
                if (summary != null && (!summaryFilter()(summary) || session.archived.any { it.excludeFromMemory })) {
                    session.compactedSummary = ContextCompactor.summarizeConversationTurns(session.archived.filter {
                        !it.excludeFromMemory && it.role != "voice_marker"
                    }.map { it.role to it.text }, maxSummaryChars = MAX_SUMMARY_CHARS).ifBlank { null }
                }
                trimSessionMessages(session, System.currentTimeMillis())
            }
            state.privacyVersion = version
            saveState(state)
        } else remember(state)
        return state
    }

    private fun readState(): ThreadState {
        val now = System.currentTimeMillis()
        val defaultOnly = {
            ThreadState(
                activeSessionId = DEFAULT_SESSION_ID,
                sessions = mutableListOf(
                    SessionRecord(DEFAULT_SESSION_ID, DEFAULT_SESSION_TITLE, now, now, mutableListOf()),
                ),
            )
        }
        if (!file.isFile) return defaultOnly()

        val root = try {
            JSONObject(file.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            if (writable) quarantineCurrentFile()
            return defaultOnly()
        }

        val sessionsArray = root.optJSONArray("sessions")
        if (sessionsArray != null) {
            val sessions = mutableListOf<SessionRecord>()
            for (index in 0 until sessionsArray.length()) {
                val obj = sessionsArray.optJSONObject(index) ?: continue
                val id = obj.optString("id").takeIf { it.isNotBlank() } ?: continue
                val title = obj.optString("title").trim().ifEmpty { DEFAULT_SESSION_TITLE }.take(MAX_TITLE)
                val messages = parseMessages(obj.optJSONArray("messages"))
                val summary = obj.optString("compactedSummary").trim().takeIf { it.isNotEmpty() }
                val compactedCount = obj.optInt("compactedCount", 0).coerceAtLeast(0)
                val compactedAt = obj.optLong("compactedAt", 0L).takeIf { it > 0L }
                val preferredProfile = obj.optString("preferredProfileId").trim().takeIf { it.isNotEmpty() }
                val createdAt = obj.optLong("createdAt", messages.firstOrNull()?.at ?: now)
                val updatedAt = obj.optLong("updatedAt", messages.lastOrNull()?.at ?: createdAt)
                val rec = SessionRecord(
                    id = id,
                    title = title,
                    createdAt = createdAt,
                    updatedAt = updatedAt,
                    messages = messages,
                    compactedSummary = summary,
                    compactedCount = compactedCount,
                    compactedAt = compactedAt,
                    preferredProfileId = preferredProfile,
                    project = obj.optString("project").takeIf { it.isNotBlank() },
                    buddyId = obj.optString("buddyId").takeIf { it.isNotBlank() },
                    parentId = obj.optString("parentId").takeIf { it.isNotBlank() }, avatar = obj.optString("avatar", "leaf"),
                    archived = parseMessages(obj.optJSONArray("archived")),
                    systemInbox = id == QUICK_INBOX_ID,
                    excludeFromMemory = obj.optBoolean("excludeFromMemory") || id == QUICK_INBOX_ID,
                )
                obj.optJSONArray("compactedAttachmentIds")?.let { ids ->
                    for (i in 0 until ids.length()) {
                        ids.optString(i).takeIf { it.isNotBlank() }?.let { rec.compactedAttachmentIds += it }
                    }
                }
                sessions += rec
            }
            if (sessions.isEmpty()) return defaultOnly()
            val activeId = root.optString("activeSessionId")
                .takeIf { candidate -> sessions.any { it.id == candidate } }
                ?: sessions.first().id
            return ThreadState(activeId, sessions, root.optString("indexRevision", "legacy-${file.lastModified()}-${file.length()}"), root.optString("privacyVersion"))
        }

        val rawMessages = root.opt("messages")
        if (rawMessages != null && rawMessages !is JSONArray) {
            if (writable) quarantineCurrentFile()
            return defaultOnly()
        }
        val messages = parseMessages(rawMessages as? JSONArray)
        val createdAt = messages.firstOrNull()?.at ?: now
        val updatedAt = messages.lastOrNull()?.at ?: createdAt
        val legacyRec = SessionRecord(DEFAULT_SESSION_ID, DEFAULT_SESSION_TITLE, createdAt, updatedAt, messages)
        trimSessionMessages(legacyRec, now)
        return ThreadState(
            activeSessionId = DEFAULT_SESSION_ID,
            sessions = mutableListOf(legacyRec),
        )
    }

    /**
     * Shared by UI projections ([json], [messageJson]) and by persistence.
     * Deliberately excludes [AgentThreadMessage.modelContext] — that text is model-only
     * replay material and must never reach the chat list, search index, or dream memory.
     */
    private fun JSONObject.putDeliveryFields(item: AgentThreadMessage): JSONObject = apply {
        put("anchor", item.anchor)
        if (item.excludeFromMemory) put("excludeFromMemory", true)
        item.clockLabel?.let { put("clockLabel", it) }
        item.childId?.let { put("childId", it) }
        if (item.miniApps.isNotEmpty()) put("miniApps", JSONArray(item.miniApps))
        if (item.deliverables.isNotEmpty()) put("deliverables", deliverablesJson(item.deliverables))
        item.runId?.let { put("runId", it) }
        item.steerStatus?.let { put("steerStatus", it) }
    }

    /** Persistence-only: the exact extra text this turn sent to the model. */
    private fun JSONObject.putModelContext(item: AgentThreadMessage): JSONObject = apply {
        item.modelContext?.takeIf { it.isNotBlank() }?.let { put("modelContext", it) }
    }

    private fun parseDeliverables(array: JSONArray?): List<OfficeDeliverable> = buildList {
        if (array == null) return@buildList
        for (index in maxOf(0, array.length() - FileRunStore.MAX_REFERENCES) until array.length()) {
            val row = array.optJSONObject(index) ?: continue
            OfficeDeliverable.fromJsonString(row.toString())?.let { add(it) }
        }
    }

    private fun parseMessages(array: JSONArray?): MutableList<AgentThreadMessage> {
        val rows = mutableListOf<AgentThreadMessage>()
        if (array == null) return rows
        for (index in 0 until array.length()) {
            val row = array.optJSONObject(index) ?: continue
            val role = row.optString("role")
            val text = row.optString("text").trim()
            val attachments = AgentAttachmentMeta.listFromJsonArray(row.optJSONArray("attachments"))
            val miniApps = row.optJSONArray("miniApps")?.let { arr -> (0 until minOf(32, arr.length())).mapNotNull { arr.optJSONObject(it) } }.orEmpty()
            val deliverables = if (role == "assistant") parseDeliverables(row.optJSONArray("deliverables")) else emptyList()
            val runId = (row.opt("runId") as? String)?.takeIf { it.isNotBlank() }
            if (role in setOf("user", "assistant", "voice_marker") &&
                (text.isNotEmpty() || attachments.isNotEmpty() || deliverables.isNotEmpty() || miniApps.isNotEmpty())
            ) {
                rows += AgentThreadMessage(role, text, row.optLong("at"), attachments, deliverables, runId, row.opt("steerStatus") as? String, miniApps,
                    row.optString("anchor").ifBlank { UUID.nameUUIDFromBytes("legacy:$index:$role:${row.optLong("at")}".toByteArray()).toString() }, row.opt("childId") as? String, row.opt("clockLabel") as? String, row.optBoolean("excludeFromMemory"),
                    row.opt("modelContext") as? String)
            }
        }
        return rows
    }

    private fun trimSessionMessages(session: SessionRecord, nowMs: Long) {
        val rows = session.messages
        var total = rows.sumOf { it.text.length }
        if (session.systemInbox || rows.size <= MAX_MESSAGES && total <= MAX_CHARS) return
        val evicted = mutableListOf<Pair<String, String>>()
        while (rows.isNotEmpty() && (rows.size > MAX_MESSAGES - 8 || total > MAX_CHARS * 3 / 4)) {
            val removed = rows.removeAt(0)
            session.archived += removed
            removed.attachments.mapTo(session.compactedAttachmentIds) { it.id }
            total -= removed.text.length
            val summaryText = removed.text.ifBlank {
                if (removed.attachments.isNotEmpty()) {
                    "[附件: ${removed.attachments.joinToString("、") { it.name }}]"
                } else {
                    ""
                }
            }
            if (!removed.excludeFromMemory && summaryText.isNotEmpty() && removed.role != "voice_marker") {
                evicted += removed.role to summaryText
            }
        }
        if (evicted.isNotEmpty()) {
            val rolled = ContextCompactor.summarizeConversationTurns(
                turns = evicted,
                existingSummary = session.compactedSummary,
                maxSummaryChars = MAX_SUMMARY_CHARS,
            )
            if (rolled.isNotEmpty()) {
                session.compactedSummary = rolled
            }
            session.compactedCount += evicted.size
            session.compactedAt = nowMs
        }
    }

    private fun quarantineCurrentFile() {
        val moved = StorageMigrator.quarantineCorruptFile(file.toPath()) ?: return
        quarantined += moved.fileName.toString()
    }

    private fun saveState(state: ThreadState) {
        check(writable) { "STORAGE_DOWNGRADE_BLOCKED" }
        state.revision = UUID.randomUUID().toString()
        val payload = JSONObject().put("indexRevision", state.revision).put("privacyVersion", state.privacyVersion)
            .put("version", StorageMigrator.CURRENT_SCHEMA_VERSION)
            .put("activeSessionId", state.activeSessionId)
            .put(
                "sessions",
                JSONArray().apply {
                    for (session in state.sessions) {
                        put(
                            JSONObject()
                                .put("id", session.id).put("buddyId", session.buddyId).put("parentId", session.parentId).put("avatar", session.avatar)
                                .put("project", session.project)
                                .put("systemInbox", session.systemInbox)
                                .put("excludeFromMemory", session.excludeFromMemory)
                                .put("title", session.title)
                                .put("createdAt", session.createdAt)
                                .put("updatedAt", session.updatedAt)
                                .apply {
                                    session.compactedSummary?.let { put("compactedSummary", it) }
                                    if (session.compactedCount > 0) put("compactedCount", session.compactedCount)
                                    if (session.compactedAttachmentIds.isNotEmpty()) {
                                        put("compactedAttachmentIds", JSONArray(session.compactedAttachmentIds))
                                    }
                                    session.compactedAt?.let { put("compactedAt", it) }
                                    session.preferredProfileId?.let { put("preferredProfileId", it) }
                                }
                                .put("archived", JSONArray(session.archived.map(::messageJson)))
                                .put(
                                    "messages",
                                    JSONArray().apply {
                                        for (item in session.messages) {
                                            put(
                                                JSONObject()
                                                    .put("role", item.role)
                                                    .put("text", item.text)
                                                    .put("at", item.at)
                                                    .apply {
                                                        if (item.attachments.isNotEmpty()) {
                                                            put(
                                                                "attachments",
                                                                JSONArray().apply {
                                                                    for (att in item.attachments) put(att.toJson())
                                                                },
                                                            )
                                                        }
                                                    }
                                                    .putDeliveryFields(item)
                                                    .putModelContext(item),
                                            )
                                        }
                                    },
                                ),
                        )
                    }
                },
            )
        StorageMigrator.atomicWriteBytes(
            target = file.toPath(),
            bytes = payload.toString().toByteArray(Charsets.UTF_8),
            tempPrefix = ".agent-thread-",
        )
        remember(state)
        runCatching { syncIndex(state) }.onFailure {
            android.util.Log.w("ChatIndex", "Index update deferred")
            indexRetry.removeCallbacks(repair)
            indexRetry.postDelayed(repair, 3_000)
        }
    }

    private companion object {
        const val MAX_SESSIONS = 20
        const val MAX_MESSAGES = 40
        const val MAX_CHARS = 24_000
        const val MAX_SUMMARY_CHARS = 3_200
        const val MAX_TITLE = 40
        const val AUTO_TITLE_MAX_CHARS = 24
        const val DEFAULT_SESSION_ID = "default"
        const val QUICK_INBOX_ID = ResearchCollector.INBOX_SESSION_ID
        const val QUICK_INBOX_TITLE = "随手收集箱"
        const val DEFAULT_SESSION_TITLE = "默认对话"
        const val NEW_SESSION_TITLE = "新对话"
    }
}
