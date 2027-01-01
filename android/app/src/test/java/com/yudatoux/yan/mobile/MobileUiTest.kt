package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import com.yudatoux.yan.mobile.data.SavedDraft
import com.yudatoux.yan.mobile.ui.segmentColumns
import com.yudatoux.yan.mobile.ui.FormState
import com.yudatoux.yan.mobile.ui.answers
import com.yudatoux.yan.mobile.ui.countdown
import com.yudatoux.yan.mobile.ui.shortPhone
import org.junit.Assert.*
import org.junit.Test

class MobileUiTest {
    @Test fun subagentPagesKeepPrefixAndStopAtTerminalStatus() = kotlinx.coroutines.runBlocking {
        var done = false
        val reader = com.yudatoux.yan.mobile.ui.SubagentReader("starting") { before ->
            if (before == "a") HistoryPage(messages = listOf(Message("task", "user", "检查")))
            else HistoryPage(messages = listOf(Message("a", "assistant", if (done) "完成" else "检查中", thinking = "核对")), hasMore = true, nextBefore = "a", status = if (done) "done" else "running")
        }
        assertTrue(reader.read() && reader.running)
        assertTrue(reader.loadEarlier())
        done = true
        assertTrue(reader.read())
        assertFalse(reader.running || reader.page.hasMore)
        assertEquals(listOf("检查", "完成"), reader.page.messages.map { it.text })
        assertEquals("核对", reader.page.messages.last().thinking)
    }

    @Test fun oldDesktopDoesNotLoop() = kotlinx.coroutines.runBlocking {
        var requests = 0
        val reader = com.yudatoux.yan.mobile.ui.SubagentReader("running") {
            requests++
            throw RemoteException(404, "旧版", "version_mismatch")
        }
        repeat(3) { assertFalse(reader.read()) }
        assertEquals(1, requests)
        assertEquals("电脑端版本较旧，更新后可查看", reader.error)
    }

    @Test fun `横向矮手机收紧 平板内屏和半折不变`() {
        assertTrue(shortPhone(800, 360, 360, false))
        assertFalse(shortPhone(360, 800, 360, false))
        assertFalse(shortPhone(823, 707, 707, false))
        assertFalse(shortPhone(900, 400, 640, false))
        assertFalse(shortPhone(800, 360, 360, true))
    }

    @Test fun `只有审批且主机指明策略才说拒绝或转审`() {
        val q = AppJson.decodeFromString<Question>("""{"id":"a","sensitive":true,"method":"confirm","onTimeout":"deny"}""")
        assertEquals("8:43 后拒绝", q.countdown(523))
        assertEquals("8:43 后转审", q.copy(onTimeout = "review").countdown(523))
        for (other in listOf(q.copy(onTimeout = null), q.copy(onTimeout = "other"), q.copy(sensitive = false))) {
            assertEquals("8:43 后超时", other.countdown(523))
        }
    }

    @Test fun `不默认选中推荐项 切题仍按字段提交`() {
        val q = AppJson.decodeFromString<Question>("""{"id":"q","form":[{"name":"a","kind":"choice","options":[{"label":"甲","recommended":true}]},{"name":"b"}]}""")
        val state = FormState(q.form!!)
        assertTrue(state.picked.isEmpty())
        state.picked["a"] = listOf("甲")
        state.index = 1
        state.text["b"] = "备注"
        assertEquals("""{"a":"甲","b":"备注"}""", state.answers())
    }

    @Test fun `纯图和图文重启时只留缺图标记，拒发不覆盖新版`() {
        val image = ImageInput("image/png", "bytes")
        val next = Draft("新版")
        val sent = SendIntent("1", "原文", "digest", null, null, "old", 0L)
        assertEquals(next, next.rejected(sent))
        assertEquals(Draft("原文", needsImage = true), Draft().rejected(sent))
        assertFalse(Draft("原文", listOf(image), unconfirmed = "old").rejected(sent).needsImage)
        val cached = unsentDrafts(mapOf("pc|1|" to Draft(images = listOf(image)), "pc|2|" to Draft("原文", listOf(image))))
        assertEquals(mapOf("pc|1|" to SavedDraft("", true), "pc|2|" to SavedDraft("原文", true)), cached)
        assertFalse(AppJson.encodeToString(cached).contains("bytes"))
        assertFalse(Draft("原文", needsImage = true).sendable(false, false))
    }

    @Test fun `文字和纯图都要等模型和图片就绪`() {
        listOf(Draft("文字"), Draft(images = listOf(ImageInput("image/png", "bytes")))).forEach {
            assertTrue(it.sendable(false, false))
            assertFalse(it.sendable(true, false))
            assertFalse(it.sendable(false, true))
            assertFalse(it.copy(sending = true).sendable(false, false))
        }
    }

    @Test fun `只有当前普通问题接收回答 审批和表单不占用普通草稿`() {
        val approval = Question("a", method = "confirm", sensitive = true)
        val form = Question("f", form = listOf(Field("note")))
        val input = Question("q")
        val list = listOf(approval, form, input)
        assertEquals(form, list.activeQuestion(null))
        assertFalse(form.answersInComposer)
        assertEquals(input, list.activeQuestion("q"))
        assertEquals(form, list.activeQuestion("gone"))
        assertNull(listOf(approval).activeQuestion("a"))
    }

    @Test fun `推荐标记严格按标签匹配 字符串选项不默认推荐`() {
        val q = AppJson.decodeFromString<Question>("""{"id":"a","options":["甲","乙"],"optionDetails":[{"label":"甲","recommended":true},{"label":"丙","recommended":true}],"form":[{"name":"f","options":["甲",{"label":"乙","recommended":true}]}]}""")
        assertTrue(q.optionDetail(0)!!.recommended)
        assertNull(q.optionDetail(1))
        assertEquals(listOf(false, true), q.form!!.single().choices.map { it.recommended })
    }

    @Test fun `分段按最宽项排成三加二或二加二`() {
        assertEquals(5, segmentColumns(5, 320, 64))
        assertEquals(3, segmentColumns(5, 320, 72))
        assertEquals(2, segmentColumns(4, 320, 96))
        assertEquals(1, segmentColumns(4, 80, 96))
    }

    @Test fun `原文归发件记录 新版按会话保存 回答不落盘`() {
        val pending = Draft("旧", unconfirmed = "old")
        val sending = Draft("旧", sending = true)
        assertEquals(mapOf("pc|1|" to SavedDraft("新"), "pc|2|" to SavedDraft("继续")), unsentDrafts(mapOf(
            "pc|1|" to pending.copy(text = "新"), "pc|2|" to sending.copy(text = "继续"),
            "pc|3|" to pending, "pc|4|" to sending, "pc|1|q" to pending.copy(text = "回答")
        )))
    }

    @Test fun `目录名与项目标识相同也不能混组`() {
        val groups = homeGroups(listOf(SessionItem("a", cwdName = "临时"), SessionItem("b", projectId = "cwd:临时")),
            true, { "临时" }, { Mark.None })
        assertEquals(2, groups.map { it.key }.distinct().size)
        assertNull(groups.first().projectId)
        assertEquals("cwd:临时", groups.last().projectId)
    }

    @Test fun `发送完成和失败只结算原文 不会清空后来写的字`() {
        val old = Draft("已发", sending = true)
        assertEquals(Draft(), old.afterSend(true, old))
        val next = old.edit("又写的字")
        assertEquals(Draft("又写的字"), next.afterSend(true, old))
        assertEquals(Draft("又写的字"), next.afterSend(false, old))
        assertEquals(Draft("第三版"), Draft("已发", unconfirmed = "old").edit("第三版"))
    }
}
