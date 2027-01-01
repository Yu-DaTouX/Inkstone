package com.yudatoux.yan.mobile.data

import com.yudatoux.yan.mobile.core.*
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable

@Serializable internal data class SavedDraft(val text: String, val needsImage: Boolean = false)
@Serializable data class ReadingPoint(val key: String, val offset: Int)
@Serializable internal data class Directory(val sessions: List<SessionItem>, val projects: List<Project>)
internal data class Reading(val messages: List<Message>, val point: ReadingPoint?)

internal class ReadingCache(private val store: Store) {
    private suspend fun <T> access(owner: String, block: Store.Local.() -> T): T? = try {
        store.local(owner, block)
    } catch (e: CancellationException) { throw e } catch (_: Exception) { null }

    suspend fun directory(owner: String) = access(owner) {
        val index = read("index", "")?.let { AppJson.decodeFromString<Directory>(it) }
        index to read("active", "")
    }

    suspend fun saveIndex(owner: String, sessions: List<SessionItem>, projects: List<Project>) = access(owner) {
        write("index", "", AppJson.encodeToString(Directory(sessions.take(200), projects.take(200))), 1)
    }

    suspend fun quota(owner: String) = access(owner) { read("quota", "")?.let { AppJson.decodeFromString<Quota>(it) } }
    suspend fun saveQuota(owner: String, quota: Quota) = access(owner) { write("quota", "", AppJson.encodeToString(quota), 1) }

    suspend fun load(owner: String, sid: String) = access(owner) {
        write("active", "", sid, 1)
        Reading(read("page", sid)?.let { AppJson.decodeFromString<List<Message>>(it) }.orEmpty(),
            read("point", sid)?.let { AppJson.decodeFromString<ReadingPoint>(it) })
    }

    suspend fun remember(owner: String, sid: String, point: ReadingPoint?) = access(owner) {
        if (point == null) remove("point", sid) else write("point", sid, AppJson.encodeToString(point), 40)
    }

    suspend fun save(owner: String, sid: String, messages: List<Message>) = access(owner) {
        // 不缓存运行状态、审批或队列，也不保留超大工具输出。
        val text = AppJson.encodeToString(messages.takeLast(150))
        if (text.toByteArray().size <= 1024 * 1024) write("page", sid, text, 12) else remove("page", sid)
    }

    suspend fun draft(owner: String, sid: String) = access(owner) {
        // 老版存的是任意纯文本，不能把碰巧是 JSON 的用户消息当作元数据。
        read("draft2", sid)?.let { AppJson.decodeFromString<SavedDraft>(it) }
            ?: read("draft", sid)?.let { SavedDraft(it) }
    }

    suspend fun saveDraft(owner: String, sid: String, draft: SavedDraft?) = access(owner) {
        if (draft == null) remove("draft2", sid) else write("draft2", sid, AppJson.encodeToString(draft), 100)
        remove("draft", sid)
    }

    suspend fun delete(owner: String, sid: String) = access(owner) {
        remove("page", sid); remove("point", sid); remove("draft", sid); remove("draft2", sid)
        if (read("active", "") == sid) remove("active", "")
        remove("index", "")
    }
}
