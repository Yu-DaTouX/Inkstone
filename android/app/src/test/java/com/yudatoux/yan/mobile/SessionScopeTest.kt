package com.yudatoux.yan.mobile

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.Composition
import androidx.compose.runtime.Recomposer
import com.yudatoux.yan.mobile.core.SearchHit
import com.yudatoux.yan.mobile.ui.SessionSearch
import com.yudatoux.yan.mobile.ui.rememberSessionSearch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class SessionScopeTest {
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
            lateinit var search: SessionSearch
            fun show(client: Any?) {
                composition.setContent { search = rememberSessionSearch(client) }
            }
            val a = Any()
            show(a)
            search.query = "first computer"
            search.hits = listOf(SearchHit("a", "private"))
            show(a)
            assertEquals("first computer", search.query)
            show(Any())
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
