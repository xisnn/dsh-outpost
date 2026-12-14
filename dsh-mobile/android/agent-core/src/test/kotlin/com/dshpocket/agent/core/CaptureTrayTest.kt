package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CaptureTrayTest {
    @Test fun incompleteOrSensitiveWindowMetadataCannotAuthorizePixels() {
        for (valid in listOf(CapsuleCaptureSafety.completeNode(false, false, 1, 160),
            CapsuleCaptureSafety.completeNode(true, true, 1, 160), CapsuleCaptureSafety.completeNode(true, false, 161, 160)))
            org.junit.Assert.assertFalse(CapsuleCaptureSafety.allowsPixels(34, 7, valid, false, false))
        org.junit.Assert.assertTrue(CapsuleCaptureSafety.completeNode(true, false, 160, 160))
    }
    @get:Rule val folder = TemporaryFolder()
    private fun collect(tray: CaptureTray, n: Int) = tray.add("app$n", "App $n", "Page $n", byteArrayOf(n.toByte()))

    @Test fun fullBasketRejectsSeventhWithoutDroppingFiles() {
        val tray = CaptureTray(folder.root)
        repeat(6) { collect(tray, it) }
        assertTrue(tray.full)
        assertTrue(runCatching { collect(tray, 7) }.isFailure)
        assertEquals((0..5).map { "Page $it" }, tray.items.map { it.summary })
        assertEquals(6, folder.root.listFiles()!!.size)
    }

    @Test fun removeAndClearDeleteOnlyOwnedPictures() {
        val tray = CaptureTray(folder.root)
        repeat(3) { collect(tray, it) }
        val removed = tray.items[1]
        tray.remove(removed)
        assertFalse(removed.image.exists())
        assertEquals(listOf(0, 2), tray.items.map { it.image.readBytes().single().toInt() })
        collect(tray, 4)
        tray.clear()
        assertTrue(tray.items.isEmpty())
        assertTrue(folder.root.listFiles()!!.isEmpty())
    }

    @Test fun failedRemovalDoesNotPreventCleanupOfLaterImages() {
        val tray = CaptureTray(folder.root)
        repeat(2) { collect(tray, it) }
        val first = tray.items.first().image
        assertTrue(first.delete()); assertTrue(first.mkdir())
        first.resolve("busy").writeText("fixture")
        val later = tray.items.last().image
        tray.clear()
        assertFalse(later.exists()); assertEquals(1, tray.items.size)
        assertTrue(first.resolve("busy").delete()); tray.clear(); assertTrue(tray.items.isEmpty())
    }

    @Test fun restartReapsOnlyUnsentScreenStaging() {
        val root = folder.newFolder("attachments")
        val session = root.resolve("conversation")
        val copies = AttachmentWorkspaceCopies(Workspace(folder.newFolder("workspace").toPath()), root)
        fun stage(mark: Boolean): String = copies.stageBatch(session) { newId ->
            newId().also { id ->
                if (mark) copies.markCollectedScreen(session, id)
                session.resolve(id + "_sample.jpg").writeText("sample")
                session.resolve("model_$id.jpg").writeText("thumbnail")
            }
        }
        val staged = stage(true); val sent = stage(true); val regular = stage(false)
        copies.reapCollectedScreens(setOf(sent))
        assertFalse(session.list()!!.any { staged in it })
        assertTrue(session.resolve(sent + "_sample.jpg").isFile); assertTrue(session.resolve("model_$regular.jpg").isFile)
    }

    @Test fun newServiceReapsOnlyAbandonedCapsuleFiles() {
        collect(CaptureTray(folder.root), 1)
        folder.newFile("unrelated")
        CaptureTray(folder.root)
        assertEquals(listOf("unrelated"), folder.root.list()!!.toList())
    }

    @Test fun incompleteOrFilteredPageNeverAdmitsPixels() {
        fun allowed(sdk: Int = 34, window: Int = 1, complete: Boolean = true, sensitive: Boolean = false, filtered: Boolean = false) =
            CapsuleCaptureSafety.allowsPixels(sdk, window, complete, sensitive, filtered)
        assertTrue(allowed())
        assertFalse(allowed(sdk = 33)); assertFalse(allowed(window = -1))
        assertFalse(allowed(complete = false)); assertFalse(allowed(sensitive = true)); assertFalse(allowed(filtered = true))
    }

    @Test fun dynamicCaptureAllowsFeedChurnAndSearchFieldsButKeepsPrivacyBlocks() {
        fun allowed(
            snapshotAvailable: Boolean = true,
            sensitive: Boolean = false,
            locked: Boolean = false,
            hardSensitiveNode: Boolean = false,
        ) = CapsuleCaptureSafety.allowsDynamicPixels(34, 7, snapshotAvailable, sensitive, locked, hardSensitiveNode)

        assertTrue(allowed())
        // Truncated trees and harmless feed updates are handled by the caller's
        // package/window binding instead of denying a safe page.
        assertTrue(allowed(snapshotAvailable = true))
        assertTrue(allowed(hardSensitiveNode = false))
        assertFalse(allowed(snapshotAvailable = false))
        assertFalse(allowed(sensitive = true))
        assertFalse(allowed(locked = true))
        assertFalse(allowed(hardSensitiveNode = true))
        assertFalse(CapsuleCaptureSafety.allowsDynamicPixels(33, 7, true, false, false, false))
        assertFalse(CapsuleCaptureSafety.allowsDynamicPixels(34, -1, true, false, false, false))
    }

    @Test fun dragWinsUntilHoldAndHoldWinsAfterThreshold() {
        val g = CapsuleGesture(8)
        g.down(100, 0f, 0f); g.move(6f, 6f)
        assertFalse(g.hold(480)); assertEquals(CapsuleGesture.Phase.DRAG, g.release())
        g.down(200, 0f, 0f); assertFalse(g.hold(579)); assertTrue(g.hold(580)); g.move(10f, 200f)
        assertEquals(CapsuleGesture.Phase.VOICE, g.release()); assertFalse(g.hold(2000))
    }

    @Test fun singleAndDoubleTapNeverBecomeLateHolds() {
        val g = CapsuleGesture(8)
        for (at in listOf(0L, 130L)) {
            g.down(at, 2f, 2f); assertEquals(CapsuleGesture.Phase.PRESSED, g.release()); assertFalse(g.hold(at + 380))
        }
        assertEquals(CapsuleTap.WAIT, FloatingCapsulePolicy.tap(null, 30))
        assertEquals(CapsuleTap.CAPTURE, FloatingCapsulePolicy.tap(30, 160))
    }

    @Test fun silentShortAndCancelNeverDispatch() {
        val cancel = CapsuleGesture.Companion.Zone.CANCEL
        for (dy in listOf(0f, 56f, 136f)) {
            val zone = CapsuleGesture.zone(dy)
            assertEquals(cancel, CapsuleGesture.outcome(zone, 800, " "))
            assertEquals(cancel, CapsuleGesture.outcome(zone, 399, "heard"))
            assertEquals(zone, CapsuleGesture.outcome(zone, 400, "heard"))
        }
        assertEquals(cancel, CapsuleGesture.zone(136f))
        assertEquals(CapsuleGesture.Companion.Zone.SEND, CapsuleGesture.zone(56f))
    }
}
