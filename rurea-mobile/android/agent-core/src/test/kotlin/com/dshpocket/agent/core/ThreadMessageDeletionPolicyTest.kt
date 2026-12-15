package com.dshpocket.agent.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class ThreadMessageDeletionPolicyTest {
    @Test fun repeatedAnswersOnlyClearTheOwningRun() {
        org.junit.Assert.assertFalse(ThreadMessageDeletionPolicy.clearsFinal("old", "new", "完成", "完成"))
        org.junit.Assert.assertFalse(ThreadMessageDeletionPolicy.clearsFinal(null, "new", "完成", "完成"))
        org.junit.Assert.assertTrue(ThreadMessageDeletionPolicy.clearsFinal("new", "new", "完成", "完成"))
        org.junit.Assert.assertTrue(ThreadMessageDeletionPolicy.clearsFinal(null, null, "完成", "完成"))
    }
    @Test fun exactMatchDeletesTargetAndFindsOrphanAttachments() {
        val messages = listOf(
            ThreadMessageRef("user", 1000L, setOf("att-a", "att-shared")),
            ThreadMessageRef("assistant", 2000L, emptySet()),
            ThreadMessageRef("user", 3000L, setOf("att-shared")),
        )
        val plan = ThreadMessageDeletionPolicy.plan(messages, 0, "user", 1000L)
        assertNotNull(plan)
        assertEquals(0, plan!!.targetIndex)
        assertEquals(setOf("att-a"), plan.orphanAttachmentIds)
    }

    @Test fun attachmentsRetainedByOtherSessionsOrCompactionStayProtected() {
        val messages = listOf(
            ThreadMessageRef("user", 1000L, setOf("att-compacted", "att-other", "att-only")),
            ThreadMessageRef("assistant", 2000L, emptySet()),
        )
        val plan = ThreadMessageDeletionPolicy.plan(
            messages = messages,
            index = 0,
            role = "user",
            at = 1000L,
            otherRetainedAttachmentIds = setOf("att-compacted", "att-other"),
        )
        assertNotNull(plan)
        assertEquals(setOf("att-only"), plan!!.orphanAttachmentIds)
    }

    @Test fun staleIndexRoleOrTimestampRefusesDeletion() {
        val messages = listOf(
            ThreadMessageRef("user", 1000L, setOf("att-1")),
            ThreadMessageRef("assistant", 2000L, emptySet()),
        )
        assertNull(ThreadMessageDeletionPolicy.plan(messages, -1, "user", 1000L))
        assertNull(ThreadMessageDeletionPolicy.plan(messages, 2, "user", 1000L))
        assertNull(ThreadMessageDeletionPolicy.plan(messages, 0, "assistant", 1000L))
        assertNull(ThreadMessageDeletionPolicy.plan(messages, 0, "user", 1001L))
        assertNull(ThreadMessageDeletionPolicy.plan(emptyList(), 0, "user", 1000L))
    }

    @Test fun duplicateTimestampsDisambiguateByRequestedIndex() {
        val messages = listOf(
            ThreadMessageRef("user", 5000L, setOf("att-first")),
            ThreadMessageRef("user", 5000L, setOf("att-second")),
        )
        val plan = ThreadMessageDeletionPolicy.plan(messages, 1, "user", 5000L)
        assertNotNull(plan)
        assertEquals(1, plan!!.targetIndex)
        assertEquals(setOf("att-second"), plan.orphanAttachmentIds)
    }
}
