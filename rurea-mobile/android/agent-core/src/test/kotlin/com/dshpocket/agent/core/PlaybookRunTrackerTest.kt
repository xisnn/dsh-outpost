package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class PlaybookRunTrackerTest {
    @get:Rule val temp = TemporaryFolder()
    private val app = AppCatalog.InstalledApp("com.example.trails", "Trails", "2.0")
    private val pkg = app.packageName
    private val manual = AppPlaybookPatch(
        summary = "Local trail guides", keywords = listOf("Trails"), entryHints = listOf("旧版路线入口"),
        pitfalls = listOf("从首页浏览"), shortcuts = listOf("https://example.org/trails"),
    )
    private var time = 10L
    private val store get() = AppPlaybookStore(temp.root) { ++time }

    @Test fun `version changes mark even pinned books stale with no other modifications`() {
        val store = store
        store.save(app.copy(appVersion = "1.0"), manual, AppPlaybook.Source.USER)
        val pinned = store.setPinned(pkg, true)
        assertEquals(pinned, store.checkVersionStaleness(pkg, " "))
        assertEquals(pinned, store.checkVersionStaleness(pkg, "1.0"))
        val stale = pinned.copy(stale = true)
        assertEquals(stale, store.checkVersionStaleness(pkg, "2.0"))
        val file = File(temp.root, "app-playbooks.json")
        assertTrue(file.setLastModified(1_000_000))
        val writtenAt = file.lastModified()
        assertEquals(stale, store.markStale(pkg, "2.0"))
        assertEquals(writtenAt, file.lastModified())
        assertEquals(stale, AppPlaybookStore(temp.root).get(pkg))
        assertNull(store.markStale("com.example.missing"))
        assertThrows(IllegalArgumentException::class.java) { store.markStale("com.eg.android.AlipayGphone") }
        val edited = store.save(app, manual, AppPlaybook.Source.USER)
        assertFalse(edited.stale)
        assertEquals("2.0", edited.appVersion)
        assertTrue(edited.pinned)
    }

    @Test fun `consecutive mismatches mark the loaded book and affect no other package`() {
        val old = store.save(app, manual, AppPlaybook.Source.USER)
        val tracker = tracker(old)
        tracker.fail("ELEMENT_NOT_FOUND")
        tracker.fail("STALE_SCREEN", "com.example.other")
        tracker.fail("SHORTCUT_UNRESOLVED")
        assertEquals(PlaybookRunTracker.Summary(0, 1), tracker.finish(RunPhase.COMPLETED, store))
        assertEquals(old.copy(stale = true), store.get(pkg))
    }

    @Test fun `new navigation after mismatches refreshes a stale book with verified hints`() {
        store.save(app.copy(appVersion = "1.0"), manual, AppPlaybook.Source.AUTO)
        val stale = store.checkVersionStaleness(pkg, app.appVersion)!!
        val tracker = tracker(stale)
        tracker.hint(PlaybookRunTracker.Hint.HOME)
        tracker.fail("OPEN_TIMEOUT")
        tracker.fail("STALE_ELEMENT")
        tracker.hint(PlaybookRunTracker.Hint.DISCOVER)
        tracker.hint(PlaybookRunTracker.Hint.SEARCH_FIELD)
        tracker.hint(PlaybookRunTracker.Hint.DISCOVER)
        assertEquals(PlaybookRunTracker.Summary(1, 0), tracker.finish(RunPhase.COMPLETED, store))
        val refreshed = store.get(pkg)!!
        assertFalse(refreshed.stale)
        assertEquals("2.0", refreshed.appVersion)
        assertEquals(manual.shortcuts, refreshed.shortcuts)
        assertEquals(manual.summary, refreshed.summary)
        assertEquals(listOf(PlaybookRunTracker.Hint.DISCOVER.note, PlaybookRunTracker.Hint.SEARCH_FIELD.note, "旧版路线入口"), refreshed.entryHints)
        assertTrue(refreshed.renderForPrompt().contains("入口：${PlaybookRunTracker.Hint.DISCOVER.note}"))
        assertTrue(refreshed.pitfalls.first().contains("重新确认"))
    }

    @Test fun `fixed hints never copy IDs coordinates query terms credentials or result prose`() {
        val tracker = tracker()
        val privateData = listOf("n12", "(40, 220)", "搜索私人行程", "密码", "令牌", "private search term", "a".repeat(500))
        privateData.forEach { assertNull(PlaybookRunTracker.tapHint(it)) }
        tracker.record(receipt(ToolStatus.OK, null, privateData.joinToString(" ")))
        assertEquals(PlaybookRunTracker.Summary(0, 0), tracker.finish(RunPhase.COMPLETED, store))
        val verified = tracker()
        verified.hint(requireNotNull(PlaybookRunTracker.tapHint("搜索")))
        verified.record(receipt(ToolStatus.OK, PlaybookObservation.Navigated(pkg, PlaybookRunTracker.Hint.SEARCH_FIELD), privateData.joinToString(" ")))
        verified.finish(RunPhase.COMPLETED, store)
        val book = store.get(pkg)!!
        assertEquals(listOf(PlaybookRunTracker.Hint.SEARCH.note, PlaybookRunTracker.Hint.SEARCH_FIELD.note), book.entryHints)
        val persisted = File(temp.root, "app-playbooks.json").readText()
        privateData.forEach { assertFalse(it, persisted.contains(it)) }
    }

    @Test fun `pinned books are marked stale but retain every authored field after a successful retry`() {
        store.save(app, manual, AppPlaybook.Source.USER)
        val pinned = store.setPinned(pkg, true)
        val tracker = tracker(pinned)
        tracker.fail("STALE_NODE")
        tracker.fail("STALE_SCREEN")
        tracker.hint(PlaybookRunTracker.Hint.SEARCH)
        assertEquals(PlaybookRunTracker.Summary(0, 1), tracker.finish(RunPhase.COMPLETED, store))
        assertEquals(pinned.copy(stale = true), store.get(pkg))
        assertThrows(IllegalArgumentException::class.java) { store.save(app, manual, AppPlaybook.Source.AUTO) }
    }

    @Test fun `failed interrupted and cancelled runs do not write or mark stale`() {
        val book = store.save(app, manual, AppPlaybook.Source.USER)
        for ((phase, cancelled) in listOf(RunPhase.FAILED to false, RunPhase.INTERRUPTED to false, RunPhase.COMPLETED to true)) {
            val tracker = tracker(book)
            tracker.fail("STALE_SCREEN")
            tracker.fail("STALE_ELEMENT")
            tracker.hint(PlaybookRunTracker.Hint.DISCOVER)
            assertEquals(PlaybookRunTracker.Summary(0, 0), tracker.finish(phase, store, cancelled))
            assertEquals(book, store.get(pkg))
        }
    }

    @Test fun `successful explicit saves and concurrent manual edits take precedence`() {
        val book = store.save(app, manual, AppPlaybook.Source.USER)
        val tracker = tracker(book)
        tracker.hint(PlaybookRunTracker.Hint.DISCOVER)
        tracker.record(receipt(ToolStatus.OK, PlaybookObservation.ExplicitlySaved(pkg)))
        assertEquals(PlaybookRunTracker.Summary(0, 0), tracker.finish(RunPhase.COMPLETED, store))
        val concurrent = tracker(book)
        concurrent.fail("STALE_SCREEN")
        concurrent.fail("STALE_SCREEN")
        val edit = store.save(app, AppPlaybookPatch(summary = "New manual notes"), AppPlaybook.Source.USER)
        assertEquals(PlaybookRunTracker.Summary(0, 0), concurrent.finish(RunPhase.COMPLETED, store))
        assertEquals(edit, store.get(pkg))
    }

    @Test fun `a verified shortcut and safe links appear without copying untrusted legacy URLs`() {
        val tracker = PlaybookRunTracker()
        tracker.record(receipt(ToolStatus.OK, PlaybookObservation.Opened(app, null, PlaybookRunTracker.Hint.SHORTCUT_LINK)))
        assertEquals(PlaybookRunTracker.Summary(1, 0), tracker.finish(RunPhase.COMPLETED, store))
        val saved = store.save(app, manual, AppPlaybook.Source.USER)
        assertTrue(saved.renderForPrompt().contains("https://example.org/trails"))
        val oldUrl = "https://example.org/login"
        val file = File(temp.root, "app-playbooks.json")
        file.writeText(file.readText().replace(manual.shortcuts!!.single(), oldUrl))
        assertEquals(listOf(oldUrl), store.get(pkg)?.shortcuts)
        val edit = store.save(app, AppPlaybookPatch(summary = "Updated guide", shortcuts = listOf(oldUrl)), AppPlaybook.Source.USER)
        assertEquals(listOf(oldUrl), edit.shortcuts)
        val modelOutput = AppPlaybookGetTool(store).execute(ToolCall("get", "app_playbook_get", mapOf("package" to pkg)))
        assertFalse(modelOutput.content.contains(oldUrl))
        val shortUrl = "https://example.org/" + "a".repeat(78)
        val prompt = saved.copy(
            packageName = "tv.danmaku.bili", shortcuts = listOf(oldUrl, shortUrl),
            appName = "a".repeat(80), summary = "b".repeat(160),
            entryHints = List(8) { "入口".repeat(60) }, pitfalls = List(8) { "提示".repeat(60) },
        ).renderForPrompt()
        assertTrue(prompt.contains("search(搜索)"))
        assertTrue(prompt.contains(shortUrl))
        assertFalse(prompt.contains(oldUrl))
        assertTrue(prompt.length <= AppPlaybook.PROMPT_MAX_CHARS)
    }

    private fun tracker(book: AppPlaybook? = null) = PlaybookRunTracker().apply {
        record(receipt(ToolStatus.OK, PlaybookObservation.Opened(app, book?.updatedAt)))
    }

    private fun PlaybookRunTracker.fail(code: String, targetPackage: String = pkg) =
        record(receipt(ToolStatus.ERROR, PlaybookRunTracker.navigationFailure(targetPackage, code)))

    private fun PlaybookRunTracker.hint(hint: PlaybookRunTracker.Hint) =
        record(receipt(ToolStatus.OK, PlaybookObservation.Navigated(pkg, hint)))

    private fun receipt(status: ToolStatus, observation: PlaybookObservation?, content: String = "") =
        ToolResult("call", "test", status, content, "digest", playbookObservation = observation)
}
