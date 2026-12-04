package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test
import java.nio.file.Files
import kotlin.math.cos
import kotlin.math.sin

class ArcQuickLauncherTest {
    @Test fun allFourSectorsMirrorInOrder() {
        for (slot in 0..3) {
            val angle = Math.toRadians(-67.5 + slot * 45)
            val x = (100 * cos(angle)).toFloat()
            val y = (100 * sin(angle)).toFloat()
            assertEquals(slot, ArcSectors.index(x, y, CapsuleEdge.LEFT))
            assertEquals(slot, ArcSectors.index(-x, y, CapsuleEdge.RIGHT))
        }
    }

    @Test fun returningToHandleOrLeavingFanCancels() {
        for (edge in CapsuleEdge.entries) {
            assertNull(ArcSectors.index(0f, 0f, edge))
            assertNull(ArcSectors.index(0f, -15f, edge))
            assertNull(ArcSectors.index(0f, 160f, edge))
        }
        assertNull(ArcSectors.index(-70f, 80f, CapsuleEdge.LEFT))
        assertNull(ArcSectors.index(70f, -80f, CapsuleEdge.RIGHT))
    }

    @Test fun orderedSlotsAndDisabledStateSurviveRestartAndEncryptedRestore() {
        val config = ArcQuickConfig(false, ArcAction.entries.reversed())
        val file = Files.createTempFile("capsule", ".json")
        try {
            Files.write(file, config.encode().toByteArray())
            val reloaded = ArcQuickConfig.decode(String(Files.readAllBytes(file)))
            assertEquals(config, reloaded)
            val phrase = charArrayOf('t', 'e', 's', 't')
            val sealed = EncryptedConfiguration.encrypt(reloaded.encode().toByteArray(), phrase)
            assertEquals(config, ArcQuickConfig.decode(String(EncryptedConfiguration.decrypt(sealed, phrase))))
        } finally { Files.deleteIfExists(file) }
    }

    @Test fun corruptImportsDoNotReplaceAnOrderedConfiguration() {
        val raw = ArcQuickConfig().encode()
        assertThrows(IllegalArgumentException::class.java) { ArcQuickConfig.decode(raw.replace("CAPTURE", "TASK")) }
        assertThrows(IllegalArgumentException::class.java) { ArcQuickConfig.decode(raw.replace("CAPTURE", "OTHER")) }
        assertThrows(IllegalArgumentException::class.java) { ArcQuickConfig.decode(raw.replace("true", "\"true\"")) }
    }
}
