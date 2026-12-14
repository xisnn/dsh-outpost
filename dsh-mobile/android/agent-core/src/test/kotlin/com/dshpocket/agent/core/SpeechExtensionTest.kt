package com.dshpocket.agent.core

import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import kotlinx.serialization.json.*

class SpeechExtensionTest {
    @get:Rule val folder = TemporaryFolder()
    private fun archive(path: String = "model/words") = ByteArrayOutputStream().also { out -> ZipOutputStream(out).use { zip ->
        zip.putNextEntry(ZipEntry(path)); zip.write("model".toByteArray()); zip.closeEntry()
    } }.toByteArray()
    private fun manifest(b: ByteArray, name: String = "中文") = SpeechPackManifest(name, "https://example.org/pack", MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }, b.size.toLong())
    @Test fun manifestRoundTrip() { val m = manifest(archive()); assertEquals(m.json(), SpeechPackManifest.parse(m.json()).json()) }
    @Test fun manifestRejectsInvalidDigestAndSize() {
        for (size in listOf(0L, -1L, SpeechPackManifest.MAX_ARCHIVE + 1)) assertThrows(IllegalArgumentException::class.java) { SpeechPackManifest("test", "", "0".repeat(64), size) }
        assertThrows(IllegalArgumentException::class.java) { SpeechPackManifest("test", "", "123", 10) }
        assertThrows(IllegalArgumentException::class.java) { SpeechPackManifest("test", "file:///data", "0".repeat(64), 10) }
    }
    @Test fun corruptOrOversizedStreamLeavesNoFile() {
        val b = archive(); val store = OfflineSpeechPackStore(folder.root)
        for (invalid in listOf(b + 0, b.copyOf(b.size - 1), b.clone().also { it[5] = (it[5]+1).toByte() })) {
            assertThrows(IllegalArgumentException::class.java) { store.install(manifest(b), invalid.inputStream(), {}, { fail("activated") }) }
            assertNull(store.directory()); assertEquals(0, folder.root.list()!!.size)
        }
    }
    @Test fun installRollbackCancelAndUninstall() {
        val b = archive(); val store = OfflineSpeechPackStore(folder.root); val m = manifest(b)
        val progress = mutableListOf<Long>(); store.install(m, b.inputStream(), { progress += it }) { assertEquals("model", File(it, "model/words").readText()) }
        assertEquals(m.bytes, progress.last()); assertTrue(store.diskBytes() > 0)
        assertThrows(IllegalStateException::class.java) { store.install(manifest(b, "new"), b.inputStream(), { error("cancelled") }, {}) }
        assertThrows(IllegalStateException::class.java) { store.install(manifest(b, "new"), b.inputStream(), {}, { error("decoder rejected") }) }
        assertEquals("中文", store.manifest()!!.name); assertArrayEquals(arrayOf("active"), folder.root.list())
        store.uninstall(); store.uninstall(); assertEquals(0L, store.diskBytes()); assertNull(store.directory())
    }
    @Test fun processDeathDuringReplacementRecoversOldPack() {
        val b = archive(); val store = OfflineSpeechPackStore(folder.root); store.install(manifest(b), b.inputStream(), {}, {})
        assertTrue(File(folder.root, "active").renameTo(File(folder.root, "previous"))); File(folder.root, "incoming").mkdir()
        val reopened = OfflineSpeechPackStore(folder.root); assertEquals("中文", reopened.manifest()!!.name); assertArrayEquals(arrayOf("active"), folder.root.list())
    }
    @Test fun extractionRejectsTraversalAndLimitBeforeWriting() {
        val b = archive("../escape"); val store = OfflineSpeechPackStore(folder.root)
        assertThrows(IllegalArgumentException::class.java) { store.install(manifest(b), b.inputStream(), {}, {}) }
        val out = ByteArrayOutputStream(); assertThrows(IllegalArgumentException::class.java) { SpeechPackIO.copy(ByteArray(42).inputStream(), out, 10) }; assertEquals(0, out.size())
    }
    @Test fun routesAcrossAllAvailabilityCombinations() {
        for (s in listOf(true,false)) for (p in listOf(true,false)) for (c in listOf(true,false)) {
            val local = if (p) VoiceAsrRoute.OFFLINE else VoiceAsrRoute.INSTALL
            val system = if (s) VoiceAsrRoute.SYSTEM else local
            assertEquals(local, VoiceAsrPolicy.resolve("offline_pack", s,p,c)); assertEquals(system, VoiceAsrPolicy.resolve("system",s,p,c))
            assertEquals(if (c) VoiceAsrRoute.CLOUD else system, VoiceAsrPolicy.resolve("auto",s,p,c))
        }
    }
    private val raw = """{"id":"local","name":"测试","speech":"http://127.0.0.1/v1/audio/speech","apiKey":"private","headers":{"X":"private"}}"""
    @Test fun profileMetadataAndSpeechPayloadWhitelist() {
        val profile = VoiceProfile.parse(raw); val meta = profile.metadata().toString(); assertFalse(meta.contains("private")); assertEquals(meta, VoiceProfile.parse(meta).metadata().toString())
        val body = Json.parseToJsonElement(profile.speechRequest("你好")).jsonObject
        assertEquals("你好", body.getValue("input").jsonPrimitive.content); assertEquals("wav",body.getValue("response_format").jsonPrimitive.content)
        assertFalse(body.containsKey("headers")); assertFalse(body.containsKey("apiKey"))
    }
    @Test fun authAndTransportValidation() {
        assertEquals(mapOf("X-Voice" to "yes"), VoiceProfile.headers("""{"X-Voice":"yes"}"""))
        for (h in listOf("""{"Host":"x"}""", """{"X":2}""", """{"X":"x\ny"}""")) assertThrows(Exception::class.java) { VoiceProfile.headers(h) }
        for (url in listOf("http://example.org/api", "https://user:secret@example.org", "https://example.org/?token=x"))
            assertThrows(IllegalArgumentException::class.java) { VoiceProfile.parse(raw.replace("http://127.0.0.1/v1/audio/speech",url)) }
    }
    @Test fun realtimeCollectsOnlyTheSelectedModality() {
        val audio = RealtimeSpeechResponse(false)
        assertFalse(audio.accept("""{"type":"response.audio.delta","delta":"AQI="}""", java.util.Base64.getDecoder()::decode))
        assertTrue(audio.accept("""{"type":"response.done","response":{"status":"completed"}}""") { error("unexpected audio") })
        assertArrayEquals(byteArrayOf(1,2), audio.result())
        val text = RealtimeSpeechResponse(true)
        assertFalse(text.accept("""{"type":"response.done"}""") { error("unexpected audio") })
        assertTrue(text.accept("""{"type":"conversation.item.input_audio_transcription.completed","transcript":"你好"}""") { error("unexpected audio") })
        assertEquals("你好", text.result().toString(Charsets.UTF_8))
        val broken = RealtimeSpeechResponse(false)
        assertThrows(IllegalStateException::class.java) { broken.accept("""{"type":"error"}""") { byteArrayOf() } }
        assertThrows(IllegalStateException::class.java) { broken.result() }
    }
    @Test fun pcmTranscriptionRequestAndRetryWindow() {
        val bytes = wave(byteArrayOf(1,0,2,0),16000); assertEquals("RIFF", String(bytes,0,4)); assertEquals("data", String(bytes,36,4)); assertEquals(48, bytes.size)
        assertThrows(IllegalArgumentException::class.java) { wave(ByteArray(3),16000) }
        val retry = VoiceRetryWindow(); assertTrue(retry.available(5)); retry.failed(5); assertFalse(retry.available(20004)); assertTrue(retry.available(20005))
    }
    @Test fun transcriptionParsingAndFallback() {
        assertEquals("你好", VoiceProfile.transcript("""{"text":" 你好 "}""")); for (raw in listOf("{}", "null", """{"text":42}""")) assertThrows(Exception::class.java) { VoiceProfile.transcript(raw) }
        val profile = VoiceProfile.parse(raw); assertFalse(VoicePlaybackPolicy.cloud(null,true,true)); assertFalse(VoicePlaybackPolicy.cloud(profile,false,true)); assertFalse(VoicePlaybackPolicy.cloud(profile,true,false)); assertTrue(VoicePlaybackPolicy.cloud(profile,true,true))
    }
}
