package com.dshpocket.agent

import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.widget.LinearLayout
import com.dshpocket.agent.core.ActionSafetyPolicy
import com.dshpocket.agent.core.AppCatalog
import com.dshpocket.agent.core.DemonstrationAction
import com.dshpocket.agent.core.DemonstrationDraft
import com.dshpocket.agent.core.DemonstrationDraftBuilder
import com.dshpocket.agent.core.DemonstrationEvent
import com.dshpocket.agent.core.DemonstrationRecorder
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** A single process-local demonstration. Only a confirmed draft reaches the skill store. */
internal object TeachRureaSession {
    private data class Recording(
        val service: OutpostAccessibilityService,
        val runtime: AgentRuntime,
        val goal: String,
        val recorder: DemonstrationRecorder,
        val bar: View,
        val ui: AccessibilityOverlayUi,
    )

    private data class Review(val id: String, val draft: DemonstrationDraft)
    private var recording: Recording? = null
    private var review: Review? = null

    fun start(service: OutpostAccessibilityService, rawGoal: String): JSONObject {
        val goal = DemonstrationDraftBuilder.goal(rawGoal)
        check(recording == null && review == null) { "请先结束或处理上一段示范" }
        val runtime = AgentRuntime.get(service)
        runtime.reserveDemonstration()
        val ui = AccessibilityOverlayUi(service)
        val stateLabel = ui.label("正在学习", 15f)
        val settings = AgentSettingsStore(service)
        val recorder = DemonstrationRecorder(service.packageName) { it !in settings.blockedPackages() }
        val bar = LinearLayout(service).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(ui.dp(16), 0, ui.dp(5), 0)
            background = ui.rounded()
            elevation = ui.dp(4).toFloat()
            addView(stateLabel, LinearLayout.LayoutParams(0, -2, 1f))
            addView(ui.label("暂停").apply {
                gravity = Gravity.CENTER
                minimumHeight = ui.dp(44)
                setPadding(ui.dp(12), 0, ui.dp(12), 0)
                setOnClickListener {
                    recorder.pause(!recorder.paused)
                    stateLabel.text = if (recorder.paused) "已暂停" else "正在学习"
                    text = if (recorder.paused) "继续" else "暂停"
                }
            })
            addView(ui.button("结束示范") { finish(); RureaOverlayInbox.open(service, "teach") })
        }
        try {
            ui.windows.addView(bar, ui.params(WindowManager.LayoutParams.MATCH_PARENT, Gravity.TOP))
            service.setDemonstrationEvents(true)
            recording = Recording(service, runtime, goal, recorder, bar, ui)
        } catch (_: Exception) {
            runCatching { ui.windows.removeViewImmediate(bar) }
            runCatching { service.setDemonstrationEvents(false) }
            runtime.releaseDemonstration()
            error("学习浮条无法显示，示范未开始")
        }
        bar.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(view: View) = Unit
            override fun onViewDetachedFromWindow(view: View) {
                if (recording?.bar === view) discard()
            }
        })
        return state()
    }

    fun state(): JSONObject {
        val active = recording
        val pending = review
        return JSONObject().put("phase", when {
            active != null -> if (active.recorder.paused) "paused" else "recording"
            pending != null -> "review"
            else -> "idle"
        }).apply {
            if (pending != null) {
                put("id", pending.id)
                put("source", pending.draft.source)
                put("goal", pending.draft.goal)
                put("steps", JSONArray(pending.draft.steps.map { JSONObject().put("packageName", it.packageName).put("text", it.text)
                    .put("tool", it.tool).put("startCondition", it.startCondition).put("postCheck", it.postCheck).put("stopCondition", it.stopCondition) }))
            }
        }
    }

    fun record(service: OutpostAccessibilityService, event: AccessibilityEvent) {
        val active = recording ?: return
        if (active.service !== service || !active.bar.isAttachedToWindow || active.recorder.paused) return
        val pkg = event.packageName?.toString() ?: return
        if (event.isPassword || pkg == service.packageName || PhoneBridge.isSensitivePackage(pkg) ||
            AppCatalog.isPaymentRestricted(pkg) || pkg in AgentSettingsStore(service).blockedPackages() ||
            service.mainApplicationPackage(event.windowId) != pkg || service.isMainScreenLocked()
        ) return
        val action = when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> DemonstrationAction.OPEN
            AccessibilityEvent.TYPE_VIEW_CLICKED -> DemonstrationAction.CLICK
            AccessibilityEvent.TYPE_VIEW_LONG_CLICKED -> DemonstrationAction.LONG_CLICK
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> DemonstrationAction.INPUT
            AccessibilityEvent.TYPE_VIEW_SCROLLED -> DemonstrationAction.SCROLL
            else -> return
        }
        val source = if (action == DemonstrationAction.OPEN) null else event.source ?: return
        if (source?.isPassword == true) return
        val id = source?.viewIdResourceName.orEmpty()
        val hint = if (Build.VERSION.SDK_INT >= 26) source?.hintText?.toString().orEmpty() else ""
        val description = source?.takeUnless { it.isEditable || action == DemonstrationAction.INPUT }?.contentDescription?.toString().orEmpty()
        val label = source?.takeUnless { it.isEditable || action == DemonstrationAction.INPUT }?.text?.toString().orEmpty()
        val fields = listOf(id, hint, description, label)
        if (fields.any { !DemonstrationDraftBuilder.safe(it) || ActionSafetyPolicy.isPaymentText(it) }) return
        val target = if (action == DemonstrationAction.OPEN) pkg else
            listOf(hint, description, label, id.substringAfterLast('/')).firstOrNull { it.isNotBlank() }.orEmpty()
        active.recorder.record(DemonstrationEvent(action, pkg, target, event.eventTime, targetId = id))
    }

    fun finish(): JSONObject {
        val active = recording ?: return state()
        val steps = active.recorder.finish()
        stopRecording(active)
        review = Review(UUID.randomUUID().toString(), DemonstrationDraftBuilder.build(active.goal, steps))
        return state()
    }

    fun save(runtime: AgentRuntime, id: String, rawEdits: String): JSONObject {
        val pending = review?.takeIf { it.id == id } ?: error("示范草稿已失效")
        val edits = JSONArray(rawEdits)
        val structured = pending.draft.copy(reviewId = id, steps = pending.draft.steps.mapIndexed { i, step ->
            val row = edits.optJSONObject(i) ?: return@mapIndexed step
            fun field(key: String, fallback: String) = row.optString(key, fallback).trim().also {
                require(it.length <= 130 && DemonstrationDraftBuilder.safe(it)) { "核验条件过长或含敏感信息" }
            }
            step.copy(startCondition = field("startCondition", step.startCondition), postCheck = field("postCheck", step.postCheck),
                stopCondition = field("stopCondition", step.stopCondition))
        })
        val draft = DemonstrationDraftBuilder.edit(structured, List(edits.length()) { i ->
            if (edits.isNull(i)) null else edits.optJSONObject(i)?.getString("text") ?: edits.getString(i)
        })
        val saved = runtime.saveDemonstratedSkill(draft)
        review = null
        return saved
    }

    fun discard() {
        review = null
        recording?.let { active -> active.recorder.clear(); stopRecording(active) }
    }

    fun interrupted(service: OutpostAccessibilityService) {
        recording?.takeIf { it.service === service }?.let { active -> active.recorder.clear(); stopRecording(active) }
    }

    private fun stopRecording(active: Recording) {
        recording = null
        runCatching { active.service.setDemonstrationEvents(false) }
        runCatching { active.ui.windows.removeViewImmediate(active.bar) }
        active.runtime.releaseDemonstration()
    }
}
