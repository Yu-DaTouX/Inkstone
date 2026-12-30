package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.coroutines.CoroutineContext

class TunnelLifecycleTest {
    @Test fun droppedTunnelCannotReconnect() = runBlocking {
        val config = RelayConfig(hostKey = "old", clientKey = "fixture")
        val old = Tunnel.of(config, "old")
        Tunnel.drop(config)
        val failure = runCatching { old.connect() }.exceptionOrNull()
        assertTrue(failure is RelayException)
        assertEquals("与电脑的连接断开了", failure?.message)
        val next = Tunnel.of(config, "new")
        assertNotSame(old, next)
        assertEquals("没有可用的电脑地址", runCatching { next.connect() }.exceptionOrNull()?.message)
        Tunnel.drop(config)
    }

    @Test fun binaryChunks() {
        val chunks = BinaryChunks()
        assertNull(chunks.finish())
        val parts = List(20) { index -> ByteArray(512 * 1024) { index.toByte() } }
        val bean = java.lang.management.ManagementFactory.getThreadMXBean() as? com.sun.management.ThreadMXBean
        val thread = Thread.currentThread().id
        val before = bean?.getThreadAllocatedBytes(thread)
        parts.forEach(chunks::append)
        val result = checkNotNull(chunks.finish())
        val allocated = before?.let { bean.getThreadAllocatedBytes(thread) - it }
        assertEquals(10 * 1024 * 1024, result.size)
        parts.forEachIndexed { index, part -> assertArrayEquals(part, result.copyOfRange(index * part.size, (index + 1) * part.size)) }
        if (allocated != null && allocated > 0) {
            println("chunk-alloc=$allocated")
            assertTrue("chunk-alloc=$allocated", allocated < 2L * result.size)
        }
    }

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
