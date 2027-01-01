package com.yudatoux.yan.mobile.core

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

enum class Mark { Ask, Running, Unread, None }

/** project 表示可折叠；目录兜底组没有新建目标。 */
data class HomeGroup(val key: String, val title: String, val items: List<SessionItem>, val project: Boolean = false, val projectId: String? = null)

/** 每个会话只出现一次：等你处理的永远最前，其次是置顶，再按状态或项目分 */
fun homeGroups(
    sessions: List<SessionItem>, byProject: Boolean, projectName: (SessionItem) -> String, mark: (SessionItem) -> Mark,
    today: LocalDate = LocalDate.now(), zone: ZoneId = ZoneId.systemDefault()
): List<HomeGroup> {
    val marks = sessions.associate { it.id to mark(it) }
    val sorted = sessions.sortedByDescending { it.at }
    val (ask, calm) = sorted.partition { marks[it.id] == Mark.Ask }
    val (pinned, rest) = calm.partition { it.pinned }
    val head = listOf(HomeGroup("ask", "等你处理", ask), HomeGroup("pinned", "已置顶", pinned))
    val body = if (byProject) rest.groupBy { it.projectId?.let { id -> "p:$id" } ?: "cwd:${it.cwdName.orEmpty()}" }.map { (key, items) ->
        val first = items.first()
        HomeGroup(key, projectName(first).ifEmpty { "其他" }, items, project = true, projectId = first.projectId)
    }
    else {
        val idle = rest.filter { marks[it.id] == Mark.None }.groupBy { bucket(it.at, today, zone) }
        listOf(HomeGroup("running", "运行中", rest.filter { marks[it.id] == Mark.Running }), HomeGroup("unread", "未读", rest.filter { marks[it.id] == Mark.Unread })) +
            listOf("今天", "昨天", "最近 7 天", "更早").map { HomeGroup("d:$it", it, idle[it].orEmpty()) }
    }
    return (head + body).filter { it.items.isNotEmpty() }
}

private fun bucket(at: Double, today: LocalDate, zone: ZoneId): String {
    val days = ChronoUnit.DAYS.between(Instant.ofEpochMilli(at.toLong()).atZone(zone).toLocalDate(), today)
    return when { days <= 0 -> "今天"; days == 1L -> "昨天"; days < 7 -> "最近 7 天"; else -> "更早" }
}

private enum class Verb { Read, Write, Run, Find, Web, Other }
private fun verb(name: String) = when (name.lowercase()) {
    "read", "view_file", "read_file" -> Verb.Read
    "write", "edit", "multiedit", "write_file", "write_to_file", "replace_file_content", "apply_patch" -> Verb.Write
    "bash", "shell", "run_command" -> Verb.Run
    "grep", "search", "find", "glob", "ls", "grep_search", "list_dir" -> Verb.Find
    "web_search", "web_fetch" -> Verb.Web
    else -> Verb.Other
}

/** 一段过程收成一句，例如「读取 2 个文件，运行 1 条命令」。同一个文件读改多次只算一个 */
fun workSummary(calls: List<ToolCall>): String = calls.groupBy { verb(it.name) }.map { (verb, list) ->
    val files = list.map { call -> call.arg("path", "file_path", "AbsolutePath", "TargetFile").ifEmpty { call.id } }.distinct().size
    when (verb) {
        Verb.Read -> "读取 $files 个文件"
        Verb.Write -> "修改 $files 个文件"
        Verb.Run -> "运行 ${list.size} 条命令"
        Verb.Find -> "查找 ${list.size} 次"
        Verb.Web -> "上网查 ${list.size} 次"
        Verb.Other -> "其他 ${list.size} 步"
    }
}.joinToString("，")
