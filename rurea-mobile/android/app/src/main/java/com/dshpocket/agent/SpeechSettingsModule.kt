package com.dshpocket.agent

import android.app.Activity
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.speech.SpeechRecognizer
import com.dshpocket.agent.core.SpeechPackManifest
import com.facebook.react.bridge.*
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

class SpeechSettingsModule(private val react: ReactApplicationContext) : ReactContextBaseJavaModule(react) {
    override fun getName() = "RureaSpeechSettings"
    private val packs by lazy { SpeechPacks.get(react) }
    private val profiles = VoiceProfileStore(react)
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    @Volatile private var closed = false
    private var picker: Pair<SpeechPackManifest, Promise>? = null
    private var preview: ProfileCallVoice? = null
    private var previewPromise: Promise? = null
    private fun stopPreview() { preview?.close(); preview = null; previewPromise?.resolve("试听已结束"); previewPromise = null }
    private fun action(p: Promise, block: () -> Any?) { try { p.resolve(block()) } catch (_: Exception) { p.reject("VOICE_SETTINGS", "请检查档案、端点、请求头与输入格式") } }
    private fun reusableModelProfiles(): JSONArray {
        val result = JSONArray()
        val list = runCatching { AgentSettingsStore(react).listProfiles().optJSONArray("profiles") }.getOrNull() ?: return result
        for (i in 0 until list.length()) {
            val row = list.optJSONObject(i) ?: continue
            if (!row.optBoolean("hasKey", false)) continue
            result.put(
                JSONObject()
                    .put("id", row.optString("id"))
                    .put("name", row.optString("name"))
                    .put("protocol", row.optString("protocol"))
                    .put("baseUrl", row.optString("baseUrl")),
            )
        }
        return result
    }

    @ReactMethod fun snapshot(p: Promise) = action(p) {
        val systemAsr = runCatching { SpeechRecognizer.isRecognitionAvailable(react) }.getOrDefault(false)
        profiles.snapshot()
            .put("pack", packs.state())
            .put("preset", SpeechPacks.preset.json())
            .put("systemAsrAvailable", systemAsr)
            .put("reusableModels", reusableModelProfiles())
            .toString()
    }
    @ReactMethod fun policy(value: String, p: Promise) = action(p) { profiles.setPolicy(value); true }
    @ReactMethod fun save(raw: String, key: String, headers: String, p: Promise) = action(p) { profiles.save(raw, key, headers); AgentRuntime.get(react).refreshPrivateIndexes(); true }
    @ReactMethod fun saveAndSelect(raw: String, key: String, headers: String, reuseProfileId: String?, confirmed: Boolean, p: Promise) = action(p) {
        val effectiveKey = key.trim().ifEmpty {
            reuseProfileId?.trim()?.takeIf(String::isNotEmpty)?.let { id ->
                AgentSettingsStore(react).decryptKeyForInternalReuse(id)?.second
            }.orEmpty()
        }
        val parsedId = JSONObject(raw).getString("id")
        profiles.save(raw, effectiveKey, headers)
        if (confirmed) profiles.select(parsedId, true)
        AgentRuntime.get(react).refreshPrivateIndexes()
        true
    }
    @ReactMethod fun select(id: String, confirmed: Boolean, p: Promise) = action(p) { profiles.select(id, confirmed); true }
    @ReactMethod fun remove(id: String, p: Promise) = action(p) { profiles.delete(id); true }
    @ReactMethod fun cancelPack() { Thread { packs.cancel() }.start() }
    @ReactMethod fun uninstall(p: Promise) { worker.execute { action(p) { packs.uninstall(); true } } }
    private fun install(manifest: SpeechPackManifest, uri: android.net.Uri?, p: Promise) {
        submitInstall(p) {
            try { packs.install(manifest, uri?.let { { requireNotNull(react.contentResolver.openInputStream(react.externalDocument(it))) } }); p.resolve(true) }
            catch (e: Exception) {
                val message = e.message?.takeIf { it in setOf("SHA-256 或文件大小校验失败", "安装已取消", "解码组件签名校验失败", "语音包模型不可用", "语音包超过大小上限") }
                p.reject("VOICE_PACK", message ?: "安装失败，请检查清单、文件和网络后重试")
            } finally { packs.finishInstall() }
        }
    }
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != 25408) return
            val (manifest, p) = picker ?: return; picker = null
            val uri = data?.data
            if (resultCode == Activity.RESULT_OK && uri != null) install(manifest, uri, p) else { packs.finishInstall(); p.resolve(false) }
        }
    }
    init { react.addActivityEventListener(listener) }
    private fun submitInstall(p: Promise, block: () -> Unit) {
        try {
            worker.execute {
                if (closed) { packs.finishInstall(); p.resolve(false) } else block()
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            packs.finishInstall(); p.resolve(false)
        }
    }
    @ReactMethod fun installPack(raw: String, local: Boolean, p: Promise) {
        if (!packs.reserve()) { p.reject("VOICE_PACK", "已有安装任务"); return }
        submitInstall(p) {
            val manifest = runCatching { packs.manifest(raw) }.getOrElse { packs.finishInstall(); p.reject("VOICE_PACK", "无法读取清单，请检查地址、大小和 SHA-256"); return@submitInstall }
            if (local) pick(manifest, p) else install(manifest, null, p)
        }
    }
    private fun pick(manifest: SpeechPackManifest, p: Promise) {
        main.post {
            if (closed || picker != null) { packs.finishInstall(); p.reject("VOICE_PICKER", "请先完成文件选择"); return@post }
            try { picker = manifest to p; requireNotNull(react.currentActivity).startActivityForResult(
                Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), 25408) }
            catch (_: Exception) { picker = null; packs.finishInstall(); p.reject("VOICE_PICKER", "文件选择器不可用") }
        }
    }
    @ReactMethod fun audition(p: Promise) { main.post {
        if (closed) { p.resolve("试听已结束"); return@post }
        stopPreview()
        if (VoiceCallController.get(react).active) { p.resolve("通话中会在下一句使用当前音色"); return@post }
        previewPromise = p
        var status = "系统音色试听完成"
        preview = ProfileCallVoice(react, {
            preview?.speak("你好，这里是 Rurea。现在听到的是你选择的音色。") { ok ->
                previewPromise = null; stopPreview(); p.resolve(if (ok) status else "未能播放，已保留系统音色选项")
            }
        }, { status = it })
    } }
    @ReactMethod fun endPreview() { main.post { stopPreview() } }
    override fun invalidate() { closed = true; react.removeActivityEventListener(listener); main.post { stopPreview(); picker?.let { packs.finishInstall(); it.second.resolve(false) }; picker = null }; worker.shutdown(); super.invalidate() }
}
