package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.coroutines.CoroutineContext

class TunnelLifecycleTest {
    @Test fun denialBeforeTimeout() = runBlocking {
        val denied = RelayException("fixture", denied = true, upgrade = true)
        val result = runCatching { handshakeDeadline(100) { report ->
            report(denied)
            awaitCancellation()
        } }
        assertSame(denied, result.exceptionOrNull())
        handshakeDeadline(1000) { report -> report(denied) }
        val offline = runCatching { handshakeDeadline(100) { awaitCancellation() } }
        assertTrue(offline.exceptionOrNull() is TimeoutCancellationException)
    }

    @Test fun cancelAtRegistration() = runBlocking {
        for (stream in listOf(false, true)) {
            val tunnel = Tunnel(RelayConfig(hostKey = "", clientKey = ""), "fixture")
            val queue = LinkedBlockingQueue<Runnable>()
            val caller = object : CoroutineDispatcher() {
                override fun dispatch(context: CoroutineContext, block: Runnable) { queue.add(block) }
            }
            val task = launch(caller) {
                try {
                    if (stream) tunnel.stream("/", emptyMap(), {}, {})
                    else tunnel.request("GET", "/", emptyMap())
                } catch (_: RelayException) { /* 无真实连接 */ }
            }
            fun next() = checkNotNull(queue.poll(5, TimeUnit.SECONDS))
            next().run()
            val resume = next()
            task.cancel()
            resume.run()
            while (!task.isCompleted) next().run()
            val pending = Tunnel::class.java.getDeclaredField("pending").apply { isAccessible = true }
            assertEquals("stream=$stream", 0, (pending.get(tunnel) as Map<*, *>).size)
        }
    }
}
