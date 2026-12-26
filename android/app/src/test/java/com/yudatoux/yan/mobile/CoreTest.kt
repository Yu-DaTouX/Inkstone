package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import com.yudatoux.yan.mobile.ui.splitPatch
import com.yudatoux.yan.mobile.ui.invalidAnswers
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class CoreTest {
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

    @Test fun `同一会话切分支后相同位置的新条目替换旧长消息`() {
        fun message(entry: String, value: String) = AppJson.decodeFromString<Message>(
            """{"id":"m2","entryId":"$entry","text":"$value"}""")
        val old = message("branch-a", "previous branch").copy(clientId = "sent")
        val incoming = message("branch-b", "new")
        fun replace(previous: Message, next: Message) = mergeTail(
            HistoryPage(listOf(previous)), HistoryPage(listOf(next)), ThreadLedger(), 0L
        ).messages.single()
        val merged = replace(old, incoming)
        assertEquals("new", merged.text)
        assertEquals("sent", merged.clientId)
        val legacy = replace(Message("m2", text = "streamed"), incoming)
        assertEquals("streamed", legacy.text)
        assertEquals("a", replace(legacy, message("branch-a", "a")).text)
    }

    @Test fun `数字表单拒绝非有限值并保留大数`() {
        val field = Field("n", kind = "number", optional = true)
        fun valid(value: String) = invalidAnswers(listOf(field), mapOf("n" to value), emptyMap()).isEmpty()
        for (value in listOf("NaN", "Infinity", "-Infinity", "1e309")) assertFalse(value, valid(value))
        assertTrue(valid(""))
        assertTrue(valid("-2.5"))
        assertEquals(1e20, com.yudatoux.yan.mobile.ui.numberAnswer("1e20").toString().toDouble(), 0.0)
        assertEquals("42", com.yudatoux.yan.mobile.ui.numberAnswer("42").toString())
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
}
