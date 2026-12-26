package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import org.junit.Assert.*
import org.junit.Test

class RecoveryTest {
    @Test fun `解绑确认后必须先完成本地移除再退出设置`() = kotlinx.coroutines.runBlocking {
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        val page = kotlinx.coroutines.Job()
        val events = mutableListOf<String>()
        com.yudatoux.yan.mobile.ui.leaveAfterUnpair(kotlinx.coroutines.CoroutineScope(coroutineContext + page),
            { gate.await(); events.add("removed") }, { events.add("back"); page.cancel() })
        gate.complete(Unit)
        kotlinx.coroutines.yield()
        page.cancel()
        page.join()
        assertEquals(listOf("removed", "back"), events)
    }

    @Test fun `选图返回仍归发起草稿且不可重复投递`() {
        val picker = com.yudatoux.yan.mobile.ui.ImageDestination()
        picker.begin("a|s1|")
        assertEquals("a|s1|", picker.take("a|s1|question"))
        assertNull(picker.take("a|s1|question"))
        picker.begin("a|s1|")
        assertNull(picker.take("b|s2|"))
        picker.begin("a|s1|")
        assertEquals("a|s1|", picker.take("a|s2|"))
    }

    @Test fun `首发等待建会话时继续输入不覆盖新草稿`() {
        val sent = Draft("first")
        val drafts = mutableMapOf("before" to Draft("second", sending = true))
        drafts.moveSending("before", "after", sent)
        assertEquals(Draft("second", sending = true), drafts["after"])
        assertFalse("before" in drafts)
    }

    @Test fun `配对读取失败不能当成首次启动`() {
        assertNull(com.yudatoux.yan.mobile.data.readPairings { throw java.io.IOException("fixture") })
        assertNull(com.yudatoux.yan.mobile.data.readPairings { throw IllegalArgumentException("fixture") })
        assertEquals(emptyList<Connection>(), com.yudatoux.yan.mobile.data.readPairings { emptyList() })
    }

    @Test fun `旧配对读坏不得当作空记录推进清理`() {
        val migration = com.yudatoux.yan.mobile.data.LegacyPairing
        assertNull(migration.decode("""["[{}]",null,null]"""))
        assertNull(migration.decode("""[null]"""))
        assertNull(migration.decode("null"))
        assertEquals(emptyList<Connection>(), migration.decode("""[null,null,null]""")?.connections)
        assertEquals("dark", migration.decode("""["[]",null,"dark"]""")?.theme)
    }

    @Test fun `冷启动回放不重复提醒，跳号补读，重启不吃掉新事件`() {
        val cursor = EventCursor()
        var gaps = 0
        fun accept(seq: Long) = cursor.accept(seq) { gaps++ }
        assertFalse(cursor.ready("first", 8))
        assertTrue(accept(7)); assertTrue(cursor.replaying)
        assertFalse(accept(7)); assertTrue(accept(8))
        assertTrue(accept(9)); assertFalse(cursor.replaying)
        assertFalse(accept(11)); assertEquals(1, gaps)
        assertTrue(cursor.ready("second", 15))
        assertFalse(accept(13)); assertTrue(accept(16))
        assertFalse(cursor.ready("third", 1))
        cursor.reset(1)
        assertTrue(accept(2)); assertFalse(cursor.replaying)
    }

    @Test fun `图文待确认记录不保存图片，恢复后只复用相同目标的键`() {
        val digest = attachmentDigest(listOf(ImageInput("image/png", "image-bytes")))
        val item = SendIntent("s1", "test", digest, "steer", "run", "old", 100)
        val saved = AppJson.encodeToString(item)
        assertFalse(saved.contains("image-bytes"))
        val old = AppJson.decodeFromString<SendIntent>(saved)
        val next = old.copy(key = "new")
        assertTrue(old.sameMessage(next)); assertFalse(old.sameMessage(next.copy(attachments = null)))
        assertFalse(old.sameMessage(next.copy(sid = "s2")))
        assertNull(old.retry("accepted", next))
        assertEquals(old, old.retry("missing", next))
        assertEquals(next, old.retry("rejected", next))
        assertThrows(RemoteException::class.java) { old.retry("pending", next) }
        assertThrows(RemoteException::class.java) { old.retry("missing", next.copy(task = "another")) }
        assertThrows(RemoteException::class.java) { old.retry("missing", next.copy(mode = "followUp")) }
        assertFalse(old.fresh(99)); assertTrue(old.fresh(101)); assertFalse(old.fresh(86_400_100))
    }
}
