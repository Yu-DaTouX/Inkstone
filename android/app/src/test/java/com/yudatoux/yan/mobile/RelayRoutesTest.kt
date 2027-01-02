package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import kotlin.system.measureTimeMillis

class RelayRoutesTest {
    @Test fun pairingAndSavedRoutes() {
        val host = ByteArray(32).b64u()
        fun parse(extra: String) = parsePairing("#p=" + """{"v":2,"k":"yan","m":"phone","r":"wss://a","s":"$host","c":"R","y":"C"$extra}""".toByteArray().b64u())!!.config
        assertNull(parse("").backups)
        val config = parse(""","b":["wss://a","file:///x","wss://b","wss://b","wss://c","wss://d","wss://e"]""")
        assertEquals(listOf("wss://b", "wss://c", "wss://d"), config.backups)
        assertEquals(listOf("wss://c", "wss://a", "wss://b", "wss://d"), config.relayOrder("wss://c"))
        assertNull(AppJson.decodeFromString<RelayConfig>("""{"join":"wss://a","hostKey":"h","clientKey":"k"}""").backups)
    }

    @Test fun failFastAndDenied() = runBlocking {
        for (denied in listOf(false, true)) {
            val calls = mutableListOf<String>()
            val error = runCatching {
                withTimeout(1500) {
                    raceRoutes(emptyList(), listOf("main", "backup"), true, CompletableDeferred()) { url, _, _ ->
                        calls.add(url)
                        throw RelayException(url, denied)
                    }
                }
            }.exceptionOrNull()
            assertEquals(if (denied) listOf("main") else listOf("main", "backup"), calls)
            assertEquals(calls.last(), error?.message)
        }
    }

    @Test fun offlineAndFullAdvance() = runBlocking {
        val t = Tunnel(RelayConfig(hostKey = "", clientKey = ""), "fixture")
        val calls = mutableListOf<String>()
        val result = CompletableDeferred<Unit>()
        withTimeout(1500) {
            raceRoutes(emptyList(), listOf("4004", "4029", "ok"), true, result) { url, _, _ ->
                calls.add(url)
                if (url != "ok") throw t.closed(url.toInt(), true)
                result.complete(Unit)
            }
        }
        assertEquals(listOf("4004", "4029", "ok"), calls)
    }

    @Test fun silenceAndSingleUse() = runBlocking {
        val result = CompletableDeferred<Unit>()
        val sent = mutableListOf<String>()
        var closed = false
        val elapsed = measureTimeMillis {
            withTimeout(6000) {
                raceRoutes(emptyList(), listOf("main", "backup", "third"), true, result) { url, _, claim ->
                    if (url == "main") try { awaitCancellation() } finally { closed = true }
                    claim()
                    sent.add(url)
                    result.complete(Unit)
                }
            }
        }
        assertTrue(elapsed >= 2900 && closed)
        assertEquals(listOf("backup"), sent)
    }

    @Test fun claimedFailureDoesNotRetry() = runBlocking {
        val sent = mutableListOf<String>()
        val error = runCatching {
            raceRoutes(listOf("direct"), listOf("main", "backup"), true, CompletableDeferred()) { url, _, claim ->
                claim()
                sent.add(url)
                throw RelayException("lost")
            }
        }.exceptionOrNull()
        assertEquals("lost", error?.message)
        assertEquals(listOf("direct"), sent)
    }
}
