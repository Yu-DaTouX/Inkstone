package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import com.yudatoux.yan.mobile.ui.allowReminder
import org.junit.Assert.*
import org.junit.Test

class WeakNetworkTest {
    @Test fun activeWatchFollowsLastChunk() {
        var now = 10_000L
        val lastChunk = 9_900L
        val first = eventWatch(now - lastChunk, true)
        assertFalse(first.probe)
        now += first.next
        val quiet = eventWatch(now - lastChunk, true)
        assertTrue(quiet.probe)
        assertEquals(8_000L, probeTimeout(true))
        assertEquals(18_000L, now - lastChunk + probeTimeout(true))
        assertEquals(10_000L, quiet.next)
        assertFalse(eventWatch(25_000, false).probe)
        assertEquals(10_000L, eventWatch(9_999, false).next)
        assertEquals(3_000L, probeTimeout(false))
    }

    @Test fun foregroundRetryOnly() {
        val waits = listOf(1000L, 2000L, 4000L, 8000L, 16000L, 30000L)
        assertEquals(waits, waits.map { retryDelay(it, false) })
        assertEquals(listOf(1000L, 2000L, 4000L, 5000L, 5000L, 5000L), waits.map { retryDelay(it, true) })
    }

    @Test fun reminderSurvivesBriefDisconnect() {
        assertTrue(allowReminder(Link.Open, true))
        assertTrue(allowReminder(Link.Reconnecting, true))
        assertTrue(allowReminder(Link.Connecting, true))
        assertFalse(allowReminder(Link.Connecting, false))
    }
}
