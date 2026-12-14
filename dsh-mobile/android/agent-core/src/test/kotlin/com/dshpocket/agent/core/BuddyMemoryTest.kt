package com.dshpocket.agent.core

import org.junit.Assert.*
import org.junit.Test

class BuddyMemoryTest {
    @Test fun sortedIndexIsBoundedAndIndependentOfBodyOrder() {
        val titles = (1..90).map { "主题 $it" }; val pins = (1..20).map { "简短偏好 $it" }
        val index = BuddyMemory.index(pins, titles)
        assertEquals(index, BuddyMemory.index(pins.reversed(), titles.reversed()))
        assertTrue(index.length <= BuddyMemory.INDEX_LIMIT); assertEquals(2, index.lines().size)
    }
    @Test fun beverageChangesAndExplicitDecisionsHaveStableKeys() {
        val old = BuddyMemory.facts("我喜欢喝茶。").single(); val new = BuddyMemory.facts("我现在喜欢喝咖啡。").single()
        assertEquals(old.key, new.key); assertNotEquals(old.value, new.value)
        assertEquals("南门", BuddyMemory.facts("集合地点改为南门。").single().value)
        assertTrue(BuddyMemory.facts("我的密码是沿岸清风。").isEmpty())
        assertTrue(BuddyMemory.facts("我的项目是 SOUL.md。").isEmpty())
    }
    @Test fun chineseAndEnglishPromptTermsAreBounded() {
        assertTrue(BuddyMemory.terms("岚桥有几个人").contains("岚桥")); assertTrue(BuddyMemory.terms("Meet at Oakwood").contains("oakwood"))
        assertTrue(BuddyMemory.terms("Hello ".repeat(600)).size <= 80)
    }
    @Test fun closedQuietAndCoolingClocksNeverEvenRoll() {
        val r = BuddyRhythm(); val roll = { error("骰子不应被调用") }
        assertEquals("disabled", r.decide(false, true, false, 100000, 0, 0, 0, roll))
        assertEquals("disabled", r.decide(true, false, false, 100000, 0, 0, 0, roll))
        assertEquals("quiet", r.decide(true, true, true, 100000, 0, 0, 0, roll))
        assertEquals("cooldown", r.decide(true, true, false, 100000, 0, 90000, 0, roll))
    }
    @Test fun chanceUsesRecencyAndClampsConsecutiveMisses() {
        val r = BuddyRhythm(); val now = 100000000L
        assertEquals("miss", r.decide(true,true,false,now,now,0,0) { 15 })
        assertEquals("hit", r.decide(true,true,false,now,0,0,0) { 15 })
        assertEquals("hit", r.decide(true,true,false,now,now,0,10) { 24 })
        assertEquals("miss", r.decide(true,true,false,now,now,0,Int.MAX_VALUE) { 25 })
    }
}
