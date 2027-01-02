package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import com.yudatoux.yan.mobile.ui.numberAnswer
import com.yudatoux.yan.mobile.ui.providerDisplayName
import com.yudatoux.yan.mobile.ui.invalidAnswers
import com.yudatoux.yan.mobile.ui.addsNewline
import com.yudatoux.yan.mobile.ui.displayVersion
import com.yudatoux.yan.mobile.ui.editLines
import com.yudatoux.yan.mobile.ui.splitPatch
import com.yudatoux.yan.mobile.ui.tabletopSplit
import com.yudatoux.yan.mobile.ui.arrange
import com.yudatoux.yan.mobile.ui.anchorIndex
import com.yudatoux.yan.mobile.ui.collectOutline
import com.yudatoux.yan.mobile.ui.outlineStart
import com.yudatoux.yan.mobile.ui.userIndex
import com.yudatoux.yan.mobile.ui.popAt
import com.yudatoux.yan.mobile.ui.quickModels
import com.yudatoux.yan.mobile.ui.resetText
import com.yudatoux.yan.mobile.ui.shortName
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId

class CoreTest {
    @Test fun numberedChatGptLabels() {
        val first = "openai-codex-1-" + "a".repeat(24)
        val second = "openai-codex-2-" + "b".repeat(24)
        assertEquals("ChatGPT 1", providerDisplayName(first))
        val old = AppJson.decodeFromString<ModelsInfo>("{}")
        assertEquals("ChatGPT 2", providerDisplayName(second, old.accountBadges))
        val info = AppJson.decodeFromString<ModelsInfo>("""{"accountBadges":{"$first":{"text":"工","color":"blue"},"$second":{"text":"家"}}}""")
        assertEquals("ChatGPT 工", providerDisplayName(first, info.accountBadges))
        assertEquals("ChatGPT 家", providerDisplayName(second, info.accountBadges))
        assertEquals("ChatGPT 2", providerDisplayName(second, mapOf(second to AccountBadge())))
        assertEquals("ChatGPT 1", providerDisplayName(first, mapOf(first to AccountBadge("工"), second to AccountBadge("工"))))
        assertEquals("ChatGPT 1", providerDisplayName(first, mapOf(first to AccountBadge("2"))))
        assertEquals("Codex", providerDisplayName("openai-codex"))
    }

    @Test fun outlineCrossesToolOnlyPagesAndLocatesTheRightQuestion() = runBlocking {
        val messages = listOf(Message("a", "user", "同名问题"), Message("b", "assistant", "回复"),
            Message("c", "user", "宿主", hostNotice = true), Message("d", "assistant", "过程", thinking = "思考"),
            Message("e", "user", images = listOf(ImageRef())), Message("f", "user", "同名问题"))
        val latest = HistoryPage(messages.takeLast(2), hasMore = true, nextBefore = "e", messageSeq = 91, state = SessionState(isStreaming = true))
        val turns = collectOutline(latest) { before ->
            when (before) {
                "e" -> HistoryPage(emptyList(), hasMore = true, nextBefore = "c")
                "c" -> HistoryPage(messages.take(2))
                else -> error(before)
            }
        }
        assertEquals(listOf("a", "e", "f"), turns.map { it.id })
        assertEquals("图片", turns[1].title)
        assertEquals(1, turns.outlineStart("f"))
        assertEquals(0, turns.outlineStart("a"))
        assertEquals(0, turns.outlineStart(null))
        assertEquals(0, turns.outlineStart("missing"))
        val middle = latest.prepend("e", HistoryPage(messages.subList(2, 4), hasMore = true, nextBefore = "c"))!!
        val full = middle.prepend("c", HistoryPage(messages.take(2)))!!
        assertEquals(messages, full.messages)
        assertEquals(latest.state, full.state)
        assertEquals(latest.messageSeq, full.messageSeq)
        val rows = arrange(full.messages, true, emptyList())
        assertEquals(0, rows.userIndex("a", false))
        assertEquals(rows.lastIndex + 1, rows.userIndex("f", true))
        assertNull(rows.userIndex("c", false))
    }

    @Test fun prependAcrossThinkingGroupKeepsTheSameReadingRow() {
        val tail = listOf(Message("t2", "assistant", thinking = "继续"), Message("a", "assistant", "答案"))
        val old = arrange(tail, false, emptyList())
        val joined = arrange(listOf(Message("u", "user", "问"), Message("t1", "assistant", thinking = "开头")) + tail, false, emptyList())
        assertEquals(1, joined.anchorIndex(old[0].key, old[1].key))
        assertEquals(2, joined.anchorIndex(old[1].key, null))
        assertEquals(-1, joined.anchorIndex("w:missing", "b:missing"))
    }

    @Test fun staleAndRepeatingCursorsCannotPrepend() {
        val page = HistoryPage(listOf(Message("b")), hasMore = true, nextBefore = "b")
        assertNull(page.prepend("old", HistoryPage(listOf(Message("a")))))
        assertNull(page.prepend("b", page.copy(messages = listOf(Message("a")))))
        assertNull(page.prepend("b", HistoryPage()))
        assertEquals(listOf("a", "b"), page.prepend("b", HistoryPage(listOf(Message("a"), Message("b"))))!!.messages.map { it.id })
    }

    @Test fun backgroundReminderChannelsAreIndependent() {
        val off = Reminders()
        assertFalse(off.enabled)
        for (kind in Reminder.entries) {
            val only = off.with(kind, true)
            assertTrue(only.enabled)
            val other = Reminder.entries.single { it != kind }
            assertTrue(only.shouldNotify(kind, foreground = false, silent = false))
            assertFalse(only.shouldNotify(other, foreground = false, silent = false))
            assertFalse(only.shouldNotify(kind, foreground = true, silent = false))
            assertFalse(only.shouldNotify(kind, foreground = false, silent = true))
            assertEquals(only, Reminders(true, true).with(other, false))
            assertEquals(off, only.with(kind, false))
        }
    }

    @Test fun desktopSilencePreservesTaskAndQuestion() {
        val done = event(1, "turn-settled", """{"silent":true,"outcome":"completed"}""")
        assertTrue(done.silent)
        assertEquals("s", done.sessionId)
        assertFalse(event(2, "turn-settled", """{"outcome":"completed"}""").silent)
        val q = AppJson.decodeFromString<Question>("""{"id":"q","method":"confirm","sensitive":true,"silent":true}""")
        assertTrue(q.isApproval && q.silent)
        assertFalse(Question("legacy").silent)
    }

    @Test fun partialSnapshotsReplaceTextWithoutLosingHistoryOrTools() {
        val call = ToolCall("t")
        val base = HistoryPage(listOf(Message("u", "user", "hi"), Message("a", "assistant", "一", toolCalls = listOf(call))),
            hasMore = true, nextBefore = "u", state = SessionState(isStreaming = true))
        fun frame(text: String) = HistoryPage(messages = listOf(Message("a", "assistant", text)), liveOnly = true)
        val updated = mergeTail(mergeTail(base, frame("一二")), frame("一二三"))
        assertEquals(listOf("hi", "一二三"), updated.messages.map { it.text })
        assertEquals(listOf(call), updated.messages.last().toolCalls)
        assertEquals("u", updated.nextBefore)
        assertEquals(base.state, updated.state)
        assertEquals("一二", mergeTail(HistoryPage(), frame("一二")).messages.single().text)
    }

    @Test fun hideHostNoticesOnlyInTheTimeline() {
        val notice = "[砚宿主通知：后台终端命令]\n任务结束"
        val messages = listOf(Message("u", "user", "关于$notice"), Message("n", "user", notice),
            Message("s", "user", "<subagent-notification id=\"a\">结果</subagent-notification>"),
            Message("h", "user", "内部通知", hostNotice = true), Message("a", "assistant", notice))
        val rows = com.yudatoux.yan.mobile.ui.arrange(messages, false, emptyList())
        assertEquals(listOf("u:u", "b:a", "e:a"), rows.map { it.key })
        assertEquals(5, messages.size)
    }

    @Test fun draftSpeedBelongsToTheSelectedModel() {
        val info = AppJson.decodeFromString<ModelsInfo>("""{"models":[{"provider":"p","id":"a","draftSpeed":{"value":"fast","ultrafastSupported":true}},{"provider":"p","id":"b"}]}""")
        assertEquals(Speed("fast", true), info.models.first().draftSpeed)
        assertNull(info.models.last().draftSpeed)
        assertEquals("快速", com.yudatoux.yan.mobile.ui.speedLabel("fast"))
        assertEquals("极速", com.yudatoux.yan.mobile.ui.speedLabel("ultrafast"))
    }

    @Test fun `新任务的思考档位随模型走`() {
        val info = AppJson.decodeFromString<ModelsInfo>("""{"models":[{"provider":"p","id":"a","draftThinking":{"level":"high","levels":["off","low","high","max"]}},{"provider":"p","id":"b"}]}""")
        assertEquals(Thinking("high", listOf("off", "low", "high", "max")), info.models.first().draftThinking)
        assertNull(info.models.last().draftThinking)
        assertEquals("high", clampLevel("high", listOf("low", "high")))
        assertEquals("high", clampLevel("medium", listOf("low", "high")))
        assertEquals("high", clampLevel("max", listOf("low", "high")))
        assertEquals("low", clampLevel("?", listOf("low", "high")))
    }

    @Test fun `日期版本号按年月日时分显示`() {
        assertEquals("V2026.01.01 1010", displayVersion("2026.101.1010"))
        assertEquals("V2026.12.31 0005", displayVersion("2026.1231.5"))
        assertEquals("0.20.7", displayVersion("0.20.7"))
    }

    @Test fun `独立正文和错误不共用回执与复制文本`() {
        val a = Message("a", "assistant", "first", model = "one")
        val b = Message("b", "assistant", "second", model = "two")
        fun ends(vararg messages: Message) = com.yudatoux.yan.mobile.ui.arrange(messages.toList(), false, emptyList())
            .filterIsInstance<com.yudatoux.yan.mobile.ui.Item.End>()
        assertEquals(listOf("first", "second"), ends(a, b).map { it.text })
        assertEquals(listOf("one", "two"), ends(a, b).map { it.model })
        assertEquals(2, ends(a.copy(text = null, isError = true), b).size)
        assertEquals(1, ends(a.copy(text = null, thinking = "thinking"), b).size)
        assertEquals(1, ends(a.copy(role = "toolResult"), b).size)
    }

    @Test fun `数字表单拒绝非有限值并保留大数`() {
        val field = Field("n", kind = "number", optional = true)
        fun valid(value: String) = invalidAnswers(listOf(field), mapOf("n" to value), emptyMap()).isEmpty()
        for (value in listOf("NaN", "Infinity", "-Infinity", "1e309")) assertFalse(value, valid(value))
        assertTrue(valid(""))
        assertTrue(valid("-2.5"))
        assertEquals(1e20, numberAnswer("1e20").toString().toDouble(), 0.0)
        assertEquals("42", numberAnswer("42").toString())
    }

    @Test fun `表单只接受真实日历日期且允许留空选填项`() {
        val date = Field("day", kind = "date")
        fun valid(value: String, optional: Boolean = false) =
            invalidAnswers(listOf(date.copy(optional = optional)), mapOf("day" to value), emptyMap()).isEmpty()
        assertFalse(valid("2026-02-30"))
        assertFalse(valid("2023-02-29", true))
        assertFalse(valid("2024-2-9"))
        assertFalse(valid(""))
        assertTrue(valid("", true))
        assertTrue(valid("2024-02-29"))
    }

    private val v = AppJson.parseToJsonElement(javaClass.getResource("/relay-vector.json")!!.readText()).jsonObject
    private fun frames(key: String) = (v[key] as JsonArray).map { (it as JsonPrimitive).content }
    @Test fun hybridVector() {
        RelayOffer(v.str("kemSeed")!!.fromB64u()).use { offer ->
            assertEquals(v.str("kemPublic"), offer.publicKey.b64u())
            val cipher = v.str("kemCipher")!!
            val kem = offer.receive(cipher)
            fun derive(k: RelayKem) = Crypto.clientKeys(v.str("clientSecret")!!.fromB64u(), v.str("ephSecret")!!.fromB64u(),
                v.str("host")!!.fromB64u(), v.str("hostEph")!!.fromB64u(), k)
            val keys = derive(kem)
            assertEquals(v.str("hybridSend"), keys.send.b64u())
            assertEquals(v.str("hybridRecv"), keys.recv.b64u())
            assertThrows(Exception::class.java) { offer.receive(cipher.dropLast(1)) }
            assertThrows(Exception::class.java) { offer.receive(cipher + "=") }
            val changed = cipher.fromB64u().also { it[0] = (it[0].toInt() xor 1).toByte() }
            assertNotEquals(keys.send.b64u(), derive(offer.receive(changed.b64u())).send.b64u())
        }
        assertNotEquals(RelayOffer().use { it.publicKey.b64u() }, RelayOffer().use { it.publicKey.b64u() })
    }

    private fun channel() = SealedChannel(Crypto.clientKeys(v.str("clientSecret")!!.fromB64u(), v.str("ephSecret")!!.fromB64u(), v.str("host")!!.fromB64u(), v.str("hostEph")!!.fromB64u()))

    // 向量由 scripts/test-android-relay-vector.mjs 用电脑端实现生成
    @Test fun `加密帧和电脑端逐字节一致`() {
        val c = channel()
        assertEquals(frames("clientFrames"), listOf("""{"t":"auth","name":"手机"}""", """{"t":"abort","id":"w1"}""").map(c::seal))
        assertEquals(listOf("""{"t":"welcome"}""", """{"t":"chunk","text":"你好"}"""), frames("serverFrames").map(c::open))
        assertEquals(v.str("fingerprint"), Crypto.fingerprint(v.str("host")!!))
        val clientSecret = v.str("clientSecret")!!.fromB64u()
        val hostRaw = v.str("host")!!.fromB64u()
        assertTrue(Crypto.verifyPairingReplacedProof(v.str("replacedProof"), clientSecret, hostRaw))
        assertFalse(Crypto.verifyPairingReplacedProof("forged-proof", clientSecret, hostRaw))
        val bin = RelayFrames.decode(v.str("binaryInnerB64u")!!.fromB64u())
        assertEquals("r9", bin.header.str("id"))
        assertArrayEquals(v.str("binaryPayloadB64u")!!.fromB64u(), bin.bytes)
        val comp = RelayFrames.decode(v.str("compressedInnerB64u")!!.fromB64u())
        assertEquals("r10", comp.header.str("id"))
        assertEquals(1024, comp.bytes!!.size)
        assertTrue(comp.bytes!!.all { it == 0x41.toByte() })
    }

    @Test fun `重放乱序和改过的帧都拒收`() {
        val (first, second) = frames("serverFrames")
        assertThrows(Exception::class.java) { channel().open(second) }
        channel().run { open(first); assertThrows(Exception::class.java) { open(first) } }
        val raw = first.substring(2).fromB64u().also { it[12] = (it[12] + 1).toByte() }
        assertThrows(Exception::class.java) { channel().open("x." + raw.b64u()) }
    }

    @Test fun `全零公钥拒绝`() { assertThrows(Exception::class.java) { Crypto.clientKeys(ByteArray(32) { 1 }, ByteArray(32) { 2 }, ByteArray(32), ByteArray(32)) } }

    private fun link(extra: String = "") = "https://x.example/r/#p=" + """{"v":2,"k":"yan","m":"phone","d":["ws://100.64.0.2:37892/remote/v1/tunnel","file:///etc"],"s":"${v.str("host")}","c":"R","y":"C","n":"书房"$extra}""".toByteArray().b64u()

    @Test fun `配对链接`() {
        val p = parsePairing(link())!!
        assertEquals("书房", p.computerName)
        assertEquals(listOf("ws://100.64.0.2:37892/remote/v1/tunnel"), p.config.direct)
        assertNotNull(parsePairing(link(""","f":"${v.str("fingerprint")}"""")))
        assertNull("指纹和公钥对不上", parsePairing(link(""","f":"0000-0000-0000-0000"""")))
        assertNull(parsePairing("https://example.com"))
    }

    @Test fun `审批内容能从电脑端的 JSON 解析`() {
        val info = AppJson.decodeFromString<ApprovalInfo>("""{"kind":"danger","tool":"bash","detail":"git push -f","reasons":["强推"],"cwd":"D:/a","sessionGrant":true}""")
        assertEquals("强推", info.headline("强推"))
        assertTrue(info.sessionGrant)
    }

    @Test fun `审批理由只在路径已是详情第一行时省略`() {
        val out = "写入项目之外的路径："
        fun shown(detail: String, vararg reasons: String) = ApprovalInfo(detail = detail, reasons = reasons.toList()).shownReasons("标题")
        val outside = ApprovalInfo(kind = "outside", detail = "D:/a.txt", reasons = listOf(out + "D:/a.txt"))
        assertEquals("写入项目之外的路径", outside.headline(out + "D:/a.txt"))
        assertEquals(emptyList<String>(), outside.shownReasons(out + "D:/a.txt"))
        val long = ApprovalInfo(kind = "danger", detail = "x", reasons = listOf("长".repeat(100)))
        assertEquals("标题截短时正文给全文", listOf("长".repeat(100)), long.shownReasons("长".repeat(100)))
        assertEquals(listOf("删除 stash"), ApprovalInfo(kind = "danger", detail = "x", reasons = listOf("强推", "删除 stash")).shownReasons("强推"))
        assertEquals(emptyList<String>(), shown("D:/other/a.txt\n\n内容", out + "D:\\other\\a.txt"))
        assertEquals("内容里写着真实目标也照样显示", listOf(out + "D:/real.txt"), shown("link/a.txt\n\nD:/real.txt", out + "D:/real.txt"))
        assertEquals(listOf(out + "D:/a.txt（删除）"), shown("D:/a.txt", out + "D:/a.txt（删除）"))
        assertEquals(listOf(out + "D:/a.txt（删除）"), shown("D:/a.txt（删除）", out + "D:/a.txt（删除）"))
        assertEquals(listOf(out + "D:/a.txt"), shown("D:/a.txt\r其他内容", out + "D:/a.txt"))
        assertEquals(listOf("强推"), shown("git push -f", "强推"))
    }

    private fun page(vararg ids: String, more: Boolean) = HistoryPage(ids.map { Message(it) }, hasMore = more, nextBefore = ids.first())

    @Test fun `补读尾部不丢已翻出来的旧消息`() {
        val merged = mergeTail(page("a", "b", "c", more = false), page("b", "c", "d", more = true))
        assertEquals(listOf("a", "b", "c", "d"), merged.messages.map { it.id })
        assertFalse(merged.hasMore)
        assertEquals("接不上就整页换掉", listOf("x", "y"), mergeTail(page("a", more = false), page("x", "y", more = true)).messages.map { it.id })
    }

    private fun event(seq: Long, channel: String, payload: String) = AppJson.decodeFromString<Envelope>("""{"seq":$seq,"channel":"$channel","payload":$payload,"runtime":{"sessionId":"s"}}""")

    @Test fun `读历史期间的事件只补没包含的`() {
        val r = Refresh()
        val finish = r.beginHistory("s")
        listOf(4L, 6L).forEach { assertTrue(r.accept(event(it, "msg-update", """{"id":"m","patch":{"textDelta":"x"}}"""), "s") {}) }
        assertEquals(listOf(6L), finish(5)!!.map { it.seq })
        assertFalse("已包含在历史里的迟到事件", r.accept(event(5, "msg-update", """{"id":"m","patch":{}}"""), "s") {})
        var reread = false
        assertFalse(r.accept(event(7, "msg-add", """{"sessionId":"s"}"""), "s") { reread = true })
        assertTrue("不带正文的通知触发重读", reread)
        val again = r.beginHistory("s")
        assertTrue(r.accept(event(8, "todos", """[{"text":"一","done":true}]"""), "s") {})
        assertEquals("读的途中待办变了，不能被更早算出的那页盖回去", listOf("todos"), again(9)!!.map { it.channel })
    }

    @Test fun `拆分补丁`() {
        val files = splitPatch("diff --git a/a.sql b/a.sql\r\n--- a/a.sql\r\n+++ b/a.sql\r\n@@ -1 +1 @@\r\n--- 旧注释\r\n+++ 新内容\r\n\\ No newline at end of file\r\ndiff --git a/图 片.png b/图 片.png\r\nBinary files a/x and b/x differ\r\n")
        assertEquals(listOf("a.sql", "图 片.png"), files.map { it.path })
        assertEquals(1 to 1, files[0].added to files[0].removed)
    }

    // 向量由 scripts/test-thread-ledger-vector.mjs 用电脑端 ThreadLedger 生成
    @Test fun `消息对账账本与电脑端逐项一致`() {
        val doc = AppJson.parseToJsonElement(javaClass.getResource("/ledger-vector.json")!!.readText()).jsonObject
        val cases = doc["cases"] as JsonArray
        for (raw in cases) {
            val c = raw.jsonObject
            val ledger = ThreadLedger()
            (c["liveWrites"] as? JsonArray)?.forEach {
                val obj = it.jsonObject
                ledger.markLiveWrite(obj.str("id")!!, (obj["at"] as JsonPrimitive).content.toLong())
            }
            (c["tombstones"] as? JsonArray)?.forEach { ledger.markTombstone((it as JsonPrimitive).content) }
            val previous = (c["previous"] as JsonArray).map { AppJson.decodeFromJsonElement(Message.serializer(), it) }
            val snapshot = (c["snapshot"] as JsonArray).map { AppJson.decodeFromJsonElement(Message.serializer(), it) }
            val requestedAt = (c["requestedAt"] as JsonPrimitive).content.toLong()
            val expectedIds = (c["expectedIds"] as JsonArray).map { (it as JsonPrimitive).content }
            val expectedSendKeys = (c["expectedSendKeys"] as JsonArray).map { (it as JsonPrimitive).content }
            val expectedBlocked = (c["expectedBlockedRemovals"] as JsonPrimitive).content.toInt()
            val result = ledger.reconcileSnapshot(previous, snapshot, requestedAt)
            assertEquals(c.str("name"), expectedIds, result.messages.map { it.id })
            assertEquals(c.str("name"), expectedSendKeys, result.messages.map { sendKeyOf(it) })
            assertEquals(c.str("name"), expectedBlocked, result.blockedRemovals)
            assertEquals(c.str("name"), (c["expectedTexts"] as JsonArray).map { (it as JsonPrimitive).contentOrNull }, result.messages.map { it.text })
            assertEquals(c.str("name"), (c["expectedEntryIds"] as JsonArray).map { (it as JsonPrimitive).contentOrNull }, result.messages.map { it.entryId })
        }
        assertFalse(isTurnCompletionEvent("reset"))
        assertFalse(isTurnCompletionEvent("sync"))
        assertTrue(isTurnCompletionEvent(null))
        assertTrue(isTurnCompletionEvent("completed"))
    }

    @Test fun `成果子资源安全边界与电脑端一致`() {
        assertTrue(isAllowedArtifactSubresourceUrl("about:blank"))
        assertTrue(isAllowedArtifactSubresourceUrl("data:image/png;base64,AAAA"))
        assertFalse(isAllowedArtifactSubresourceUrl("data:text/html,<script>alert(1)</script>"))
        assertFalse(isAllowedArtifactSubresourceUrl("file:///etc/passwd"))
        assertFalse(isAllowedArtifactSubresourceUrl("content://com.android.providers/1"))
        assertFalse(isAllowedArtifactSubresourceUrl("https://evil.example/exfil"))
        assertFalse(isAllowedArtifactSubresourceUrl("http://127.0.0.1:23001/api"))
    }

    private val zone = ZoneId.of("Australia/Sydney")
    private val today = LocalDate.of(2026, 12, 26)
    private fun session(id: String, daysAgo: Long, project: String? = "a", pinned: Boolean = false, hour: Int = 12) =
        SessionItem(id, id, projectId = project, cwdName = "临时", pinned = pinned, updatedAt = today.minusDays(daysAgo).atTime(hour, 0).atZone(zone).toInstant().toEpochMilli().toDouble())
    private fun groups(list: List<SessionItem>, byProject: Boolean = false, marks: Map<String, Mark> = emptyMap()) =
        homeGroups(list, byProject, { if (it.projectId == null) "" else "项目 ${it.projectId}" }, { marks[it.id] ?: Mark.None }, today, zone)

    @Test fun `首页按状态分组`() {
        val list = listOf(session("更早", 7), session("六天前", 6), session("昨天", 1, hour = 23), session("今天", 0, hour = 0), session("置顶", 30, pinned = true), session("在跑", 9), session("未读", 9), session("等我", 40, pinned = true))
        val marks = mapOf("等我" to Mark.Ask, "在跑" to Mark.Running, "未读" to Mark.Unread)
        assertEquals(
            listOf("等你处理" to listOf("等我"), "已置顶" to listOf("置顶"), "运行中" to listOf("在跑"), "未读" to listOf("未读"), "今天" to listOf("今天"), "昨天" to listOf("昨天"), "最近 7 天" to listOf("六天前"), "更早" to listOf("更早")),
            groups(list, marks = marks).map { g -> g.title to g.items.map { it.id } }
        )
        assertTrue(groups(emptyList()).isEmpty())
    }

    @Test fun `首页按项目分组时每个会话只出现一次`() {
        val list = listOf(session("a1", 3), session("b1", 1, "b"), session("a2", 0), session("散", 2, null), session("置顶", 5, "b", pinned = true), session("等我", 9))
        val out = groups(list, byProject = true, marks = mapOf("等我" to Mark.Ask, "a1" to Mark.Running))
        assertEquals(listOf("等你处理", "已置顶", "项目 a", "项目 b", "其他"), out.map { it.title })
        assertEquals(listOf("a2", "a1"), out[2].items.map { it.id })
        assertEquals(listOf(false, false, true, true, true), out.map { it.project })
        assertEquals(list.map { it.id }.sorted(), out.flatMap { g -> g.items.map { it.id } }.sorted())
    }

    private fun call(id: String, name: String, args: String = "{}") = ToolCall(id, name, AppJson.parseToJsonElement(args))

    @Test fun `工具过程收成一句`() {
        assertEquals("读取 2 个文件，修改 1 个文件，运行 2 条命令", workSummary(listOf(
            call("1", "read", """{"path":"a.ts"}"""), call("2", "Read", """{"file_path":"a.ts"}"""), call("3", "read", """{"path":"b.ts"}"""),
            call("4", "edit", """{"path":"a.ts"}"""), call("5", "bash"), call("6", "bash")
        )))
        assertEquals("", workSummary(emptyList()))
    }

    @Test fun `补丁行号新旧分开数`() {
        val f = splitPatch("diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -10,3 +20,3 @@ fn()\n 甲\n-乙\n+丙\n+丁\n 戊\n@@ -40 +51 @@\n--- 旧\n+++ 新\n\\ No newline at end of file\n").single()
        assertEquals(listOf('@' to null, ' ' to 20, '-' to 11, '+' to 21, '+' to 22, ' ' to 23, '@' to null, '-' to 40, '+' to 51), f.lines.map { it.kind to it.no })
        assertEquals("fn()", f.lines.first().text)
        assertEquals(3 to 2, f.added to f.removed)
        assertEquals("-- 旧", f.lines[7].text)
        assertEquals("binary", splitPatch("diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n").single().omitted)
    }

    @Test fun `编辑工具的参数能变成增删行`() {
        assertEquals(listOf('-' to "旧", '+' to "新", '+' to "行"), editLines(call("1", "edit", """{"path":"a","oldText":"旧\n","newText":"新\n行"}""")).map { it.kind to it.text })
        assertEquals(listOf('-', '+', '@', '+'), editLines(call("2", "edit", """{"edits":[{"oldText":"a","newText":"b"},{"oldText":"","newText":"c"}]}""")).map { it.kind })
        assertTrue(editLines(call("3", "bash", """{"command":"ls"}""")).isEmpty())
    }

    @Test fun `新旧电脑端的快照和差异都能解析`() {
        assertNull(AppJson.decodeFromString<Snapshot>("""{"sessions":[]}""").unreadSessions)
        val snap = AppJson.decodeFromString<Snapshot>("""{"sessions":[{"id":"s","updatedAt":1,"lastReply":{"text":"好了"}}],"unreadSessions":["s"]}""")
        assertEquals("好了", snap.sessions.single().lastReply?.text)
        assertEquals(listOf("s"), snap.unreadSessions)
        val page = AppJson.decodeFromString<HistoryPage>("""{"messages":[],"plan":{"todos":[{"text":"一","done":true},{"text":"二","done":false,"status":"in_progress"}],"stale":false}}""")
        assertEquals(listOf("done", "in_progress"), page.plan!!.todos.map { it.state })
        val diff = AppJson.decodeFromString<SessionDiff>("""{"branch":"main","added":1,"removed":0,"total":2,"truncated":false,"files":[{"path":"a","status":"M","added":1,"removed":0,"patch":"x"},{"path":"b.png","status":"A","added":0,"removed":0,"omitted":"binary"},{"path":"c","omitted":"以后新加的"}]}""")
        assertEquals("不认识的原因不报错", listOf(null, "binary", "以后新加的"), diff.files.map { it.omitted })
    }

    @Test fun `半折时消息占上面 55%，不停在铰链中间`() {
        assertEquals(1452, tabletopSplit(2640, 1320, 1320))
        // 双屏带物理铰链：分界落到铰链下沿
        assertEquals(1500, tabletopSplit(2600, 1300, 1500))
        // 分屏后折痕贴着窗口边、在窗口外，都不分
        assertNull(tabletopSplit(1320, 1320, 1320))
        assertNull(tabletopSplit(1320, 0, 0))
        assertNull(tabletopSplit(1000, 1400, 1400))
        assertNull(tabletopSplit(0, 0, 0))
    }

    @Test fun `重放的旧建议不能盖掉历史里更新的`() {
        val r = Refresh()
        val status = { seq: Long -> event(seq, "status", """{"key":"$SUGGESTION_KEY","text":"旧"}""") }
        val finish = r.beginHistory("s")
        listOf(3L, 5L, 7L).forEach { assertTrue(r.accept(status(it), "s") {}) }
        assertEquals("读历史期间到的，只补比历史新的", listOf(7L), finish(5)!!.map { it.seq })
        assertFalse("平时收到的也一样", r.accept(status(4), "s") {})
        assertFalse(r.accept(status(5), "s") {})
        assertTrue(r.accept(status(6), "s") {})
        assertTrue("别的会话不受影响", r.accept(status(4), "other") {})
    }

    private fun shown(text: String?, lastUser: String? = null, enabled: Boolean = true, running: Boolean = false, answering: Boolean = false) = visibleSuggestion(text, lastUser, enabled, running, answering)

    @Test fun `什么时候给出建议`() {
        assertEquals("跑一遍测试", shown("  跑一遍测试\n"))
        listOf(null, "", "  ", "!rm -rf", "/clear", " /clear").forEach { assertNull(it, shown(it)) }
        assertNull(shown("继续", enabled = false)); assertNull(shown("继续", running = true)); assertNull(shown("继续", answering = true))
        assertNull("和刚说过的一样", shown("可以，  合并吧！", "可以， 合并吧。"))
        assertNull(shown("合并\u00a0吧", "合并 吧?"))
        assertEquals("合并", shown("合并", "合并吧"))
    }

    @Test fun `二选一只要有一处不合规矩就不用`() {
        val reply = "改完了。**要不要现在合并到 `main`？**"
        fun pair(choices: String = """["合并","先等等"]""", quote: String = "要不要现在合并到 `main`？", target: String = "1") = replyPair("""pair:{"choices":$choices,"quote":"$quote","target":$target}""", reply)
        assertEquals(ReplyPair(listOf("合并", "先等等"), "要不要现在合并到 `main`？", 1), pair())
        assertEquals(0, pair(target = "0")!!.target)
        listOf("2", "null", "\"1\"", "true").forEach { assertNull(it, pair(target = it)!!.target) }
        listOf("""["合并"]""", """["合并","合并"]""", """["合并","先等等","不"]""", """["合并",1]""", """["合并",""]""", """["合并"," 等等"]""", """["合并","/clear"]""", """["合并","!ls"]""", """["合并","a\nb"]""", "\"合并\"", """["合并","${"长".repeat(121)}"]""")
            .forEach { assertNull(it, pair(choices = it)) }
        assertNotNull(pair(choices = """["合并","${"长".repeat(120)}"]"""))
        listOf("要不要", "回复里没有的一句", "x".repeat(161)).forEach { assertNull(it, pair(quote = it)) }
        listOf("pair:", "pair:{", "pair:[]", "pair:null", "合并").forEach { assertNull(it, replyPair(it, reply)) }
        assertNull(replyPair("pair:{}", null))
        assertTrue("校验不过的也得认得出来，才不会当普通建议露出去", isPair("pair:{坏的"))
    }

    @Test fun `荧光笔按看得见的文字找位置`() {
        assertEquals(1 to (0..13), quoteSpot(listOf("改完了。", "要不要现在合并到 main？", "合并后会删掉分支"), "要不要现在合并到 `main`？"))
        assertEquals(0 to (2..5), quoteSpot(listOf("现在要不要做"), "**要不要做**"))
        assertNull("同一段出现两次", quoteSpot(listOf("要合并吗？要合并吗？"), "要合并吗？"))
        assertNull("两段各一次", quoteSpot(listOf("要合并吗？", "要合并吗？"), "要合并吗？"))
        assertNull("跨段", quoteSpot(listOf("要合并", "吗？"), "要合并\n\n吗？"))
    }

    @Test fun `进度条目先报等你处理的，没看到开始就不计时`() {
        val sessions = listOf(SessionItem(id = "a", title = "旧的", lastActivityAt = 1.0), SessionItem(id = "b", title = "新的", lastActivityAt = 9.0))
        val runners = listOf(Runner(runId = "1", sessionId = "a", running = true), Runner(runId = "2", sessionId = "b", running = true), Runner(runId = "3", sessionId = "c"))
        val plans = mapOf("b" to listOf(Todo("一", status = "done"), Todo("二", status = "active"), Todo("三")))
        val busy = liveTask(runners, emptyList(), sessions, plans, mapOf("b" to 5L))!!
        assertEquals(LiveTask("b", "新的", false, 1, 1, 3, "二", 5L), busy)
        val asked = liveTask(runners, listOf(Question(id = "q", sessionId = "a")), sessions, plans, mapOf("b" to 5L))!!
        assertTrue(asked.asking && asked.sid == "a" && asked.since == null)
        assertNull(liveTask(runners.filter { !it.running }, emptyList(), sessions, plans, emptyMap()))
    }

    @Test fun `小组件先列要管的，归档的不出现`() {
        val sessions = listOf("n" to 9.0, "u" to 1.0, "r" to 2.0, "q" to 0.0, "z" to 10.0).map { (id, at) -> SessionItem(id = id, title = id, lastActivityAt = at, archivedAt = if (id == "z") 1.0 else null) }
        val rows = glanceRows(sessions, 3, { when (it.id) { "q" -> Mark.Ask; "r" -> Mark.Running; "u" -> Mark.Unread; else -> Mark.None } }) { "项目" }
        assertEquals(listOf("q", "r", "u"), rows.map { it.sid })
        assertEquals("项目", glanceRows(sessions, 9, { Mark.None }) { "项目" }.first().project)
    }

    @Test fun `分享的标题和正文不重复`() {
        assertEquals("标题\nhttps://a.test", sharedText("标题", " https://a.test "))
        assertEquals("标题 https://a.test", sharedText("标题", "标题 https://a.test"))
        assertEquals("标题", sharedText("标题", null))
        assertEquals(SHARED_MAX, sharedText(null, "字".repeat(SHARED_MAX + 5)).length)
    }

    @Test fun `额度小组件先给每个账号一行，有余地再展开`() {
        val a = QuotaCard("a", windows = listOf(QuotaWindow("5 小时", 10.0, 100.0), QuotaWindow("本周", 95.0, 100.0), QuotaWindow("Opus", 50.0, 100.0)))
        val b = QuotaCard("b", windows = listOf(QuotaWindow("本周", 1.0, 100.0)))
        val c = QuotaCard("c", balance = Balance("余额", 1.0, "CNY"))
        assertEquals(QuotaPlan(listOf(a), emptyList()), quotaPlan(listOf(a, b, c), 80))
        assertEquals(QuotaPlan(listOf(a), listOf(b, c)), quotaPlan(listOf(a, b, c), 180))
        assertEquals(QuotaPlan(listOf(a, b), listOf(c)), quotaPlan(listOf(a, b, c), 260))
        assertEquals(listOf("本周", "Opus"), a.tightest(2).map { it.label })
        assertEquals("即将重置", left(-5.0))
        assertEquals("2 小时后重置", left(2.5 * 3_600_000))
    }

    @Test fun `点阵屏按比例点亮，没用完不铺满，字不出界`() {
        fun lit(gauge: Double) = dotScreen("", 20, 10, 1, gauge, false).let { g -> (0 until g.cols).count { g[it, 9] == DotGrid.FILL } }
        assertEquals(listOf(0, 1, 10, 19, 20), listOf(0.0, .01, .5, .999, 1.0).map(::lit))
        // 告急时最宽的「100%」也要整个放得下，而且和旁边那块一样大
        for ((w, h) in listOf(98 to 26, 98 to 60, 112 to 61, 144 to 60, 144 to 110)) {
            val fit = dotFit(listOf("100%", "92%"), w, h, true)
            val (cols, rows) = (w / fit.pitch + .01f).toInt() to (h / fit.pitch + .01f).toInt()
            fun ink(c: Int, r: Int) = dotScreen("100%", c, r, fit.scale, 1.0, false).cells.count { it == DotGrid.INK }
            assertEquals("$w×$h", ink(200, rows), ink(cols, rows))
            assertEquals("$w×$h", ink(cols, 200), ink(cols, rows))
            // 字和刻度之间空着一行
            val full = dotScreen("100%", cols, rows, fit.scale, 1.0, false)
            assertTrue("$w×$h", (1 until rows).none { y -> (0 until cols).any { x -> full[x, y] == DotGrid.FILL && full[x, y - 1] == DotGrid.INK } })
        }
        dotScreen("100%", 5, 3, 3, .5, true)
    }

    @Test fun `实体回车只在多出一个换行时算发送`() {
        assertTrue(addsNewline("ab", "ab\n") && addsNewline("a\nb", "a\n\nb") && addsNewline("", "\n"))
        assertFalse(addsNewline("ni", "你") || addsNewline("ab", "abc") || addsNewline("ab", "ab\nc"))
    }

    // 和 scripts/test-remote-web-panels.mjs 同一组数，两端规则要一致
    @Test fun `弹层贴着按钮放并留在屏幕里`() {
        val view = IntSize(800, 700)
        fun at(left: Int, top: Int, w: Int, h: Int) = popAt(IntRect(left, top, left + 40, top + 40), view, IntSize(w, h), 4, 12)
        assertEquals(IntOffset(548, 54), at(740, 10, 232, 300))
        assertEquals(IntOffset(20, 144), at(20, 100, 232, 300))
        assertEquals(IntOffset(300, 136), at(600, 640, 340, 500))
        assertEquals(IntOffset(12, 12), at(0, 300, 232, 690))
    }

    @Test fun `模型面板先列在用的再列收藏和同一家`() {
        assertEquals(listOf("Astra", "Opus 5.6", "Grok 5", "o9-mini"), listOf("GPT-6.3 Astra", "Claude Opus 5.6", "Grok 5", "o9-mini").map(::shortName))
        val all = listOf("a" to "1", "a" to "2", "b" to "3", "b" to "4", "c" to "5").map { (p, id) -> Model(id, p) }
        assertEquals(listOf("4", "5", "3", "1"), quickModels(ModelsInfo(all, favorites = listOf(ModelRef("c", "5"))), all[3]).map { it.id })
        assertEquals(listOf("1", "2"), quickModels(ModelsInfo(all, favorites = listOf(ModelRef("z", "8"))), Model("9", "z"), 2).map { it.id })
    }

    @Test fun `额度重置时间按远近说`() {
        val zone = ZoneId.systemDefault()
        fun at(day: LocalDate, h: Int, m: Int) = day.atTime(h, m).atZone(zone).toInstant().toEpochMilli()
        val now = at(LocalDate.of(2026, 12, 30), 12, 0)
        assertEquals("23:05", resetText(at(LocalDate.of(2026, 12, 30), 23, 5).toDouble(), now))
        assertEquals("周六 09:00", resetText(at(LocalDate.of(2027, 1, 2), 9, 0).toDouble(), now))
        assertEquals("1月20日", resetText(at(LocalDate.of(2027, 1, 20), 9, 0).toDouble(), now))
    }

    @Test fun `每种动作都有点阵而且会循环`() {
        fun group(name: String, vararg args: Pair<String, String>, status: String? = "running") = activityGroup(ToolCall("1", name, JsonObject(args.associate { (k, v) -> k to JsonPrimitive(v) }), status = status))
        assertEquals(listOf("read", "command", "browser", "image", "mcp", "question", "memUpdate", "memWrite", "pending", "other"), listOf(
            group("Read"), group("bash", "command" to "npm test"), group("bash", "command" to "yan browser open"), group("bash", "command" to "yan image generate"), group("mcp__x__y"),
            group("ask_user"), group("memory", "action" to "write", "id" to "3"), group("memory", "action" to "write"), group("bash", status = "pending"), group("说不清")))
        val a = FloatArray(2)
        val b = FloatArray(2)
        PixelsGenerated.animations.forEach { (name, art) ->
            assertEquals(name, 0, art.cells.length % art.size)
            assertTrue(name, PixelsGenerated.keyframes.containsKey(art.keyframe))
            for (i in art.cells.indices) for (ms in listOf(5_000L, 5_333L)) {
                art.at(i, ms, a); art.at(i, ms + art.period, b)
                assertEquals(name, a[0], b[0], .001f)
                assertTrue(name, a[0] in 0f..1f)
            }
        }
        assertTrue(PixelsGenerated.groups.values.all(PixelsGenerated.animations::containsKey))
    }
}
