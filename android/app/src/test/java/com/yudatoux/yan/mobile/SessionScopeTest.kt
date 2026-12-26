package com.yudatoux.yan.mobile

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.Composition
import androidx.compose.runtime.Recomposer
import com.yudatoux.yan.mobile.core.SearchHit
import com.yudatoux.yan.mobile.core.SessionItem
import com.yudatoux.yan.mobile.ui.rememberSessionMenu
import com.yudatoux.yan.mobile.ui.SessionSearch
import com.yudatoux.yan.mobile.ui.rememberSessionSearch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class SessionScopeTest {
    @Test fun groupKey() {
        val pinned = com.yudatoux.yan.mobile.ui.sessionGroupKey("已置顶", true)
        val project = com.yudatoux.yan.mobile.ui.sessionGroupKey("已置顶", false)
        assertNotEquals(pinned, project)
    }

    @Test fun searchOwner() = runBlocking {
        val recomposer = Recomposer(coroutineContext)
        val composition = Composition(object : AbstractApplier<Unit>(Unit) {
            override fun insertTopDown(index: Int, instance: Unit) {}
            override fun insertBottomUp(index: Int, instance: Unit) {}
            override fun remove(index: Int, count: Int) {}
            override fun move(from: Int, to: Int, count: Int) {}
            override fun onClear() {}
        }, recomposer)
        try {
            lateinit var menu: androidx.compose.runtime.MutableState<SessionItem?>
            lateinit var search: SessionSearch
            fun show(client: Any?) {
                composition.setContent {
                    search = rememberSessionSearch(client)
                    menu = rememberSessionMenu(client)
                }
            }
            val a = Any()
            show(a)
            search.query = "first computer"
            search.hits = listOf(SearchHit("a", "private"))
            show(a)
            assertEquals("first computer", search.query)
            menu.value = SessionItem("old")
            show(a)
            assertEquals("old", menu.value?.id)
            show(Any())
            assertNull(menu.value)
            assertEquals("", search.query)
            assertNull(search.hits)
            search.query = "second computer"
            search.hits = listOf(SearchHit("b", "private"))
            show(null)
            assertEquals("", search.query)
            assertNull(search.hits)
        } finally {
            composition.dispose()
            recomposer.cancel()
        }
    }
}
