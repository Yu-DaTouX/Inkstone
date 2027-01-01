package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import com.yudatoux.yan.mobile.data.readPairings
import com.yudatoux.yan.mobile.data.SavedDraft
import com.yudatoux.yan.mobile.data.recoverReceipt
import kotlinx.coroutines.runBlocking
import com.yudatoux.yan.mobile.ui.imageTarget
import com.yudatoux.yan.mobile.ui.quickModels
import org.junit.Assert.*
import org.junit.Test

class RecoveryTest {
    @Test fun `拒发原文未交接或写入失败时保留记录，只有送达可直接删除`() = runBlocking {
        val item = SendIntent("s", "原文", "image", null, null, "key", 1L)
        var disk: SendIntent? = item
        suspend fun recover(state: String) = recoverReceipt(requireNotNull(disk), state) { disk = null }
        recover("pending").saveRejected { error("待确认不能作为拒发草稿保存") }
        recover("rejected")
        assertEquals(item, disk)
        recover("rejected").saveRejected { false }
        assertEquals(item, disk)
        recover("rejected").saveRejected { assertEquals(item, disk); true }
        assertNull(disk)
        disk = item
        recover("accepted")
        assertNull(disk)
    }

    @Test fun `额度等待按会话读取且旧快照可缺省`() {
        val current = AppJson.decodeFromString<SessionItem>("""{"id":"a","quotaResume":{"armedAt":1800000000000,"resetAt":1800000020000}}""")
        assertEquals(1800000000000L, current.quotaResume?.armedAt)
        assertEquals(1800000020000L, current.quotaResume?.resetAt)
        assertNull(AppJson.decodeFromString<SessionItem>("""{"id":"b"}""").quotaResume)
    }

    @Test fun `刚连空流时首个事件跳号仍须补读`() {
        val cursor = EventCursor()
        cursor.ready("s", 0)
        var gaps = 0
        assertFalse(cursor.accept(2) { gaps++ })
        assertEquals(1, gaps)
        assertFalse(cursor.accept(2) { fail() })
        assertTrue(cursor.accept(3) { fail() })
    }

    @Test fun `长会话重复流式正文不复制整张消息表`() {
        val last = Message("tail", "assistant", text = "生成中", model = "m")
        val previous = HistoryPage(List(5000) { Message(it.toString()) } + last, messageSeq = 12)
        val frame = HistoryPage(listOf(last.copy(model = null)), messageSeq = 13, liveOnly = true)
        val same = mergeTail(previous, frame)
        assertTrue(previous.messages === same.messages)
        assertEquals(13L, same.messageSeq)
        assertEquals("更新", mergeTail(same, frame.copy(messages = listOf(last.copy(text = "更新")))).messages.last().text)
    }

    @Test fun `一千条已覆盖的脱敏消息回放不重复安排尾页读取`() {
        val refresh = Refresh()
        refresh.beginHistory("s")(1000)
        var reads = 0
        for (seq in 1L..1000L) {
            val ch = listOf("msg-add", "msg-update", "tool")[(seq % 3).toInt()]
            refresh.accept(Envelope(seq, ch), "s") { reads++ }
        }
        assertEquals(0, reads)
        refresh.accept(Envelope(999, "msg-add"), "other") { reads++ }
        refresh.accept(Envelope(1001, "tool"), "s") { reads++ }
        assertEquals(2, reads)
        val live = refresh.beginHistory("s")
        refresh.accept(Envelope(1002, "status"), "s") { fail() }
        assertEquals(listOf("status"), live(1004, liveOnly = true)!!.map { it.channel })
        refresh.accept(Envelope(1003, "msg-update"), "s") { fail() }
        refresh.accept(Envelope(1003, "tool"), "s") { reads++ }
        assertEquals(3, reads)
    }

    @Test fun `首条位置相同但条目标识已换不能拼上旧分支前缀`() {
        val previous = HistoryPage(listOf(Message("1", text = "旧分支"), Message("2", entryId = "old")))
        val next = HistoryPage(listOf(Message("2", entryId = "new")), hasMore = true, nextBefore = "2")
        val result = mergeTail(previous, next, ThreadLedger())
        assertEquals(next.messages, result.messages)
        assertEquals("2", result.nextBefore)
        assertTrue(result.hasMore)
    }

    @Test fun `普通选择题保留与选项匹配的说明`() {
        val q = AppJson.decodeFromString<Question>("""{"id":"q","method":"select","options":["甲","乙"],"optionDetails":[{"label":"甲","description":"保留原稿"},{"label":"丙","description":"错位"}]}""")
        assertTrue(AppJson.encodeToString(q).contains("保留原稿"))
        assertEquals("保留原稿", q.optionDescription(0))
        assertNull(q.optionDescription(1))
        assertNull(q.optionDescription(2))
    }

    @Test fun `会话目录变化不依赖已打开的会话或消息正文`() {
        val refresh = Refresh()
        var reads = 0
        val changed = Envelope(6, "sessions-changed", AppJson.parseToJsonElement("{}"))
        assertFalse(refresh.accept(changed, null) { reads++ })
        assertEquals(1, reads)
    }

    @Test fun `脱敏标题只带会话标识时应刷新目录`() {
        val refresh = Refresh()
        var reads = 0
        val changed = Envelope(4, "session-title", AppJson.parseToJsonElement("""{"sessionId":"other"}"""))
        assertFalse(refresh.accept(changed, "other") { reads++ })
        assertEquals(1, reads)
        val full = changed.copy(seq = 5, payload = AppJson.parseToJsonElement("""{"sessionId":"other","title":"新标题"}"""))
        assertTrue(refresh.accept(full, "other") { fail() })
    }

    @Test fun `正在停止的命令仍计入活动但不能再次停止`() {
        val stopping = Job("j", state = "stopping", live = true)
        assertTrue(stopping.live)
        assertFalse(stopping.canStop)
        assertTrue(stopping.copy(state = "running").canStop)
        assertTrue(stopping.copy(state = "timeout").canStop)
        assertFalse(stopping.copy(state = "timeout", live = false).canStop)
    }

    @Test fun `单独压缩与重试也属于活动任务并随快照结束`() {
        val active = AppJson.decodeFromString<List<Runner>>("""[{"sessionId":"a","running":false,"compacting":true},{"sessionId":"b","retry":{"attempt":1,"maxAttempts":3}},{"sessionId":"c","running":false},{"runId":"r4","sessionId":"d","running":false,"conn":"exited","failed":true,"retry":{"attempt":1,"maxAttempts":3}}]""")
        assertEquals(setOf("a", "b"), runningIds(active))
        assertEquals("重试 1/3", active[1].phase)
        assertFalse(active[3].busy)
        assertNull(active[3].phase)
        assertEquals("正在压缩上下文…", liveTask(active, emptyList(), emptyList(), emptyMap(), emptyMap())?.step)
        assertEquals(1, liveTask(active, emptyList(), emptyList(), emptyMap(), emptyMap())?.more)
        assertNull(liveTask(active.takeLast(2), emptyList(), emptyList(), emptyMap(), emptyMap()))
        // 上一份没有、或空闲退出都不标未读；忙（运行/压缩/重试）或等待用户时退出标未读；重复推送不重复标
        assertEquals(emptySet<String>(), newlyExitedSessions(emptyList(), active))
        val idlePrev = listOf(Runner(runId = "r4", sessionId = "d", running = false))
        assertEquals(emptySet<String>(), newlyExitedSessions(idlePrev, active))
        val busyPrev = listOf(Runner(runId = "r4", sessionId = "d", retry = Retry(1, 3)))
        assertEquals(setOf("d"), newlyExitedSessions(busyPrev, active))
        val waitingPrev = listOf(Runner(runId = "r4", sessionId = "d", waiting = true))
        assertEquals(setOf("d"), newlyExitedSessions(waitingPrev, active))
        assertEquals(emptySet<String>(), newlyExitedSessions(active, active))
    }

    @Test fun `冲突子代理的放弃权限独立于合并和文件数`() {
        val run = AppJson.decodeFromString<Subagent>("""{"id":"a","review":"conflict","canDiscard":true}""")
        val json = AppJson.encodeToString(run)
        assertTrue(json.contains(""""canDiscard":true"""))
        assertFalse(json.contains(""""canMerge":true"""))
        assertTrue(run.canDiscard)
        assertFalse(run.canMerge)
        assertFalse(Subagent("b", review = "pending", diff = Diff(1)).canMerge)
    }

    @Test fun `纯图片队列不能出现空行且结构化条目优先`() {
        val current = AppJson.decodeFromString<Queue>("""{"followUp":["旧"],"items":{"followUp":[{"id":"i","text":"","images":2,"digest":"d"}]}}""")
        val item = current.items!!.followUp.single()
        assertEquals("i", item.id)
        assertTrue(AppJson.encodeToString(item).contains(""""images":2"""))
        assertEquals("图片 × 2", item.label)
        assertEquals("图片 × 2  说明", item.copy(text = "说明").label)
    }

    @Test fun `旧队列文本可见但不可操作`() {
        val old = AppJson.decodeFromString<Queue>("""{"steering":["引导"],"followUp":["排队"]}""")
        assertEquals("引导", old.items?.steering?.single()?.text)
        assertNull(old.items?.followUp?.single()?.digest)
    }

    @Test fun `问题开始计时或续时需要重读全局提问列表`() {
        var reads = 0
        val signal = Envelope(12, "ui-deadline", AppJson.parseToJsonElement("{}"))
        assertFalse(Refresh().accept(signal, null) { reads++ })
        assertEquals(1, reads)
    }

    @Test fun `收到角标变更触发刷新且不覆盖新任务已选项与过期会话`() {
        var reads = 0
        val signal = Envelope(13, "codex-badges-changed", AppJson.parseToJsonElement("{}"))
        assertFalse(Refresh().accept(signal, null) { reads++ })
        assertEquals(1, reads)

        val chosen = Model("gpt-5", "openai-codex-1-aaa")
        val fallback = Model("gpt-4", "openai-codex-2-bbb")
        val current = ModelsInfo(
            models = listOf(chosen, fallback),
            current = chosen,
            thinking = Thinking("high", listOf("low", "medium", "high")),
            speed = Speed("ultrafast", true),
            favorites = listOf(ModelRef(chosen.provider, chosen.id)),
            providerOrder = listOf(chosen.provider, fallback.provider),
            accountBadges = mapOf(chosen.provider to AccountBadge("旧"), fallback.provider to AccountBadge("删"))
        )
        val refreshed = ModelsInfo(
            models = listOf(chosen),
            current = fallback,
            thinking = Thinking("low", listOf("low")),
            speed = Speed("standard", false),
            favorites = emptyList(),
            providerOrder = listOf(chosen.provider),
            accountBadges = mapOf(chosen.provider to AccountBadge("工"))
        )

        val kept = resolveModelsUpdate(
            current = current, next = refreshed, sameHost = true,
            targetSessionId = null, activeSessionId = null, sameRead = true, keepDraftChoice = true
        )!!
        assertEquals(chosen, kept.current)
        assertEquals(Thinking("high", listOf("low", "medium", "high")), kept.thinking)
        assertEquals(Speed("ultrafast", true), kept.speed)
        assertEquals(mapOf(chosen.provider to AccountBadge("工")), kept.accountBadges)
        assertEquals(listOf(chosen), kept.models)
        assertEquals(emptyList<ModelRef>(), kept.favorites)
        assertEquals(listOf(chosen.provider), kept.providerOrder)

        val sessionMerged = resolveModelsUpdate(
            current = current, next = refreshed, sameHost = true,
            targetSessionId = "s1", activeSessionId = "s1", sameRead = true, keepDraftChoice = false
        )
        assertEquals(refreshed, sessionMerged)

        assertNull(resolveModelsUpdate(current, refreshed, sameHost = false, targetSessionId = "s1", activeSessionId = "s1", sameRead = true, keepDraftChoice = false))
        assertNull(resolveModelsUpdate(current, refreshed, sameHost = true, targetSessionId = "s1", activeSessionId = "s2", sameRead = true, keepDraftChoice = false))
        assertNull(resolveModelsUpdate(current, refreshed, sameHost = true, targetSessionId = null, activeSessionId = "s1", sameRead = true, keepDraftChoice = true))
        assertNull(resolveModelsUpdate(current, refreshed, sameHost = true, targetSessionId = null, activeSessionId = null, sameRead = false, keepDraftChoice = true))

        // 电脑端删除已选模型后：当前已选保持原选择不悄悄改换，但快捷列表不再出现已删模型或已删收藏
        val deletedCatalog = ModelsInfo(
            models = listOf(fallback),
            current = fallback,
            favorites = listOf(ModelRef(chosen.provider, chosen.id), ModelRef(fallback.provider, fallback.id)),
            providerOrder = listOf(fallback.provider),
            accountBadges = mapOf(fallback.provider to AccountBadge("备"))
        )
        val afterDelete = resolveModelsUpdate(
            current = current, next = deletedCatalog, sameHost = true,
            targetSessionId = null, activeSessionId = null, sameRead = true, keepDraftChoice = true
        )!!
        assertEquals(chosen, afterDelete.current)
        assertEquals(listOf(fallback), quickModels(afterDelete, afterDelete.current))
    }

    @Test fun `快照请求期间完成和已读按顺序重放且中间报错不算结束`() {
        val refresh = Refresh()
        val finish = refresh.beginSnapshot()
        val history = refresh.beginHistory("s")
        val channels = listOf("agent-error", "turn-settled", "session-seen")
        channels.forEachIndexed { i, ch ->
            refresh.accept(Envelope(i.toLong() + 1, ch, AppJson.parseToJsonElement("""{"sessionId":"s"}""")), "s") {}
        }
        assertEquals(channels.drop(1), finish()!!.map { it.channel })
        assertEquals(listOf("session-seen"), history(4)!!.map { it.channel })
        val (histUnread, histRuns) = applySessionSeen(setOf("s"), listOf("old-run"), "s", "s", historyReplay = true)
        assertEquals(setOf("s"), histUnread)
        assertEquals(emptyList<String>(), histRuns)
        val (snapUnread, snapRuns) = applySessionSeen(setOf("s", "other"), listOf("old-run"), "s", "s", historyReplay = false)
        assertEquals(setOf("other"), snapUnread)
        assertEquals(emptyList<String>(), snapRuns)
    }

    @Test fun `后台计划合并通知并丢弃旧读和切走任务`() = kotlinx.coroutines.runBlocking {
        val queue = BackgroundPlans(this)
        val seen = mutableMapOf<String, List<Todo>>()
        val started = kotlinx.coroutines.CompletableDeferred<Unit>()
        val release = kotlinx.coroutines.CompletableDeferred<Unit>()
        val done = kotlinx.coroutines.CompletableDeferred<Unit>()
        val reads = mutableListOf<String>()
        fun update(id: String) = queue.request(id, { sid ->
            reads.add(sid)
            if (reads.size == 1) { started.complete(Unit); release.await(); Plan(listOf(Todo("旧"))) }
            else Plan(listOf(Todo(sid)), stale = sid == "c")
        }) { sid, steps ->
            seen[sid] = steps
            if (sid == "b") done.complete(Unit)
        }
        repeat(10) { update("b") }
        update("a"); update("c")
        started.await()
        queue.forget("a")
        update("b")
        release.complete(Unit)
        kotlinx.coroutines.withTimeout(2000) { done.await() }
        assertEquals(listOf("b", "c", "b"), reads)
        assertEquals(mapOf("b" to listOf(Todo("b")), "c" to emptyList()), seen)
    }

    @Test fun `无归属的计划数组不能污染当前会话`() {
        val refresh = Refresh()
        val unowned = Envelope(4, "todos", AppJson.parseToJsonElement("[]"))
        assertFalse(refresh.accept(unowned, null) { fail() })
    }

    @Test fun `脱敏的计划通知必须补读而不能当空清单`() {
        val refresh = Refresh()
        var reads = 0
        val changed = Envelope(3, "todos", AppJson.parseToJsonElement("{}"))
        assertFalse(refresh.accept(changed, "s") { reads++ })
        assertEquals(1, reads)
        assertTrue(refresh.accept(changed.copy(seq = 4, payload = AppJson.parseToJsonElement("[]")), "s") { fail() })
    }

    @Test fun `空流首次断线后补发的完成事件仍应提醒`() {
        val cursor = EventCursor()
        cursor.ready("a", 0)
        cursor.ready("a", 1)
        assertTrue(cursor.accept(1) {})
        assertFalse(cursor.replaying)
    }

    @Test fun `重连不把剩余冷启动回放当成新提醒`() {
        val cursor = EventCursor()
        cursor.ready("a", 3)
        cursor.accept(1) {}
        cursor.ready("a", 4)
        cursor.accept(2) {}
        assertTrue(cursor.replaying)
        cursor.accept(4) {}
        assertFalse(cursor.replaying)
    }

    @Test fun `选图返回仍归发起草稿，换电脑后丢弃`() {
        assertEquals("a|s1|", imageTarget("a|s1|", "a|s1|question"))
        assertEquals("a|s1|", imageTarget("a|s1|", "a|s2|"))
        assertNull(imageTarget("a|s1|", "b|s2|"))
        assertNull(imageTarget(null, "a|s1|"))
    }

    @Test fun `配对读取失败不能当成首次启动`() {
        assertNull(readPairings { throw java.io.IOException("fixture") })
        assertNull(readPairings { throw IllegalArgumentException("fixture") })
        assertEquals("密钥已换，允许重新配对", emptyList<Connection>(), readPairings { throw javax.crypto.AEADBadTagException() })
        assertEquals(emptyList<Connection>(), readPairings { emptyList() })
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

    @Test fun `断线期间完成的回合，重连补发时照常提醒`() {
        val cursor = EventCursor()
        cursor.ready("first", 8)
        for (seq in 7L..9L) cursor.accept(seq) {}
        cursor.ready("first", 12)
        for (seq in 10L..12L) { assertTrue(cursor.accept(seq) {}); assertFalse(cursor.replaying) }
    }

    @Test fun `断线前的旧内容再长，也不盖住快照里已经结束的状态`() {
        val ledger = ThreadLedger()
        ledger.markLiveWrite("m1")
        fun step(status: String, output: String) = Message(id = "m1", role = "assistant", toolCalls = listOf(ToolCall(id = "c1", status = status, output = output)))
        val merged = ledger.reconcileSnapshot(listOf(step("running", "x".repeat(20_000))), listOf(step("done", "x".repeat(4000))), ledger.tick())
        assertEquals("done", merged.messages[0].toolCalls!![0].status)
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

    @Test fun `只存没发出去的草稿文字和缺图标记`() {
        val image = ImageInput("image/png", "image-bytes")
        assertEquals(mapOf(
            "pc|s1|" to SavedDraft("写了一半"), "pc|null|" to SavedDraft("还在建会话"),
            "pc|s5|" to SavedDraft("", true), "pc|s6|" to SavedDraft("带图", true)
        ), unsentDrafts(mapOf(
            "pc|s1|" to Draft("写了一半"),
            "pc|null|" to Draft("还在建会话", sending = true),
            "pc|s1|q1" to Draft("回答里可能有密钥"),
            "pc|s2|" to Draft("正在发", sending = true),
            "pc|s3|" to Draft("等回执", unconfirmed = "k"),
            "pc|s4|" to Draft("  "),
            "pc|s5|" to Draft(images = listOf(image)),
            "pc|s6|" to Draft("带图", listOf(image))
        )))
    }
}
