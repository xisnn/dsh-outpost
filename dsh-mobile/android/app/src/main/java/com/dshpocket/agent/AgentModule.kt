package com.dshpocket.agent

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import com.dshpocket.agent.background.BackgroundDisplayController
import com.dshpocket.agent.background.BackgroundModeStore
import com.dshpocket.agent.background.MainScreenSpillMonitor
import com.dshpocket.agent.core.ModelCapabilityProbe
import com.dshpocket.agent.core.ModelCatalogFetcher
import com.dshpocket.agent.core.AppCatalog
import com.dshpocket.agent.core.AppPlaybook
import com.dshpocket.agent.core.AppPlaybookPatch
import com.dshpocket.agent.core.CloudModelClient
import com.dshpocket.agent.core.DisplayDialogGuard
import com.dshpocket.agent.core.UrlConnectionTransport
import com.dshpocket.agent.core.QuickPassRule
import com.dshpocket.agent.core.QuickPassScope
import com.dshpocket.agent.core.QuickPassStore
import com.dshpocket.agent.core.WebSearchClient
import com.dshpocket.agent.core.WebSearchMode
import com.dshpocket.agent.core.WebSearchProvider
import com.dshpocket.agent.core.WebUrlPolicy
import com.dshpocket.agent.core.mcpEndpointAllowed
import com.dshpocket.agent.core.modelBaseUrlAllowed
import com.dshpocket.BuildConfig
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/** P6-0 thin bridge: the native runtime owns the run; RN reads snapshots and decides approvals. */
class AgentModule(private val react: ReactApplicationContext) : ReactContextBaseJavaModule(react) {
    private val packageExecutor = Executors.newSingleThreadExecutor()
    private val heartbeatExecutor = Executors.newFixedThreadPool(2)
    private val miniDocuments = MiniAppDocuments(react, packageExecutor)
    @ReactMethod fun transferMiniApp(id: String?, promise: Promise) = miniDocuments.choose(id, promise)
    @ReactMethod fun manageMiniApp(op: String, id: String, promise: Promise) = packageExecutor.execute {
        try {
            val store = AgentRuntime.get(react).miniApps
            val result = when (op) {
                "list" -> store.list().toString()
                "data" -> store.data(id).toString()
                "clear" -> { store.clear(id); "true" }
                "delete" -> { store.delete(id); "true" }
                else -> error("未知的小工具操作")
            }
            promise.resolve(result)
        } catch (e: Exception) { fail(promise, e) }
    }
    private val backups = BackupDocuments(react, packageExecutor)
    @ReactMethod fun transferConfiguration(export: Boolean, password: String, style: String, promise: Promise) = backups.choose(export, password, style, promise)
    @ReactMethod fun pendingAppearance(promise: Promise) { promise.resolve(react.getSharedPreferences("configuration-import", 0).getString("appearance", null)) }
    @ReactMethod fun appliedAppearance(style: String, promise: Promise) {
        val prefs = react.getSharedPreferences("configuration-import", 0)
        promise.resolve(prefs.getString("appearance", null) != style || prefs.edit().remove("appearance").commit())
    }
    @ReactMethod
    fun isDefaultAssistant(promise: Promise) {
        try {
            val component = ComponentName(react, RureaAssistantService::class.java)
            val selected = android.service.voice.VoiceInteractionService.isActiveService(react, component) ||
                if (Build.VERSION.SDK_INT >= 29) {
                    react.getSystemService(android.app.role.RoleManager::class.java)?.isRoleHeld(android.app.role.RoleManager.ROLE_ASSISTANT) == true
                } else {
                    Settings.Secure.getString(react.contentResolver, "assistant")?.let(ComponentName::unflattenFromString)?.packageName == react.packageName
                }
            promise.resolve(selected)
        } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun openAssistantSettings(promise: Promise) {
        try {
            // Android RoleManager.createRequestRoleIntent 必须走 startActivityForResult；
            // 在小米 HyperOS 上直接 startActivity 会静默吞掉点击导致页面无响应。
            // 改按可靠优先级校验 resolveActivity 后直接打开系统默认数字助理设置页。
            val candidates = listOf(
                Intent(Settings.ACTION_VOICE_INPUT_SETTINGS),
                Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS),
                Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", react.packageName, null),
                ),
            )
            val host = react.currentActivity
            val pm = react.packageManager
            val opened = candidates.any { candidate ->
                if (candidate.resolveActivity(pm) == null) return@any false
                runCatching {
                    if (host != null) host.startActivity(candidate)
                    else react.startActivity(candidate.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }.isSuccess
            }
            check(opened) { "无法打开默认数字助理设置" }
            promise.resolve(null)
        } catch (e: Exception) { fail(promise, e) }
    }

    private val personaDocuments = PersonaDocuments(react, packageExecutor)
    private val brandLauncher = BrandLauncher(react, packageExecutor)

    @ReactMethod
    fun getSoulPersona(promise: Promise) = packageExecutor.execute {
        try {
            val persona = AgentRuntime.get(react, "library-public").soul.read()
            promise.resolve(JSONObject().put("enabled", persona.enabled).put("text", persona.text)
                .put("limit", com.dshpocket.agent.core.SoulPersonaPolicy.LIMIT)
                .put("templates", JSONObject(com.dshpocket.agent.core.SoulPersonaPolicy.templates)).toString())
        } catch (failure: Exception) { fail(promise, failure) }
    }

    @ReactMethod
    fun saveSoulPersona(enabled: Boolean, text: String, promise: Promise) = packageExecutor.execute {
        try {
            val lane = AgentRuntime.get(react, "library-public")
            lane.soul.save(enabled, text)
            runCatching { lane.rebuildWelcomeCache() }
            promise.resolve(true)
        }
        catch (failure: Exception) { fail(promise, failure) }
    }

    @ReactMethod
    fun chooseSoulDocument(text: String?, promise: Promise) { personaDocuments.choose(text, promise) }

    private val acceptanceExecutor = Executors.newSingleThreadExecutor()
    init {
        AgentTouchFeedbackBridge.attach(react)
        packageExecutor.execute {
            try {
                if (BackgroundAudioController.hasPending(react)) BackgroundDisplayController.get(react).start(requestPermission = false)
            } catch (error: Exception) {
                android.util.Log.w("RureaAudio", "Cold-start audio recovery remains pending", error)
            }
        }
        react.addLifecycleEventListener(object : LifecycleEventListener {
            override fun onHostResume() { AgentTouchFeedbackBridge.setActive(true) }
            override fun onHostPause() { AgentTouchFeedbackBridge.setActive(false) }
            override fun onHostDestroy() { AgentTouchFeedbackBridge.setActive(false) }
        })
    }
    companion object {
        private const val STREAM_EVENT_NAME = "agentStream"
        private const val CAPABILITIES_EVENT_NAME = "agentCapabilitiesChanged"
        private const val STREAM_THROTTLE_MS = 40L
    }

    override fun getName() = "OutpostAgent"

    override fun getConstants(): MutableMap<String, Any> = hashMapOf(
        "initialBrand" to (brandLauncher.activeBrand() ?: "rurea"),
    )

    @ReactMethod fun listOutputs(promise: Promise) = packageExecutor.execute {
        try { promise.resolve(deliverablesJson(AgentRuntime.get(react).outputs.list()).toString()) } catch (e: Exception) { fail(promise, e) }
    }
    @ReactMethod fun deleteOutput(path: String, promise: Promise) = packageExecutor.execute {
        try { val (lane, relative) = source(path); lane.outputs.remove(relative); promise.resolve(true) } catch (e: Exception) { fail(promise, e) }
    }
    @ReactMethod fun previewOutput(path: String, promise: Promise) = packageExecutor.execute {
        try {
            val (runtime, relative) = source(path)
            val file = runtime.outputs.resolve(relative).toFile()
            val mediaType = com.dshpocket.agent.core.MediaPipeline.mime(file.name)
            val image = mediaType?.startsWith("image/") == true
            val result = if (image) JSONObject().put("image", android.net.Uri.fromFile(file).toString())
                else if (mediaType != null) {
                    withDocument(path, promise) { docs, p -> docs.openMedia(p, promise) }; return@execute
                } else JSONObject().put("text", file.bufferedReader().use { reader ->
                    val buffer = CharArray(32768); val count = reader.read(buffer); String(buffer, 0, count.coerceAtLeast(0))
                })
            promise.resolve(result.toString())
        } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod fun getRureaPaused(promise: Promise) { promise.resolve(AgentSettingsStore(react).paused()) }
    @ReactMethod fun setRureaPaused(value: Boolean, promise: Promise) = packageExecutor.execute {
        try { AgentRuntime.get(react).setSchedulesPaused(value); promise.resolve(value) } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod fun getAgentStepSettings(promise: Promise) {
        promise.resolve(AgentSettingsStore(react).stepSettings().toString())
    }

    @ReactMethod fun setAgentMaxSteps(value: Int, promise: Promise) = packageExecutor.execute {
        try { promise.resolve(AgentSettingsStore(react).setCloudMaxSteps(value).toString()) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun setFloatingCapsule(enabled: Boolean, promise: Promise) {
        packageExecutor.execute { promise.resolve(AgentSettingsStore(react).setCapsuleEnabled(enabled)) }
    }

    @ReactMethod
    fun setCapsuleArc(config: String, promise: Promise) {
        packageExecutor.execute {
            try { promise.resolve(AgentSettingsStore(react).saveArcQuickConfig(com.dshpocket.agent.core.ArcQuickConfig.decode(config))) }
            catch (error: Exception) { fail(promise, error) }
        }
    }

    @ReactMethod
    fun confirmOverlayDataNotice() { AgentSettingsStore(react).confirmOverlayDataNotice() }

    @ReactMethod
    fun takeRureaOverlayAction(room: Int, textRoom: Int, promise: Promise) {
        packageExecutor.execute {
            try { promise.resolve(RureaOverlayInbox.take(react, room, textRoom)?.toString()) }
            catch (error: Exception) { fail(promise, error) }
        }
    }

    @ReactMethod
    fun getPeopleContext(promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(AgentPeopleStore(react).snapshotJson().toString())
        } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun savePersonContext(
        id: String?,
        displayName: String,
        relationship: String,
        toneNote: String,
        aliasesJson: String?,
        promise: Promise,
    ) = packageExecutor.execute {
        try {
            val aliases = if (aliasesJson.isNullOrBlank()) {
                emptyList()
            } else {
                val arr = org.json.JSONArray(aliasesJson)
                (0 until arr.length()).mapNotNull { arr.optString(it)?.trim()?.takeIf(String::isNotEmpty) }
            }
            val result = AgentPeopleStore(react).upsert(
                id = id,
                displayName = displayName,
                relationship = relationship,
                toneNote = toneNote,
                aliases = aliases,
            )
            promise.resolve(result.toString())
        } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun deletePersonContext(id: String, promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(AgentPeopleStore(react).deletePerson(id).toString())
        } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun deletePersonFact(id: String, index: Int, promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(AgentPeopleStore(react).deleteFact(id, index).toString())
        } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun clearPersonFacts(id: String, promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(AgentPeopleStore(react).clearFacts(id).toString())
        } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun setPeopleAutoRecord(enabled: Boolean, promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(AgentPeopleStore(react).setAutoRecordFacts(enabled).toString())
        } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun setSelfStyleProfile(profile: String, promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(AgentPeopleStore(react).setSelfStyleProfile(profile).toString())
        } catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun teachRurea(action: String, value: String?, edits: String?, promise: Promise) {
        streamMain.post {
            try {
                val result = when (action) {
                    "start" -> TeachRureaSession.start(OutpostAccessibilityService.instance
                        ?: error("请先在系统设置启用 Rurea 无障碍服务"), value.orEmpty())
                    "finish" -> TeachRureaSession.finish()
                    "discard" -> { TeachRureaSession.discard(); TeachRureaSession.state() }
                    "save" -> TeachRureaSession.save(AgentRuntime.get(react), value.orEmpty(), edits.orEmpty())
                    "state" -> TeachRureaSession.state()
                    else -> error("未知的示范操作")
                }
                promise.resolve(result.toString())
            } catch (error: Exception) { fail(promise, error) }
        }
    }

    private val workspaceDocuments by lazy {
        val lane = AgentRuntime.get(react, "library-public")
        AgentWorkspaceDocuments(react, lane.attachmentStore, lane.outputs)
    }
    private val ownerDocuments = java.util.concurrent.ConcurrentHashMap<String, AgentWorkspaceDocuments>()
    private val treePicker = BuddyTreePicker(react)

    @ReactMethod fun buddyAction(session: String?, action: String, input: String, promise: Promise) = (if (action == "beat") heartbeatExecutor else packageExecutor).execute {
        try {
            val runtime = AgentRuntime.get(react, session)
            val result = if (action == "delete" && session != null) synchronized(ownerDocuments) {
                ownerDocuments.remove(session)?.close()
                runtime.buddyAction(action, JSONObject(input))
            } else runtime.buddyAction(action, JSONObject(input))
            promise.resolve(result.toString())
        } catch (e: Exception) { fail(promise, e) }
    }
    @ReactMethod fun chooseBuddyTree(id: String, promise: Promise) = treePicker.open(id, promise)
    @ReactMethod fun chooseBuddyAvatar(id: String?, promise: Promise) = brandLauncher.pickIcon(promise, id?.takeIf { it.isNotBlank() })
    @ReactMethod fun scopedOutputs(owner: String, promise: Promise) = packageExecutor.execute {
        try {
            val runtime = libraryRuntime(owner)
            promise.resolve(deliverablesJson(runtime.outputs.list()).also { rows -> for (i in 0 until rows.length()) {
                val row = rows.getJSONObject(i); row.put("relativePath", "@library/$owner/" + row.getString("relativePath"))
            } }.toString())
        } catch (e: Exception) { fail(promise, e) }
    }
    private fun libraryRuntime(owner: String): AgentRuntime {
        if (owner == "public") return AgentRuntime.get(react, "library-public")
        require(owner.startsWith("buddy-")); return AgentRuntime.get(react, owner).also { require(it.buddyId == owner) }
    }
    private fun source(path: String): Pair<AgentRuntime, String> {
        if (!path.startsWith("@library/")) return AgentRuntime.get(react) to path
        val ref = path.split('/', limit = 3); require(ref.size == 3)
        return libraryRuntime(ref[1]) to ref[2]
    }
    private fun withDocument(path: String, promise: Promise, open: (AgentWorkspaceDocuments, String) -> Unit) = synchronized(ownerDocuments) {
        try { val (lane, relative) = source(path)
            val docs = lane.buddyId?.let { ownerDocuments.computeIfAbsent(it) { AgentWorkspaceDocuments(react, lane.attachmentStore, lane.outputs, documentCache(react, it)) } } ?: workspaceDocuments
            open(docs, relative)
        } catch (e: Exception) { fail(promise, e) }
    }
    private val streamListeners = AtomicInteger(0)
    private val streamLock = Any()
    private val streamMain = Handler(Looper.getMainLooper())
    private var lastStreamEmitAt = 0L
    private val pendingStreams = linkedMapOf<String, AgentRuntime.StreamUpdate>()
    private var flushScheduled = false
    private val flushStream = Runnable {
        val batch = synchronized(streamLock) {
            flushScheduled = false
            lastStreamEmitAt = System.currentTimeMillis()
            pendingStreams.values.toList().also { pendingStreams.clear() }
        }
        batch.forEach(::emitStreamNow)
    }

    private val capabilityEmitRunnable = Runnable { emitCapabilitiesNow() }
    private val quickPassListener: () -> Unit = {
        streamMain.post {
            if (react.hasActiveReactInstance()) runCatching {
                react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("agentQuickPassChanged", null)
            }
        }
    }
    private val capabilityListener: (String) -> Unit = { reason ->
        streamMain.post { emitCapabilitiesNow() }
        if (reason == "r21_overlay_open") streamMain.post {
            if (react.hasActiveReactInstance()) runCatching {
                react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("rureaOverlayAction", null)
            }
        }
        if (reason == "activity_resume" || reason == "window_focus") {
            streamMain.removeCallbacks(capabilityEmitRunnable)
            streamMain.postDelayed(capabilityEmitRunnable, 600L)
        }
    }

    override fun initialize() {
        super.initialize()
        PhoneBridge.addCapabilityListener(capabilityListener)
        AndroidQuickPass.addListener(quickPassListener)
    }

    /** Daemon, so a pending background-display wait can never hold the process open. */
    private val startExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "dsh-agent-start").apply { isDaemon = true }
    }

    /** Daemon executor for non-blocking model connectivity probes. */
    private val probeExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "dsh-agent-probe").apply { isDaemon = true }
    }

    @ReactMethod
    fun snapshot(promise: Promise) {
        if (!supported()) { promise.resolve(unsupported().toString()); return }
        try {
            promise.resolve(AgentRuntime.get(react).snapshot().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun startDemo(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        if (AgentRuntime.get(react).isStorageDowngradeBlocked()) {
            promise.reject("STORAGE_DOWNGRADE_BLOCKED", "STORAGE_DOWNGRADE_BLOCKED")
            return
        }
        try {
            promise.resolve(AgentRuntime.get(react).startDemo { AgentService.keepAlive(react) }.toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun startCloud(goal: String, promise: Promise) = startMessage(goal, promise)

    @ReactMethod
    fun steer(goal: String, runId: String, promise: Promise) = startMessage(goal, promise, runId)

    private fun startMessage(goal: String, promise: Promise, steerRunId: String? = null) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        if (goal.isBlank()) { promise.reject("EMPTY_GOAL", "EMPTY_GOAL"); return }
        if (AgentRuntime.get(react).isStorageDowngradeBlocked()) {
            promise.reject("STORAGE_DOWNGRADE_BLOCKED", "STORAGE_DOWNGRADE_BLOCKED")
            return
        }
        try {
            // Validate before entering the foreground: a missing/broken key
            // must not leave an idle foreground service behind.
            if (AgentSettingsStore(react).modelConfig() == null) {
                promise.reject("MODEL_NOT_CONFIGURED", "MODEL_NOT_CONFIGURED")
                return
            }
            // On-demand background virtual display: normal chat turns start
            // immediately without waking the virtual display. AgentRuntime wakes
            // the virtual display lazily inside preApproval only when the model
            // actually invokes a screen-control phone_* tool.
            launchRun(goal, promise, steerRunId = steerRunId)
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun startInThread(threadId: String, goal: String, attachments: String?, steerId: String?, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try { promise.resolve(AgentService.launchCloud(react, goal, attachments, steerId, threadId = threadId).toString()) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun answerDataBrief(threadId: String, taskId: String, allow: Boolean, args: String, promise: Promise) {
        try { promise.resolve(AgentRuntime.get(react, threadId).answerBrief(taskId, allow, JSONObject(args)).toString()) }
        catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun decideInThread(threadId: String, runId: String, callId: String, digest: String, allow: Boolean, promise: Promise) {
        try { promise.resolve(AgentRuntime.get(react, threadId).decide(callId, digest, allow, runId).toString()) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun controlThread(threadId: String, runId: String, action: String, promise: Promise) {
        try {
            val owner = AgentRuntime.get(react, threadId)
            check(owner.overlaySnapshot().optString("runId") == runId) { "STALE_RUN" }
            val result = when (action) {
                "stop" -> { owner.stopNotificationRun(runId); owner.snapshot() }
                "resumeHandoff" -> owner.resumeHandoff(runId)
                "handoffTakeOver" -> owner.handoffTakeOver(runId)
                "handoffHandBack" -> owner.handoffHandBack(runId)
                "handoffFinishedMyself" -> owner.handoffFinishedMyself(runId)
                "handoffSkip" -> owner.handoffSkip(runId)
                "handoffResetDisplay" -> owner.handoffResetDisplay(runId)
                "handoffPauseToMain" -> owner.handoffPauseToMain(runId)
                else -> error("UNKNOWN_ACTION")
            }
            promise.resolve(result.toString())
        } catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun withdrawQueuedMessage(threadId: String, itemId: String, promise: Promise) {
        try { promise.resolve(AgentRuntime.get(react, threadId).withdrawQueuedMessage(itemId).toString()) }
        catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun promoteQueuedToSteer(threadId: String, itemId: String, promise: Promise) {
        try { promise.resolve(AgentRuntime.get(react, threadId).promoteQueuedToSteer(itemId).toString()) }
        catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun withdrawThreadSteer(threadId: String, itemId: String, promise: Promise) {
        try { promise.resolve(AgentRuntime.get(react, threadId).withdrawSteer(itemId).toString()) }
        catch (e: Exception) { fail(promise, e) }
    }

    @ReactMethod
    fun withdrawSteer(id: String, promise: Promise) {
        try { promise.resolve(AgentRuntime.get(react).withdrawSteer(id).toString()) } catch (e: Exception) { fail(promise, e) }
    }

    private fun launchRun(goal: String, promise: Promise, attachmentsJson: String? = null, steerRunId: String? = null) {
        val result = AgentService.launchCloud(react, goal, attachmentsJson, steerRunId)
        promise.resolve(result.toString())
    }

    @ReactMethod
    fun startCloudWithAttachments(goal: String, attachmentsJson: String?, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        val hasAttachments = runCatching {
            !attachmentsJson.isNullOrBlank() && org.json.JSONArray(attachmentsJson).length() > 0
        }.getOrDefault(false)
        if (goal.isBlank() && !hasAttachments) {
            promise.reject("EMPTY_GOAL", "EMPTY_GOAL")
            return
        }
        if (AgentRuntime.get(react).isStorageDowngradeBlocked()) {
            promise.reject("STORAGE_DOWNGRADE_BLOCKED", "STORAGE_DOWNGRADE_BLOCKED")
            return
        }
        try {
            if (AgentSettingsStore(react).modelConfig() == null) {
                promise.reject("MODEL_NOT_CONFIGURED", "MODEL_NOT_CONFIGURED")
                return
            }
            launchRun(goal, promise, attachmentsJson)
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun stageAgentAttachments(itemsJson: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        val origin = AgentRuntime.get(react)
        probeExecutor.execute {
            try {
                promise.resolve(origin.stageAttachments(itemsJson).toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun removeStagedAgentAttachment(id: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        probeExecutor.execute {
            try {
                promise.resolve(AgentRuntime.get(react).removeStagedAttachment(id))
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun renderAgentPdfPages(localPath: String, maxPages: Int, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        probeExecutor.execute {
            try {
                promise.resolve(AgentRuntime.get(react).renderPdfPages(localPath, maxPages).toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun decide(callId: String, digest: String, allow: Boolean, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            val result = AgentRuntime.get(react).decide(callId, digest, allow)
            if (!result.optBoolean("ok", true)) {
                val code = result.optString("code", "DECIDE_FAILED")
                promise.reject(code, code)
            } else {
                promise.resolve(result.toString())
            }
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun storageStatus(promise: Promise) {
        if (!supported()) {
            promise.resolve(
                JSONObject()
                    .put("schemaVersion", 2)
                    .put("fromVersion", 2)
                    .put("toVersion", 2)
                    .put("status", "up_to_date")
                    .put("downgradeBlocked", false)
                    .put("quarantinedFiles", org.json.JSONArray())
                    .put("warnings", org.json.JSONArray())
                    .toString(),
            )
            return
        }
        try {
            promise.resolve(AgentRuntime.get(react).storageStatus().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun thread(promise: Promise) {
        if (!supported()) { promise.resolve("[]"); return }
        try {
            promise.resolve(AgentRuntime.get(react).thread().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun sessions(promise: Promise) {
        if (!supported()) {
            promise.resolve("{\"activeSessionId\":\"default\",\"sessions\":[]}")
            return
        }
        try {
            promise.resolve(AgentRuntime.get(react).sessions().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun createSession(title: String?, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).createSession(title).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun switchSession(sessionId: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).switchSession(sessionId).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun renameSession(sessionId: String, title: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).renameSession(sessionId, title).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun deleteSession(sessionId: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).deleteSession(sessionId).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun deleteThreadMessage(index: Int, role: String, at: Double, sessionId: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react, sessionId).deleteThreadMessage(index, role, at.toLong()).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun clearThread(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).clearThread().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun history(promise: Promise) {
        if (!supported()) { promise.resolve("[]"); return }
        try {
            promise.resolve(AgentRuntime.get(react).history().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun acknowledgeRun(runId: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).acknowledgeRun(runId).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod fun reviewMemory(session: String, action: String, promise: Promise) = packageExecutor.execute {
        try { promise.resolve(AgentRuntime.get(react, session).reviewMemory(session, action).toString()) } catch (e: Exception) { fail(promise, e) }
    }
    @ReactMethod fun officePreview(path: String, page: Int, promise: Promise) = packageExecutor.execute {
        try { val (lane, relative) = source(path); promise.resolve(lane.officePreview(relative, page).toString()) } catch (e: Exception) { fail(promise, e) }
    }
    @ReactMethod fun searchChat(query: String, promise: Promise) = packageExecutor.execute {
        try { promise.resolve(AgentRuntime.get(react).searchChat(query).toString()) } catch (e: Exception) { fail(promise, e) }
    }
    @ReactMethod fun chatAnchor(session: String, anchor: String, promise: Promise) = packageExecutor.execute {
        try { promise.resolve(AgentRuntime.get(react).chatAnchor(session, anchor).toString()) } catch (e: Exception) { fail(promise, e) }
    }
    @ReactMethod
    fun toolPacks(promise: Promise) {
        try { promise.resolve(AgentRuntime.get(react).toolPacks().toString()) } catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun setToolPack(id: String, mode: String, promise: Promise) {
        try { promise.resolve(AgentRuntime.get(react).setToolPack(id, mode).toString()) } catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun getMemory(promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).getMemory().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun getMemoryBudget(promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).getMemoryBudget().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun saveMemory(id: String?, key: String, value: String, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).saveMemory(id, key, value).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun saveMemoryEntry(
        id: String?,
        key: String,
        value: String,
        kind: String,
        pinned: Boolean,
        enabled: Boolean,
        promise: Promise,
    ) {
        try {
            promise.resolve(AgentRuntime.get(react).saveMemoryEntry(id, key, value, kind, pinned, enabled).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun bindMemoryProject(id: String, name: String, promise: Promise) {
        try { AgentRuntime.get(react).bindMemoryProject(id, name); promise.resolve(true) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun saveScopedMemory(id: String?, key: String, value: String, kind: String, pinned: Boolean, enabled: Boolean,
                        scope: String, project: String?, promise: Promise) {
        try { promise.resolve(AgentRuntime.get(react).saveMemoryEntry(id, key, value, kind, pinned, enabled, scope, project).toString()) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun deleteMemory(id: String, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).deleteMemory(id))
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun listMcpCalls(promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).listMcpCalls().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun listMcpNodes(promise: Promise) {
        if (!supported()) { promise.resolve("[]"); return }
        try {
            promise.resolve(AgentRuntime.get(react).listMcpNodes().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun saveMcpNode(
        id: String?,
        name: String,
        url: String,
        authToken: String?,
        clearToken: Boolean,
        enabled: Boolean,
        allowLanHttp: Boolean,
        allowAutonomousRead: Boolean,
        headersJson: String?,
        promise: Promise,
    ) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(
                AgentRuntime.get(react).saveMcpNode(
                    id = id,
                    name = name,
                    url = url,
                    authToken = authToken,
                    clearToken = clearToken,
                    headersJson = headersJson,
                    enabled = enabled,
                    allowLanHttp = allowLanHttp,
                    allowAutonomousRead = allowAutonomousRead,
                ).toString(),
            )
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun setMcpNodeEnabled(id: String, enabled: Boolean, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).setMcpNodeEnabled(id, enabled).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun deleteMcpNode(id: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).deleteMcpNode(id))
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun testMcpNode(id: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        probeExecutor.execute {
            try {
                promise.resolve(AgentRuntime.get(react).testMcpNode(id).toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun listWorkspaceFiles(relativePath: String?, promise: Promise) {
        try {
            val (lane, relative) = source(relativePath.orEmpty())
            promise.resolve(lane.listWorkspaceFiles(relative).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun readWorkspaceFile(relativePath: String, promise: Promise) {
        try {
            val (lane, relative) = source(relativePath)
            promise.resolve(lane.readWorkspaceFile(relative).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun readWorkspaceDocument(path: String, promise: Promise) = withDocument(path, promise) { docs, p -> docs.read(p, promise) }

    @ReactMethod
    fun readWorkspacePptOutline(path: String, promise: Promise) = withDocument(path, promise) { docs, p -> docs.readPptOutline(p, promise) }

    @ReactMethod
    fun renderWorkspacePdfPages(path: String, maxPages: Int, startPage: Int, promise: Promise) =
        withDocument(path, promise) { docs, p -> docs.renderPdf(p, maxPages, startPage, promise) }

    @ReactMethod
    fun saveWorkspaceDocument(path: String, promise: Promise) = withDocument(path, promise) { docs, p -> docs.save(p, promise) }

    @ReactMethod
    fun shareWorkspaceDocument(path: String, promise: Promise) = withDocument(path, promise) { docs, p -> docs.share(p, promise) }

    @ReactMethod
    fun openWorkspaceDocument(path: String, promise: Promise) = withDocument(path, promise) { docs, p -> docs.open(p, promise) }

    @ReactMethod
    fun writeWorkspaceFile(relativePath: String, content: String, promise: Promise) {
        try {
            val (lane, relative) = source(relativePath)
            promise.resolve(lane.writeWorkspaceFile(relative, content).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun deleteWorkspaceFile(relativePath: String, promise: Promise) {
        try {
            val (lane, relative) = source(relativePath)
            promise.resolve(lane.deleteWorkspaceFile(relative))
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun listSkills(promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).listSkills().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun listSkillsForBuddy(buddyId: String?, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).listSkillsForBuddy(buddyId).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun previewSkill(id: String, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).previewSkill(id).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun previewSkillFile(fileUri: String, promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(AgentRuntime.get(react).previewSkillFile(fileUri).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun previewSkillUrl(url: String, promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(AgentRuntime.get(react).previewSkillUrl(url).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun installPreparedSkill(token: String, scope: String, buddyId: String?, promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(AgentRuntime.get(react).installPreparedSkill(token, scope, buddyId).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun importSkillMarkdown(markdown: String, scope: String, buddyId: String?, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).importSkillMarkdown(markdown, scope, buddyId).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun setSkillScope(id: String, scope: String, buddyId: String?, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).setSkillScope(id, scope, buddyId).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun setSkillEnabled(id: String, enabled: Boolean, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).setSkillEnabled(id, enabled).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun saveSkill(
        id: String?,
        slug: String,
        title: String,
        description: String,
        prompt: String,
        category: String,
        toolHintsJson: String?,
        enabled: Boolean,
        promise: Promise,
    ) {
        try {
            val hints = mutableListOf<String>()
            if (!toolHintsJson.isNullOrBlank()) {
                val arr = org.json.JSONArray(toolHintsJson)
                for (i in 0 until arr.length()) {
                    val item = arr.optString(i).trim()
                    if (item.isNotEmpty()) hints += item
                }
            }
            promise.resolve(
                AgentRuntime.get(react).saveSkill(
                    id = id,
                    slug = slug,
                    title = title,
                    description = description,
                    prompt = prompt,
                    category = category,
                    toolHints = hints,
                    enabled = enabled,
                ).toString(),
            )
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun deleteSkill(id: String, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).deleteSkill(id))
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun listAppCatalog(query: String?, promise: Promise) = completeAppPlaybookRequest(promise) {
        Arguments.makeNativeArray(listAppCatalog(query).map { it.toReactFields() })
    }

    @ReactMethod
    fun getQuickPass(promise: Promise) = quickPassRequest(promise) {
        val config = config()
        val activity = activity(AndroidQuickPass.day())
        val permanent = protectedPackages()
        Arguments.makeNativeMap(mapOf(
            "enabled" to config.enabled,
            "scope" to config.scope.name,
            "templates" to QuickPassRule.templates.map { it.copy(enabled = it.id !in config.disabledTemplates).toQuickPassFields() },
            "customRules" to config.customRules.map { it.toQuickPassFields() },
            "excludedPackages" to (config.excludedPackages - permanent).sorted(),
            "protectedPackages" to permanent.sorted(),
            "todayCount" to activity.todayCount,
            "splashMemory" to splashMemory.snapshot().map { (pkg, ids) -> mapOf("packageName" to pkg, "ids" to ids) },
            "recent" to activity.recent.map { item ->
                mapOf("timeMs" to item.timeMs.toDouble(), "packageName" to item.packageName, "appName" to item.appName,
                    "ruleId" to item.ruleId, "ruleName" to item.ruleName, "text" to item.text)
            },
            "accessibilityConnected" to PhoneBridge.isConnected(),
        ))
    }

    @ReactMethod
    fun updateQuickPass(enabled: Boolean, scope: String, promise: Promise) = quickPassRequest(promise, changed = true) {
        update(enabled, QuickPassScope.valueOf(scope))
        true
    }

    @ReactMethod
    fun upsertQuickPassRule(json: String, promise: Promise) = quickPassRequest(promise, changed = true) {
        require(json.length < 8_192) { "规则长度超出上限" }
        upsert(QuickPassStore.decodeRule(json, UUID.randomUUID().toString()))
        true
    }

    @ReactMethod
    fun setQuickPassRuleEnabled(id: String, enabled: Boolean, promise: Promise) = quickPassRequest(promise, changed = true) {
        setRuleEnabled(id, enabled)
        true
    }

    @ReactMethod
    fun deleteQuickPassRule(id: String, promise: Promise) = quickPassRequest(promise, changed = true) {
        removeRule(id)
        true
    }

    @ReactMethod
    fun setQuickPassExcluded(packageName: String, excluded: Boolean, promise: Promise) = quickPassRequest(promise, changed = true) {
        setExcluded(packageName, excluded)
        true
    }

    @ReactMethod
    fun exportQuickPassRules(promise: Promise) = quickPassRequest(promise) { exportRules() }

    @ReactMethod
    fun validateQuickPassRules(json: String, promise: Promise) = quickPassRequest(promise) { validateImport(json) }

    @ReactMethod
    fun importQuickPassRules(json: String, promise: Promise) = quickPassRequest(promise, changed = true) { importRules(json) }

    @ReactMethod
    fun clearQuickPassMemory(promise: Promise) = quickPassRequest(promise, changed = true) {
        synchronized(this) { splashMemory.clear() }
        true
    }

    @ReactMethod
    fun clearQuickPassLog(promise: Promise) = quickPassRequest(promise, changed = true) {
        clearActivity()
        true
    }

    private inline fun quickPassRequest(promise: Promise, changed: Boolean = false, action: QuickPassStore.() -> Any) {
        try {
            val result = AndroidQuickPass.store(react).action()
            promise.resolve(result)
            if (changed) AndroidQuickPass.changed()
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    private fun QuickPassRule.toQuickPassFields(): Map<String, Any?> = mapOf(
        "id" to id, "name" to name, "enabled" to enabled, "text" to text,
        "resourceId" to resourceId, "context" to context, "packageName" to packageName, "cooldownMs" to cooldownMs.toInt(),
    )

    @ReactMethod
    fun listAppPlaybooks(promise: Promise) = completeAppPlaybookRequest(promise) {
        Arguments.makeNativeArray(listAppPlaybooks().map { it.toReactFields() })
    }

    @ReactMethod
    fun getAppPlaybookIcon(packageName: String, promise: Promise) {
        probeExecutor.execute { promise.resolve(AppIconCache.get(react, packageName)) }
    }

    @ReactMethod
    fun startAppPlaybookLearning(packageName: String, promise: Promise) = completeAppPlaybookRequest(promise) {
        Arguments.makeNativeMap(startAppPlaybookLearning(packageName))
    }

    @ReactMethod
    fun appPlaybookLearningStatus(promise: Promise) = completeAppPlaybookRequest(promise) {
        appPlaybookLearningStatus()?.let(Arguments::makeNativeMap)
    }

    @ReactMethod
    fun stopAppPlaybookLearning(id: String, promise: Promise) = completeAppPlaybookRequest(promise) {
        stopAppPlaybookLearning(id)?.let(Arguments::makeNativeMap)
    }

    @ReactMethod
    fun saveAppPlaybook(payload: ReadableMap, promise: Promise) = completeAppPlaybookRequest(promise) {
        val fields = payload.toHashMap()
        val packageName = fields["packageName"] as? String ?: throw IllegalArgumentException("INVALID_PACKAGE")
        val summary = fields["summary"] as? String ?: throw IllegalArgumentException("INVALID_PLAYBOOK_SUMMARY")
        val patch = AppPlaybookPatch(
            summary = summary,
            keywords = fields.optionalPlaybookStrings("keywords"),
            entryHints = fields.optionalPlaybookStrings("entryHints"),
            pitfalls = fields.optionalPlaybookStrings("pitfalls"),
            shortcuts = fields.optionalPlaybookStrings("shortcuts"),
            steps = fields["steps"]?.let(com.dshpocket.agent.core.PlaybookRule::list),
        )
        Arguments.makeNativeMap(saveAppPlaybook(packageName, patch).toReactFields())
    }

    @ReactMethod
    fun deleteAppPlaybook(packageName: String, promise: Promise) = completeAppPlaybookRequest(promise) {
        deleteAppPlaybook(packageName)
    }

    @ReactMethod
    fun setAppPlaybookPinned(packageName: String, pinned: Boolean, promise: Promise) = completeAppPlaybookRequest(promise) {
        Arguments.makeNativeMap(setAppPlaybookPinned(packageName, pinned).toReactFields())
    }

    private inline fun completeAppPlaybookRequest(promise: Promise, action: AgentRuntime.() -> Any?) {
        if (!supported()) {
            promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED")
            return
        }
        try {
            promise.resolve(action(AgentRuntime.get(react)))
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    private fun Map<String, Any?>.optionalPlaybookStrings(key: String): List<String>? {
        val value = this[key] ?: return null
        require(value is List<*>) { "INVALID_PLAYBOOK_PAYLOAD" }
        return value.map { it as? String ?: throw IllegalArgumentException("INVALID_PLAYBOOK_PAYLOAD") }
    }

    private fun AppCatalog.Match.toReactFields(): Map<String, Any?> = mapOf(
        "packageName" to packageName,
        "label" to label,
        "category" to category,
        "summary" to summary,
        "keywords" to keywords,
        "source" to source?.wire,
        "paymentRestricted" to paymentRestricted,
        "updatedAt" to updatedAt,
        "hasPlaybook" to hasPlaybook,
    )

    private fun AppPlaybook.toReactFields(): Map<String, Any?> = mapOf(
        "packageName" to packageName,
        "appName" to appName,
        "appVersion" to appVersion,
        "summary" to summary,
        "keywords" to keywords,
        "entryHints" to entryHints,
        "pitfalls" to pitfalls,
        "shortcuts" to shortcuts,
        "steps" to steps.map { it.fields() },
        "pinned" to pinned,
        "stale" to stale,
        "source" to source.wire,
        "updatedAt" to updatedAt,
    )

    @ReactMethod
    fun listReminders(promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).listReminders().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun manageScheduledTasks(op: String, input: String, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).manageScheduledTasks(op, JSONObject(input)).toString())
        } catch (error: Exception) {
            promise.reject("SCHEDULE_TASK_ERROR", error.message, error)
        }
    }

    @ReactMethod
    fun scheduleReminder(title: String, body: String, delaySeconds: Double, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).scheduleReminder(title, body, delaySeconds.toLong()).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun cancelReminder(id: String, promise: Promise) {
        try {
            promise.resolve(AgentRuntime.get(react).cancelReminder(id))
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun runLocalToolDirect(toolName: String, argsJson: String?, promise: Promise) {
        probeExecutor.execute {
            try {
                promise.resolve(AgentRuntime.get(react).runLocalToolDirect(toolName, argsJson).toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun dismissRecovery(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).dismissRecovery().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun pause(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).pause().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun resume(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).resume().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun stop(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).stop().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun resumeHandoff(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).resumeHandoff().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun handoffTakeOver(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).handoffTakeOver().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun handoffHandBack(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).handoffHandBack().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun handoffFinishedMyself(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).handoffFinishedMyself().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun handoffSkip(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).handoffSkip().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun handoffResetDisplay(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).handoffResetDisplay().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun handoffPauseToMain(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).handoffPauseToMain().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    /**
     * R17.2: before jumping to a sensitive system authorization entry, release
     * an idle virtual display so system dialogs land on the main screen; while
     * a task is running, block and tell the user to stop it first.
     */
    @ReactMethod
    fun prepareSystemAuthorization(promise: Promise) {
        try {
            val running = AgentRuntime.get(react).anyActive()
            val controller = BackgroundDisplayController.get(react)
            val before = controller.activeDisplayId()
            val decision = DisplayDialogGuard.beforeSystemAuthorization(running, before > 0)
            val action = when (decision) {
                DisplayDialogGuard.AuthDecision.PROCEED -> "proceed"
                DisplayDialogGuard.AuthDecision.RELEASE_IDLE_DISPLAY -> {
                    controller.stop()
                    check(controller.activeDisplayId() <= 0) { DisplayDialogGuard.AUTH_BLOCK_HINT }
                    "released"
                }
                DisplayDialogGuard.AuthDecision.STOP_TASK_FIRST -> "blocked"
            }
            promise.resolve(
                JSONObject()
                    .put("action", action)
                    .put("displayIdBefore", before)
                    .put("displayIdAfter", controller.activeDisplayId())
                    .put("running", running)
                    .put(
                        "hint",
                        when (decision) {
                            DisplayDialogGuard.AuthDecision.RELEASE_IDLE_DISPLAY -> DisplayDialogGuard.AUTH_RELEASE_HINT
                            DisplayDialogGuard.AuthDecision.STOP_TASK_FIRST -> DisplayDialogGuard.AUTH_BLOCK_HINT
                            else -> ""
                        },
                    )
                    .toString(),
            )
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    /** R17 acceptance/UI: where a task lives right now (displayId 0 = main). */
    @ReactMethod
    fun backgroundTaskInfo(taskId: Double, promise: Promise) {
        try {
            val controller = BackgroundDisplayController.get(react)
            val id = taskId.toInt()
            val background = controller.activeDisplayId()
            promise.resolve(
                JSONObject()
                    .put("taskId", id)
                    .put("displayId", controller.displayOfTask(id))
                    .put("packageName", controller.packageOfTask(id) ?: JSONObject.NULL)
                    .put("backgroundDisplayId", background)
                    .put("topBackgroundTaskId", if (background > 0) controller.topTaskId(background) else -1)
                    .toString(),
            )
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundSpillStatus(promise: Promise) {
        try {
            promise.resolve(MainScreenSpillMonitor.status().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    /** Defense in depth: system-setting openers release an idle display first. */
    private fun releaseIdleDisplayForSystemAuth() {
        val running = AgentRuntime.get(react).anyActive()
        val controller = BackgroundDisplayController.get(react)
        when (DisplayDialogGuard.beforeSystemAuthorization(running, controller.activeDisplayId() > 0)) {
            DisplayDialogGuard.AuthDecision.STOP_TASK_FIRST -> error(DisplayDialogGuard.AUTH_BLOCK_HINT)
            DisplayDialogGuard.AuthDecision.RELEASE_IDLE_DISPLAY -> {
                controller.stop()
                check(controller.activeDisplayId() <= 0) { DisplayDialogGuard.AUTH_BLOCK_HINT }
            }
            DisplayDialogGuard.AuthDecision.PROCEED -> Unit
        }
    }

    @ReactMethod
    fun backgroundStatus(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).status().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun setBackgroundTcpKeepalive(enabled: Boolean, promise: Promise) {
        startExecutor.execute {
            try {
                val status = BackgroundDisplayController.get(react).setTcpKeepaliveEnabled(enabled)
                promise.resolve(status.toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun backgroundStart(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).start().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundLaunch(packageName: String, promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).launch(packageName).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundRetry(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).retryNow().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundStop(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).stop().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundArm(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).armAutoStart().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundOpenShizuku(promise: Promise) {
        try {
            val intent = react.packageManager
                .getLaunchIntentForPackage("moe.shizuku.privileged.api")
            if (intent == null) {
                promise.resolve(JSONObject().put("opened", false).put("installed", false).toString())
                return
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            react.startActivity(intent)
            promise.resolve(JSONObject().put("opened", true).put("installed", true).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundStartDiscovery(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).startDiscovery().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundStopDiscovery(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).stopDiscovery().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundStartPairingGuide(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).startPairingGuide().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundStopPairingGuide(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).stopPairingGuide().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun openWifiSettings(promise: Promise) {
        try {
            val candidates = buildList {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    add(Intent(Settings.Panel.ACTION_WIFI).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
                add(Intent(Settings.ACTION_WIFI_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                add(Intent(Settings.ACTION_WIRELESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                add(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            var launched = false
            for (intent in candidates) {
                if (runCatching { react.startActivity(intent); true }.getOrDefault(false)) {
                    launched = true
                    break
                }
            }
            promise.resolve(JSONObject().put("opened", launched).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundPairWireless(pairCode: String, port: Int, promise: Promise) {
        probeExecutor.execute {
            try {
                promise.resolve(
                    BackgroundDisplayController.get(react).pairWireless(pairCode, port).toString(),
                )
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun backgroundConnectBuiltin(port: Int, promise: Promise) {
        probeExecutor.execute {
            try {
                promise.resolve(
                    BackgroundDisplayController.get(react).connectBuiltin(port).toString(),
                )
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun openWirelessDebuggingSettings(promise: Promise) {
        try {
            releaseIdleDisplayForSystemAuth()
            val devIntent = Intent(android.provider.Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val launched = runCatching {
                react.startActivity(devIntent)
                true
            }.getOrElse {
                val settingsIntent = Intent(android.provider.Settings.ACTION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                runCatching {
                    react.startActivity(settingsIntent)
                    true
                }.getOrDefault(false)
            }
            promise.resolve(JSONObject().put("opened", launched).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundFrame(promise: Promise) {
        try {
            promise.resolve(BackgroundDisplayController.get(react).frameBase64())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun backgroundForegroundApp(promise: Promise) {
        probeExecutor.execute {
            try {
                promise.resolve(BackgroundDisplayController.get(react).foregroundAppInfo().toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun backgroundAudioState(promise: Promise) {
        probeExecutor.execute {
            try {
                promise.resolve(BackgroundDisplayController.get(react).audioControlState().toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun backgroundSetAudioMuted(muted: Boolean, promise: Promise) {
        probeExecutor.execute {
            try {
                promise.resolve(BackgroundDisplayController.get(react).setAudioMuted(muted).toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun backgroundInjectTap(normalizedX: Double, normalizedY: Double, displayId: Int, promise: Promise) {
        probeExecutor.execute {
            try {
                promise.resolve(
                    BackgroundDisplayController.get(react).injectDirectTap(normalizedX, normalizedY, displayId).toString(),
                )
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun backgroundInjectSwipe(
        fromX: Double,
        fromY: Double,
        toX: Double,
        toY: Double,
        durationMs: Int,
        displayId: Int,
        promise: Promise,
    ) {
        probeExecutor.execute {
            try {
                promise.resolve(
                    BackgroundDisplayController.get(react)
                        .injectDirectSwipe(fromX, fromY, toX, toY, durationMs, displayId)
                        .toString(),
                )
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun backgroundInjectKey(key: String, displayId: Int, promise: Promise) {
        probeExecutor.execute {
            try {
                promise.resolve(BackgroundDisplayController.get(react).injectDirectKey(key, displayId).toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun isIgnoringBatteryOptimizations(promise: Promise) {
        promise.resolve(react.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(react.packageName))
    }

    @ReactMethod
    fun getRunKeepScreenOn(promise: Promise) { promise.resolve(RunWindowPower.enabled(react)) }

    @ReactMethod
    fun setRunKeepScreenOn(value: Boolean, promise: Promise) {
        try { RunWindowPower.setEnabled(react, value); promise.resolve(value) } catch (failure: Exception) { fail(promise, failure) }
    }

    @ReactMethod
    fun getBackgroundAutoStart(promise: Promise) {
        try {
            promise.resolve(JSONObject().put("enabled", BackgroundModeStore(react).enabled()).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun setBackgroundAutoStart(enabled: Boolean, promise: Promise) {
        try {
            BackgroundModeStore(react).setEnabled(enabled)
            if (!enabled) {
                // Stop waiting for a grant when the user turns auto-start off;
                // an already running display is intentionally left alone.
                BackgroundDisplayController.get(react).disarmAutoStart()
            }
            promise.resolve(JSONObject().put("enabled", enabled).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    private fun buildPhoneCapabilitiesJson(): JSONObject {
        val supported = Build.VERSION.SDK_INT >= 31
        val keyguard = react.getSystemService(KeyguardManager::class.java)
        val managerEnabled = react.getSystemService(NotificationManager::class.java)
            ?.areNotificationsEnabled() != false
        val postPermGranted = if (Build.VERSION.SDK_INT >= 33) {
            react.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val notificationsEnabled = managerEnabled && postPermGranted
        val ignoringBatteryOptimizations = if (Build.VERSION.SDK_INT >= 23) {
            react.getSystemService(PowerManager::class.java)
                ?.isIgnoringBatteryOptimizations(react.packageName) == true
        } else {
            true
        }
        val a11yDiag = if (supported) OutpostAccessibilityService.diagnose(react) else null
        return JSONObject()
            .put("supported", supported)
            .put("accessibilityEnabled", supported && (a11yDiag?.enabled == true))
            .put("accessibilityConnected", supported && (a11yDiag?.connected == true))
            .put("accessibilityShortcutOnly", supported && (a11yDiag?.shortcutOnly == true))
            .put("accessibilityDiagnostic", a11yDiag?.diagnostic ?: JSONObject.NULL)
            .put("overlayAllowed", PhoneBridge.canDrawOverlays(react))
            .put("screenLocked", keyguard?.isKeyguardLocked == true)
            .put("notificationsEnabled", notificationsEnabled)
            .put("phoneData", AndroidPhoneData(react).run { JSONObject()
                .put("calendarRead", granted(android.Manifest.permission.READ_CALENDAR))
                .put("calendarWrite", granted(android.Manifest.permission.WRITE_CALENDAR))
                .put("contacts", granted(android.Manifest.permission.READ_CONTACTS))
                .put("images", granted(imagePermission)).put("selectedImages", partialImages()) })
            .put("ignoringBatteryOptimizations", ignoringBatteryOptimizations)
    }

    private fun emitCapabilitiesNow() {
        if (!react.hasActiveReactInstance()) return
        val payload = runCatching { buildPhoneCapabilitiesJson().toString() }.getOrNull() ?: return
        runCatching {
            react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(CAPABILITIES_EVENT_NAME, payload)
        }
    }

    @ReactMethod
    fun getPhoneCapabilities(promise: Promise) {
        try {
            promise.resolve(buildPhoneCapabilitiesJson().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun openAccessibilitySettings(promise: Promise) {
        try {
            releaseIdleDisplayForSystemAuth()
            val component = ComponentName(
                react.packageName,
                OutpostAccessibilityService::class.java.name,
            ).flattenToString()
            val targeted = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(":settings:fragment_args_key", component)
                .putExtra(
                    ":settings:show_fragment_args",
                    Bundle().apply { putString(":settings:fragment_args_key", component) },
                )
            val launched = runCatching {
                react.startActivity(targeted)
                true
            }.getOrDefault(false)
            if (!launched) {
                react.startActivity(
                    Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            }
            promise.resolve(true)
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun openOverlaySettings(promise: Promise) {
        try {
            releaseIdleDisplayForSystemAuth()
            react.startActivity(
                Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${react.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            promise.resolve(true)
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun setOverlayTheme(mode: String, promise: Promise) {
        try {
            AgentOverlayController.saveThemeMode(react, mode)
            promise.resolve(true)
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    // ── 双品牌桌面身份 ──────────────────────────────────────────────────

    @ReactMethod
    fun activeLauncherBrand(promise: Promise) {
        try {
            promise.resolve(brandLauncher.activeBrand())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun switchLauncherBrand(brand: String, promise: Promise) {
        try {
            require(brand in setOf("rurea", "hotaru")) { "未知的桌面品牌：$brand" }
            promise.resolve(brandLauncher.switchBrand(brand))
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun syncDisplayName(name: String, promise: Promise) {
        try {
            val trimmed = name.trim()
            require(trimmed.codePointCount(0, trimmed.length) in 1..24 && trimmed.none { it.isISOControl() }) { "显示名无效" }
            AgentService.setDisplayName(react, trimmed)
            promise.resolve(true)
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun pickBrandIcon(promise: Promise) {
        brandLauncher.pickIcon(promise)
    }

    @ReactMethod
    fun clearBrandIcon(promise: Promise) = packageExecutor.execute {
        try {
            brandLauncher.clearCustomIcon()
            promise.resolve(true)
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun requestPinnedShortcut(name: String, iconUri: String?, promise: Promise) = packageExecutor.execute {
        try {
            promise.resolve(brandLauncher.requestPinnedShortcut(name, iconUri))
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun openNotificationSettings(promise: Promise) {
        try {
            val opened = if (Build.VERSION.SDK_INT >= 26) {
                runCatching {
                    react.startActivity(
                        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(Settings.EXTRA_APP_PACKAGE, react.packageName)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                    true
                }.getOrDefault(false)
            } else {
                false
            }
            if (!opened) {
                react.startActivity(
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${react.packageName}"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            }
            promise.resolve(true)
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun openBatteryOptimizationSettings(promise: Promise) {
        try {
            var opened = false
            if (Build.VERSION.SDK_INT >= 23) {
                val ignoring = react.getSystemService(PowerManager::class.java)
                    ?.isIgnoringBatteryOptimizations(react.packageName) == true
                if (!ignoring) {
                    opened = runCatching {
                        react.startActivity(
                            Intent(
                                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                Uri.parse("package:${react.packageName}"),
                            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                        )
                        true
                    }.getOrDefault(false)
                }
                if (!opened) {
                    opened = runCatching {
                        react.startActivity(
                            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                        )
                        true
                    }.getOrDefault(false)
                }
            }
            if (!opened) {
                react.startActivity(
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${react.packageName}"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            }
            promise.resolve(true)
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun getModelSettings(promise: Promise) {
        if (!supported()) { promise.resolve(unsupported().toString()); return }
        try {
            promise.resolve(AgentSettingsStore(react).read().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun saveModelSettings(protocol: String, baseUrl: String, model: String, apiKey: String?, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentSettingsStore(react).save(protocol, baseUrl, model, apiKey).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun clearModelSettings(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentSettingsStore(react).clear().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun listModelProfiles(promise: Promise) {
        if (!supported()) {
            promise.resolve(
                JSONObject()
                    .put("supported", false)
                    .put("activeProfileId", "default")
                    .put("thinkingEffort", "auto")
                    .put("approvalMode", "strict")
                    .put("webSearchMode", "auto")
                    .put("profiles", org.json.JSONArray())
                    .toString(),
            )
            return
        }
        try {
            promise.resolve(AgentSettingsStore(react).listProfiles().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun saveModelProfile(
        id: String?,
        name: String,
        protocol: String,
        baseUrl: String,
        model: String,
        apiKey: String?,
        clearKey: Boolean,
        thinkingEffort: String?,
        activate: Boolean,
        promise: Promise,
    ) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(
                AgentRuntime.get(react).updateSelectedProfile(activate) { settings -> settings.saveProfile(
                    id = id,
                    name = name,
                    protocol = protocol,
                    baseUrl = baseUrl,
                    model = model,
                    apiKey = apiKey,
                    clearKey = clearKey,
                    thinkingEffort = thinkingEffort ?: "auto",
                    activate = activate,
                ) }.toString(),
            )
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun selectModelProfile(id: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            val result = AgentRuntime.get(react).updateSelectedProfile(true) { it.selectProfile(id) }
            promise.resolve(result.toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun saveModelProfileV2(
        payloadJson: String,
        apiKey: String?,
        customHeaders: String?,
        promise: Promise,
    ) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            val obj = JSONObject(payloadJson)
            val id = obj.optString("id").takeIf { it.isNotBlank() && it != "null" }
            val name = obj.optString("name", "")
            val protocol = obj.optString("protocol", "OPENAI_COMPAT")
            val baseUrl = obj.optString("baseUrl", "")
            val model = obj.optString("model", "")
            val clearKey = obj.optBoolean("clearKey", false)
            val clearHeaders = obj.optBoolean("clearHeaders", false)
            val thinkingEffort = obj.optString("thinkingEffort", "auto")
            val activate = obj.optBoolean("activate", true)
            val enabledModels = obj.optJSONArray("enabledModels")?.let { arr ->
                (0 until arr.length()).mapNotNull { arr.optString(it).trim().takeIf(String::isNotEmpty) }
            }
            val availableModels = obj.optJSONArray("availableModels")?.let { arr ->
                (0 until arr.length()).mapNotNull { arr.optString(it).trim().takeIf(String::isNotEmpty) }
            }
            val result = AgentRuntime.get(react).updateSelectedProfile(activate) { settings ->
                settings.saveProfile(
                    id = id,
                    name = name,
                    protocol = protocol,
                    baseUrl = baseUrl,
                    model = model,
                    apiKey = apiKey,
                    clearKey = clearKey,
                    thinkingEffort = thinkingEffort,
                    activate = activate,
                    enabledModels = enabledModels,
                    availableModels = availableModels,
                    customHeaders = customHeaders,
                    clearHeaders = clearHeaders,
                )
            }
            AgentRuntime.get(react).refreshPrivateIndexes()
            promise.resolve(result.toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun selectProfileModel(id: String, model: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            val result = AgentRuntime.get(react).updateSelectedProfile(true) { it.selectProfileModel(id, model) }
            promise.resolve(result.toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun setProfileEnabledModels(
        id: String,
        enabledJson: String,
        availableJson: String?,
        promise: Promise,
    ) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            val enabledArr = org.json.JSONArray(enabledJson)
            val enabled = (0 until enabledArr.length()).mapNotNull { enabledArr.optString(it).trim().takeIf(String::isNotEmpty) }
            val available = availableJson?.takeIf(String::isNotBlank)?.let { raw ->
                val arr = org.json.JSONArray(raw)
                (0 until arr.length()).mapNotNull { arr.optString(it).trim().takeIf(String::isNotEmpty) }
            }
            val result = AgentRuntime.get(react).updateSelectedProfile(false) {
                it.setProfileEnabledModels(id, enabled, available)
            }
            promise.resolve(result.toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun fetchModelCatalog(
        profileId: String?,
        protocol: String,
        baseUrl: String,
        apiKey: String?,
        customHeaders: String?,
        promise: Promise,
    ) {
        if (!supported()) {
            promise.resolve(
                JSONObject()
                    .put("ok", false)
                    .put("models", org.json.JSONArray())
                    .put("latencyMs", 0)
                    .put("errorCode", "AGENT_UNSUPPORTED")
                    .put("message", "当前系统版本不支持本机 Agent")
                    .toString(),
            )
            return
        }
        val cleanUrl = baseUrl.trim()
        if (cleanUrl.isEmpty() || !modelBaseUrlAllowed(cleanUrl)) {
            promise.resolve(
                JSONObject()
                    .put("ok", false)
                    .put("models", org.json.JSONArray())
                    .put("latencyMs", 0)
                    .put("errorCode", "insecure-base-url")
                    .put("message", "服务地址必须使用 HTTPS（仅 localhost / 127.0.0.1 可用 HTTP）")
                    .toString(),
            )
            return
        }
        val resolved = try {
            AgentSettingsStore(react).resolveCatalogRequest(profileId, protocol, cleanUrl, apiKey, customHeaders)
        } catch (error: Exception) {
            promise.resolve(
                JSONObject()
                    .put("ok", false)
                    .put("models", org.json.JSONArray())
                    .put("latencyMs", 0)
                    .put("errorCode", "invalid-headers")
                    .put("message", error.message ?: "请检查自定义请求头格式")
                    .toString(),
            )
            return
        }
        if (resolved == null) {
            promise.resolve(
                JSONObject()
                    .put("ok", false)
                    .put("models", org.json.JSONArray())
                    .put("latencyMs", 0)
                    .put("errorCode", "missing-key")
                    .put("message", "请先填写 API Key")
                    .toString(),
            )
            return
        }
        probeExecutor.execute {
            try {
                val res = ModelCatalogFetcher.fetch(
                    protocol = resolved.first,
                    baseUrl = cleanUrl,
                    apiKey = resolved.second,
                    customHeaders = resolved.third,
                    transport = UrlConnectionTransport(timeoutCapMs = 12_000),
                )
                val models = org.json.JSONArray()
                for (item in res.models) {
                    models.put(
                        JSONObject()
                            .put("id", item.id)
                            .apply { item.displayName?.let { put("displayName", it) } },
                    )
                }
                val payload = JSONObject()
                    .put("ok", res.ok)
                    .put("models", models)
                    .put("latencyMs", res.latencyMs)
                res.errorCode?.let { payload.put("errorCode", it) }
                res.message?.let { payload.put("message", it) }
                promise.resolve(payload.toString())
            } catch (_: Exception) {
                promise.resolve(
                    JSONObject()
                        .put("ok", false)
                        .put("models", org.json.JSONArray())
                        .put("latencyMs", 1)
                        .put("errorCode", "model-transport")
                        .put("message", "暂时无法拉取模型列表，可手动填写模型名")
                        .toString(),
                )
            }
        }
    }

    @ReactMethod
    fun setProfileContextWindow(id: String, contextWindow: Double, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            val override = if (contextWindow > 0) contextWindow.toInt() else null
            promise.resolve(AgentSettingsStore(react).setProfileContextWindow(id, override).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun resumeRun(runId: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            val state = AgentRuntime.get(react).resumeRun(runId) {
                val intent = Intent(react, AgentService::class.java).setAction(AgentService.ACTION_RUN)
                if (Build.VERSION.SDK_INT >= 26) react.startForegroundService(intent) else react.startService(intent)
            }
            promise.resolve(state.toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun compactSession(promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        val origin = AgentRuntime.get(react)
        probeExecutor.execute {
            try {
                promise.resolve(origin.compactActiveSession().toString())
            } catch (error: Exception) {
                fail(promise, error)
            }
        }
    }

    @ReactMethod
    fun setSessionProfile(sessionId: String, profileId: String?, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentRuntime.get(react).setSessionProfile(sessionId, profileId).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun deleteModelProfile(id: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentSettingsStore(react).deleteProfile(id).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun setThinkingEffort(effort: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentSettingsStore(react).setThinkingEffort(effort).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun setApprovalMode(mode: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentSettingsStore(react).setApprovalMode(mode).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun getAppAccess(promise: Promise) {
        packageExecutor.execute {
            try {
                val settings = AgentSettingsStore(react)
                val blocked = settings.blockedPackages()
                val rows = react.packageManager.getInstalledApplications(0).filter {
                    it.packageName != react.packageName && it.flags and android.content.pm.ApplicationInfo.FLAG_SYSTEM == 0
                }.map { app -> org.json.JSONObject()
                    .put("packageName", app.packageName).put("name", react.packageManager.getApplicationLabel(app).toString())
                    .put("blocked", app.packageName in blocked)
                    .put("recommended", com.dshpocket.agent.core.AppAccessPolicy.isRecommendedBlocked(app.packageName)) }
                promise.resolve(org.json.JSONObject().put("apps", org.json.JSONArray(rows))
                    .put("repairEnabled", settings.accessibilityRepairEnabled())
                    .put("floatingCapsule", settings.capsuleEnabled())
                    .put("capsuleArc", JSONObject(settings.arcQuickConfig().encode()))
                    .put("autoMute", settings.backgroundAutoMuteEnabled()).toString())
            } catch (error: Exception) { promise.reject("APP_ACCESS", error) }
        }
    }

    @ReactMethod
    fun setAppAccess(packageName: String, blocked: Boolean, promise: Promise) {
        promise.resolve(AgentSettingsStore(react).setPackageBlocked(packageName, blocked))
    }

    @ReactMethod
    fun setAccessibilityRepair(enabled: Boolean, promise: Promise) {
        val saved = AgentSettingsStore(react).setAccessibilityRepairEnabled(enabled)
        if (saved) BackgroundDisplayController.get(react).requestAccessibilityRepair()
        promise.resolve(saved)
    }

    @ReactMethod
    fun setBackgroundAutoMute(enabled: Boolean, promise: Promise) {
        val saved = AgentSettingsStore(react).setBackgroundAutoMuteEnabled(enabled)
        if (saved && !enabled) BackgroundAudioController.restoreAll(react)
        promise.resolve(saved)
    }

    @ReactMethod
    fun setWeChatFileTransferAllowed(allowed: Boolean, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentSettingsStore(react).setWeChatFileTransferAllowed(allowed))
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    // ── R27.9.8 本机系统助手 MCP ────────────────────────────────
    @ReactMethod
    fun getSystemAssistantStatus(promise: Promise) = packageExecutor.execute {
        try { promise.resolve(SystemAssistantBridge.status(react).toString()) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun setSystemAssistantEnabled(enabled: Boolean, promise: Promise) = packageExecutor.execute {
        try { promise.resolve(AgentSettingsStore(react).setSystemAssistantEnabled(enabled)) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun setSystemAssistantForegroundFallback(enabled: Boolean, promise: Promise) = packageExecutor.execute {
        try { promise.resolve(AgentSettingsStore(react).setSystemAssistantForegroundFallback(enabled)) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun setSystemAssistantCustomPackage(packageName: String, promise: Promise) = packageExecutor.execute {
        try { promise.resolve(AgentSettingsStore(react).setSystemAssistantCustomPackage(packageName)) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun clearSystemAssistantLog(promise: Promise) = packageExecutor.execute {
        try { promise.resolve(SystemAssistantBridge.clearLog(react)) }
        catch (error: Exception) { fail(promise, error) }
    }

    @ReactMethod
    fun r18Acceptance(action: String, promise: Promise) {
        if (!BuildConfig.DEBUG || react.packageName != "com.dshoutpost.p1.p6next") {
            promise.reject("R18", "isolated debug only")
            return
        }
        acceptanceExecutor.execute {
            try {
                val result = when (action) {
                    "disconnect_client" -> OutpostAccessibilityService.disconnectClientForAcceptance(react)
                    "ledger" -> BackgroundAudioController.status(react)
                    else -> error("Unknown acceptance probe")
                }
                promise.resolve(JSONObject().put("result", result).toString())
            } catch (error: Exception) { promise.reject("R18", error) }
        }
    }

    @ReactMethod
    fun setWebSearchMode(mode: String, promise: Promise) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(AgentSettingsStore(react).setWebSearchMode(mode).toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun getWebSearchSettings(promise: Promise) {
        if (!supported()) {
            promise.resolve(
                JSONObject()
                    .put("mode", "auto")
                    .put("provider", "free_auto")
                    .put("customBaseUrl", "")
                    .put("allowPrivateSearxngHttp", false)
                    .put("hasKey", false)
                    .toString(),
            )
            return
        }
        try {
            promise.resolve(AgentSettingsStore(react).readSearchSettings().toString())
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun saveWebSearchSettings(
        mode: String,
        provider: String,
        customBaseUrl: String?,
        apiKey: String?,
        clearKey: Boolean,
        allowPrivateSearxngHttp: Boolean,
        promise: Promise,
    ) {
        if (!supported()) { promise.reject("AGENT_UNSUPPORTED", "AGENT_UNSUPPORTED"); return }
        try {
            promise.resolve(
                AgentSettingsStore(react).saveSearchSettings(
                    mode = mode,
                    provider = provider,
                    customBaseUrl = customBaseUrl,
                    apiKey = apiKey,
                    clearKey = clearKey,
                    allowPrivateSearxngHttp = allowPrivateSearxngHttp,
                ).toString(),
            )
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun testWebSearch(
        provider: String,
        customBaseUrl: String?,
        apiKey: String?,
        allowPrivateSearxngHttp: Boolean,
        query: String?,
        promise: Promise,
    ) {
        if (!supported()) {
            promise.resolve(
                JSONObject()
                    .put("ok", false)
                    .put("latencyMs", 0)
                    .put("errorCode", "AGENT_UNSUPPORTED")
                    .put("message", "当前系统版本不支持本机 Agent")
                    .toString(),
            )
            return
        }
        val parsedProvider = WebSearchProvider.fromWire(provider)
        val cleanUrl = customBaseUrl?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanUrl != null) {
            val urlAllowed = if (parsedProvider == WebSearchProvider.SEARXNG) {
                mcpEndpointAllowed(cleanUrl, allowPrivateSearxngHttp)
            } else {
                WebUrlPolicy.isSafeResultUrlSyntax(cleanUrl)
            }
            if (!urlAllowed) {
                promise.resolve(
                    JSONObject()
                        .put("ok", false)
                        .put("latencyMs", 0)
                        .put("errorCode", "WEB_URL_BLOCKED")
                        .put("message", "搜索端点地址不合法：请使用公网 HTTPS（仅 SearXNG 可勾选局域网 HTTP）")
                        .toString(),
                )
                return
            }
        }
        val cfg = try {
            AgentSettingsStore(react).resolveSearchProbeConfig(
                provider = provider,
                customBaseUrl = customBaseUrl,
                apiKey = apiKey,
                allowPrivateSearxngHttp = allowPrivateSearxngHttp,
            )
        } catch (error: Exception) {
            fail(promise, error)
            return
        }
        val testQuery = query?.trim()?.takeIf { it.isNotEmpty() } ?: "today UTC time"
        probeExecutor.execute {
            val startedAt = System.currentTimeMillis()
            try {
                val res = WebSearchClient().search(cfg, testQuery, count = 3)
                val latencyMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L)
                val preview = res.items.firstOrNull()?.let { "${it.title}\n${it.url}" }
                val payload = JSONObject()
                    .put("ok", res.ok)
                    .put("latencyMs", latencyMs)
                    .put("providerUsed", res.providerUsed)
                    .put("resultCount", res.items.size)
                    .put("preview", preview ?: JSONObject.NULL)
                    .put("errorCode", res.errorCode ?: JSONObject.NULL)
                    .put("message", res.message ?: JSONObject.NULL)
                promise.resolve(payload.toString())
            } catch (error: Exception) {
                val latencyMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L)
                promise.resolve(
                    JSONObject()
                        .put("ok", false)
                        .put("latencyMs", latencyMs)
                        .put("errorCode", "SEARCH_TRANSPORT")
                        .put("message", error.message?.take(300) ?: error.javaClass.simpleName)
                        .toString(),
                )
            }
        }
    }

    @ReactMethod
    fun scheduleSkillRoutine(
        skillSlug: String,
        title: String,
        prompt: String,
        delaySeconds: Double,
        repeatDaily: Boolean,
        dailyHour: Double,
        dailyMinute: Double,
        promise: Promise,
    ) {
        try {
            promise.resolve(
                AgentRuntime.get(react).scheduleSkillRoutine(
                    skillSlug = skillSlug,
                    title = title,
                    prompt = prompt,
                    delaySeconds = if (delaySeconds > 0) delaySeconds.toLong() else null,
                    repeatDaily = repeatDaily,
                    dailyHour = if (dailyHour >= 0) dailyHour.toInt() else null,
                    dailyMinute = if (dailyMinute >= 0) dailyMinute.toInt() else null,
                ).toString(),
            )
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    @ReactMethod
    fun consumePendingSkillLaunch(promise: Promise) {
        try {
            val payload = AgentRuntime.consumePendingSkillLaunch()
            promise.resolve(payload?.toString() ?: "")
        } catch (error: Exception) {
            fail(promise, error)
        }
    }

    /**
     * Read-only connectivity probe against the configured endpoint. Runs on a
     * daemon executor without touching foreground service state, history, memory,
     * or exposing any saved Keystore credential back to JS.
     */
    @ReactMethod
    fun testModelConnection(
        protocol: String,
        baseUrl: String,
        model: String,
        apiKey: String?,
        promise: Promise,
    ) {
        if (!supported()) {
            promise.resolve(
                JSONObject()
                    .put("ok", false)
                    .put("latencyMs", 0)
                    .put("errorCode", "AGENT_UNSUPPORTED")
                    .put("message", "当前系统版本不支持本机 Agent")
                    .toString(),
            )
            return
        }
        val cleanUrl = baseUrl.trim()
        val cleanModel = model.trim()
        if (cleanUrl.isEmpty() || !modelBaseUrlAllowed(cleanUrl)) {
            promise.resolve(
                JSONObject()
                    .put("ok", false)
                    .put("latencyMs", 0)
                    .put("errorCode", "insecure-base-url")
                    .put("message", "Base URL 必须使用 HTTPS（仅 localhost / 127.0.0.1 可用 HTTP）")
                    .toString(),
            )
            return
        }
        if (cleanModel.isEmpty()) {
            promise.resolve(
                JSONObject()
                    .put("ok", false)
                    .put("latencyMs", 0)
                    .put("errorCode", "missing-model")
                    .put("message", "请先填写模型名称")
                    .toString(),
            )
            return
        }
        val config = try {
            AgentSettingsStore(react).resolveProbeConfig(protocol, cleanUrl, cleanModel, apiKey)
        } catch (error: Exception) {
            fail(promise, error)
            return
        }
        if (config == null) {
            promise.resolve(
                JSONObject()
                    .put("ok", false)
                    .put("latencyMs", 0)
                    .put("errorCode", "missing-key")
                    .put("message", "请填写 API Key；更改服务商地址后需重新输入")
                    .toString(),
            )
            return
        }
        probeExecutor.execute {
            val startedAt = System.currentTimeMillis()
            try {
                val result = ModelCapabilityProbe.run(CloudModelClient(config, UrlConnectionTransport(timeoutCapMs = 12_000)))
                val payload = JSONObject().put("ok", result.connected)
                    .put("latencyMs", (System.currentTimeMillis() - startedAt).coerceAtLeast(1L))
                    .put("vision", result.vision.name.lowercase()).put("tools", result.tools.name.lowercase())
                result.error?.let { payload.put("errorCode", it).put("message", if (it == "timeout") "连接超时，请重试" else "模型连接失败，请检查配置") }
                promise.resolve(payload.toString())
            } catch (error: Exception) {
                val latencyMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L)
                promise.resolve(
                    JSONObject()
                        .put("ok", false)
                        .put("latencyMs", latencyMs)
                        .put("errorCode", "model-transport")
                        .put("message", "模型连接暂时不可用")
                        .toString(),
                )
            }
        }
    }

    @ReactMethod
    fun addListener(eventName: String) {
        if (eventName != STREAM_EVENT_NAME || !supported()) return
        if (streamListeners.incrementAndGet() == 1) {
            AgentRuntime.get(react).setStreamListener { update -> onRuntimeStream(update) }
        }
    }

    @ReactMethod
    fun removeListeners(count: Double) {
        val remove = count.toInt().coerceAtLeast(1)
        val remaining = streamListeners.updateAndGet { current -> (current - remove).coerceAtLeast(0) }
        if (remaining == 0) detachStreamListener()
    }

    override fun invalidate() {
        PhoneBridge.removeCapabilityListener(capabilityListener)
        AndroidQuickPass.removeListener(quickPassListener)
        streamMain.removeCallbacks(capabilityEmitRunnable)
        detachStreamListener()
        // Interrupts an in-flight startAndWait, which treats interruption as "stop
        // waiting" and returns rather than blocking on a module being torn down.
        runCatching { startExecutor.shutdownNow() }
        runCatching { probeExecutor.shutdownNow() }
        miniDocuments.close()
        backups.close()
        personaDocuments.close()
        brandLauncher.close()
        heartbeatExecutor.shutdownNow()
        packageExecutor.shutdownNow()
        acceptanceExecutor.shutdownNow()
        treePicker.close()
        ownerDocuments.values.forEach { it.close() }
        workspaceDocuments.close()
        runCatching { BackgroundDisplayController.close(react) }
        super.invalidate()
    }

    private fun onRuntimeStream(update: AgentRuntime.StreamUpdate) {
        if (streamListeners.get() <= 0) return
        synchronized(streamLock) {
            pendingStreams[update.threadId] = update
            if (update.immediate) {
                // Deliver earlier thread-change events before a subsequent delta can replace them.
                val immediate = pendingStreams.remove(update.threadId) ?: return
                streamMain.post { emitStreamNow(immediate) }
            } else if (!flushScheduled) {
                flushScheduled = true
                val delay = (STREAM_THROTTLE_MS - (System.currentTimeMillis() - lastStreamEmitAt)).coerceAtLeast(0L)
                streamMain.postDelayed(flushStream, delay)
            }
        }
    }

    private fun emitStreamNow(update: AgentRuntime.StreamUpdate) {
        if (streamListeners.get() <= 0 || !react.hasActiveReactInstance()) return
        val payload = JSONObject()
            .put("threadId", update.threadId)
            .put("runId", update.runId ?: JSONObject.NULL)
            .put("phase", update.phase)
            .put("step", update.step)
            .put("streamText", update.streamText ?: JSONObject.NULL)
            .put("thinkingText", update.thinkingText ?: JSONObject.NULL)
            .put("thinkingLive", update.thinkingLive)
            .put("thinkingMs", update.thinkingMs ?: JSONObject.NULL)
            .put("usage", update.usage ?: JSONObject.NULL)
            .put("compactionNotice", update.compactionNotice ?: JSONObject.NULL)
            .put("retryNotice", update.retryNotice ?: JSONObject.NULL)
            .put("deliverables", deliverablesJson(update.deliverables))
            .apply {
                update.batchEvent?.let { put("batchEvent", it) }
                update.progressEvent?.let { put("progressEvent", it) }
                if (update.threadChanged) put("threadChanged", true)
            }
            .toString()
        runCatching {
            react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(STREAM_EVENT_NAME, payload)
        }
    }

    private fun detachStreamListener() {
        streamListeners.set(0)
        synchronized(streamLock) { pendingStreams.clear(); flushScheduled = false }
        streamMain.removeCallbacks(flushStream)
        if (supported()) runCatching { AgentRuntime.get(react).setStreamListener(null) }
    }

    private fun supported() = Build.VERSION.SDK_INT >= 26

    private fun unsupported(): JSONObject = JSONObject().put("supported", false).put("ok", false).put("phase", "idle")

    private fun fail(promise: Promise, error: Throwable) {
        val message = error.message?.take(500) ?: error.javaClass.simpleName
        val code = message.takeIf { it.matches(Regex("[A-Z_]{1,80}")) } ?: "AGENT_ERROR"
        promise.reject(code, message)
    }
}

class AgentPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(AgentModule(reactContext), HapticFeedbackModule(reactContext), MotionPreferenceModule(reactContext), VoiceInputModule(reactContext), VoiceCallModule(reactContext), SpeechSettingsModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        listOf(MiniAppViewManager(), RureaCallBackgroundViewManager())
}
