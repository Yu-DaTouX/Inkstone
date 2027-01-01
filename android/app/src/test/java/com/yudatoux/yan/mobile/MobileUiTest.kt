package com.yudatoux.yan.mobile

import com.yudatoux.yan.mobile.core.*
import org.junit.Assert.*
import org.junit.Test

class MobileUiTest {
    @Test fun `原文归发件记录 新版按会话保存 回答不落盘`() {
        val pending = Draft("旧", unconfirmed = "old")
        val sending = Draft("旧", sending = true)
        assertEquals(mapOf("pc|1|" to "新", "pc|2|" to "继续"), unsentTexts(mapOf(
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
