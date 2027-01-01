package com.yudatoux.yan.mobile.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** 电脑端可能比手机新：不认识的字段跳过，类型不符的可空字段取默认值 */
val AppJson = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false; isLenient = true }

// 时间和耗时在电脑端是 JS number，可能带小数，一律用 Double 接

@Serializable
data class Connection(
    val id: String,
    val relay: RelayConfig,
    val token: String,
    val deviceId: String,
    val computerName: String,
    val deviceName: String = "",
    val fingerprint: String? = null,
    val pairedAt: Double = 0.0
)

data class Pairing(val config: RelayConfig, val relayCode: String, val code: String, val computerName: String, val fingerprint: String)

@Serializable data class Model(
    val id: String, val provider: String, val name: String = "", val input: List<String>? = null,
    val contextWindow: Double? = null, val reasoning: Boolean = false, val ultrafastSupported: Boolean = false, val draftSpeed: Speed? = null, val draftThinking: Thinking? = null
) { val key get() = "$provider/$id"; val label get() = name.ifBlank { id } }
@Serializable data class ModelRef(val provider: String, val id: String)
@Serializable data class Thinking(val level: String = "", val levels: List<String> = emptyList())

private val LEVELS = listOf("off", "minimal", "low", "medium", "high", "xhigh", "max")

/** 和电脑端 clampThinkingLevel 同一规则：模型没有这一档时先往高处找，再往低处找 */
fun clampLevel(level: String, levels: List<String>): String {
    if (levels.isEmpty() || level in levels) return level
    val at = LEVELS.indexOf(level)
    if (at < 0) return levels.first()
    return LEVELS.drop(at).firstOrNull { it in levels } ?: LEVELS.take(at).lastOrNull { it in levels } ?: levels.first()
}

@Serializable data class Speed(val value: String = "standard", val ultrafastSupported: Boolean = false)
@Serializable data class AccountBadge(val text: String = "")
@Serializable data class ModelsInfo(
    val models: List<Model> = emptyList(), val current: Model? = null, val thinking: Thinking? = null, val pending: Boolean = false,
    val speed: Speed? = null, val favorites: List<ModelRef> = emptyList(), val providerOrder: List<String> = emptyList(),
    val accountBadges: Map<String, AccountBadge> = emptyMap()
)

@Serializable data class QuotaResume(val armedAt: Long, val resetAt: Long? = null)
@Serializable data class SessionItem(
    val id: String, val title: String? = null, val cwdName: String? = null, val projectId: String? = null,
    val lastActivityAt: Double? = null, val updatedAt: Double = 0.0, val pinned: Boolean = false, val archivedAt: Double? = null, val lastReply: Reply? = null,
    val quotaResume: QuotaResume? = null
) { val at get() = lastActivityAt?.takeIf { it > 0 } ?: updatedAt; val label get() = title?.ifBlank { null } ?: "未命名会话" }
@Serializable data class Reply(val text: String = "")
@Serializable data class Project(val id: String, val name: String = "")
@Serializable data class Retry(val attempt: Int = 0, val maxAttempts: Int = 0)
@Serializable data class Runner(
    val taskId: String? = null, val runId: String = "", val sessionId: String? = null, val running: Boolean = false, val waiting: Boolean = false,
    val compacting: Boolean = false, val retry: Retry? = null, val failed: Boolean = false, val conn: String? = null
) {
    val exited get() = failed || conn == "exited" || conn == "error"
    val busy get() = !exited && (running || compacting || retry != null)
    val phase get() = if (exited) null else if (compacting) "正在压缩上下文…" else retry?.let { "重试 ${it.attempt}/${it.maxAttempts}" }
}
@Serializable data class AgentInfo(val activeSessionId: String? = null, val runners: List<Runner> = emptyList())
@Serializable data class Snapshot(
    val agent: AgentInfo? = null, val sessions: List<SessionItem> = emptyList(), val projects: List<Project> = emptyList(), val questions: List<Question>? = null,
    /** 旧电脑端不带这个字段，这时不显示未读，免得点亮了消不掉 */
    val unreadSessions: List<String>? = null
)

@Serializable data class ToolCall(
    val id: String, val name: String = "", val args: JsonElement? = null, val summary: String? = null, val output: String? = null,
    val status: String? = null, val denied: Boolean = false, val cancelled: Boolean = false,
    val startedAt: Double? = null, val endedAt: Double? = null, val imageIndexes: List<Int>? = null, val images: List<ImageRef>? = null
) {
    fun arg(vararg keys: String): String {
        val obj = args as? JsonObject ?: return ""
        return keys.firstNotNullOfOrNull { (obj[it] as? JsonPrimitive)?.takeIf { v -> v.isString }?.contentOrNull?.trim()?.ifEmpty { null } }.orEmpty()
    }
    val state get() = when {
        cancelled -> "cancelled"; denied -> "denied"; status == "running" || status == "pending" -> "running"; status == "error" -> "error"; else -> "ok"
    }
}
@Serializable data class ImageRef(val mimeType: String? = null, val index: Int? = null)
@Serializable data class Qa(val question: String = "", val answer: String? = null)
@Serializable data class BashInfo(val command: String = "", val exitCode: Int? = null, val cancelled: Boolean = false)
@Serializable data class Artifact(val id: String, val filename: String = "", val mediaType: String = "", val kind: String = "", val previewable: Boolean = true, val unavailable: Boolean = false)
@Serializable data class Message(
    val id: String, val role: String = "", val text: String? = null, val thinking: String? = null, val model: String? = null, val provider: String? = null,
    val clientId: String? = null, val entryId: String? = null,
    val timestamp: Double? = null, val elapsedMs: Double? = null, val isError: Boolean = false, val error: String? = null, val errorMessage: String? = null,
    val toolCalls: List<ToolCall>? = null, val images: List<ImageRef>? = null, val artifacts: List<Artifact>? = null, val qa: List<Qa>? = null, val bash: BashInfo? = null, val hostNotice: Boolean = false
) { val failure get() = error ?: if (isError) errorMessage else null }

@Serializable data class SessionState(
    val sessionName: String? = null, val model: Model? = null, val thinkingLevel: String? = null, val availableThinkingLevels: List<String>? = null,
    val isStreaming: Boolean = false, val isAgentRunning: Boolean = false, val isCompacting: Boolean = false, val pendingModelChange: JsonElement? = null, val cwdName: String? = null
)
@Serializable data class QueueItem(val id: String, val text: String = "", val digest: String? = null, val images: Int = 0) {
    val label get() = if (images > 0) "图片 × $images  $text".trimEnd() else text
}
@Serializable data class QueueItems(val steering: List<QueueItem> = emptyList(), val followUp: List<QueueItem> = emptyList())
@Serializable data class Queue(
    val steering: List<String> = emptyList(), val followUp: List<String> = emptyList(),
    val items: QueueItems? = if (steering.isEmpty() && followUp.isEmpty()) null else
        QueueItems(steering.map { QueueItem("", it) }, followUp.map { QueueItem("", it) })
)
@Serializable data class Todo(val text: String = "", val done: Boolean = false, val status: String? = null) { val state get() = status ?: if (done) "done" else "pending" }
/** stale：清单是更早某一轮留下的，和眼下的任务无关 */
@Serializable data class Plan(val todos: List<Todo> = emptyList(), val stale: Boolean = false)
@Serializable data class HistoryPage(
    val messages: List<Message> = emptyList(), val messageSeq: Long? = null, val state: SessionState? = null, val queue: Queue? = null,
    val hasMore: Boolean = false, val nextBefore: String? = null, val unreadRunIds: List<String> = emptyList(), val plan: Plan? = null,
    val suggestion: String? = null, val suggestionInk: String? = null, val liveOnly: Boolean = false, val status: String? = null
)

@Serializable data class Field(
    val name: String, val label: String = "", val kind: String = "text", val options: List<JsonElement> = emptyList(), val min: Double? = null, val max: Double? = null,
    val step: Double? = null, val placeholder: String? = null, val optional: Boolean = false, val detected: Boolean = false
) {
    val choices: List<OptionDetail> get() = options.mapNotNull {
        when (it) {
            is JsonPrimitive -> it.contentOrNull?.let { label -> OptionDetail(label) }
            is JsonObject -> it.str("label")?.let { label -> OptionDetail(label, it.str("description"), it["recommended"] == JsonPrimitive(true)) }
            else -> null
        }
    }
}
@Serializable data class OptionDetail(val label: String, val description: String? = null, val recommended: Boolean = false)
@Serializable data class Question(
    val id: String, val sessionId: String? = null, val runId: String = "", val method: String = "input", val title: String = "", val message: String = "",
    val options: List<String>? = null, val optionDetails: List<OptionDetail>? = null, val form: List<Field>? = null, val placeholder: String? = null, val sensitive: Boolean = false,
    val approvalDigest: String? = null, val protectedKind: String? = null, val deadline: Double = 0.0, val silent: Boolean = false, val onTimeout: String? = null
) {
    fun optionDetail(index: Int) = optionDetails?.getOrNull(index)?.takeIf { it.label == options?.getOrNull(index) }
    fun optionDescription(index: Int) = optionDetail(index)?.description
    val isApproval get() = sensitive && method == "confirm"
    /** 和电脑端一致：没给标题时，一行的说明或唯一一项的问题就是标题。审批的 message 是 JSON，不能拿来当标题 */
    val heading get() = title.ifBlank { if (isApproval) "确认操作" else message.takeIf { it.isNotBlank() && '\n' !in it } ?: form?.singleOrNull()?.label ?: "Agent 提问" }
    /** 选择题、填空题可以直接在主输入框里自由回答，确认题和表单题不行 */
    val answersInComposer get() = !sensitive && protectedKind == null && form.isNullOrEmpty() && method != "confirm"
}
/** 放在文件级：@Serializable 类的 companion 不能是 private，别的文件解析时会报 IllegalAccessError */
private const val OUTSIDE = "写入项目之外的路径："
@Serializable data class ApprovalInfo(val kind: String? = null, val detail: String? = null, val reasons: List<String> = emptyList(), val cwd: String? = null, val sessionGrant: Boolean = false) {
    /** 和电脑端 approvalCardText 一致：标题取自第一条理由，正文不再写一遍 */
    fun headline(title: String) = (if (kind == "danger") reasons.firstOrNull()?.trim().orEmpty().ifEmpty { title } else title).let { full ->
        if (full.startsWith(OUTSIDE) && full in reasons && full !in unlisted) OUTSIDE.dropLast(1) else if (full.length > 80) full.take(79) + "…" else full
    }
    fun shownReasons(title: String) = headline(title).let { head -> unlisted.filter { it.trim() != head } }
    /** 项目外写入的路径已是详情第一行时不再重复。后面是文件内容，不参与比对 */
    private val unlisted get() = detail.orEmpty().substringBefore('\n').slashes().let { shown ->
        reasons.filter { shown.isEmpty() || !it.startsWith(OUTSIDE) || it.endsWith("（删除）") || it.removePrefix(OUTSIDE).slashes() != shown }
    }
    private fun String.slashes() = trim().replace('\\', '/')
}
@Serializable data class Questions(val questions: List<Question> = emptyList())

@Serializable data class ContextUse(val percent: Double? = null, val tokens: Double? = null, val window: Double = 0.0)
@Serializable data class Stats(val tokens: Double = 0.0, val cost: Double = 0.0, val toolCalls: Int = 0, val messages: Int = 0, val context: ContextUse? = null)
@Serializable data class ChangedFile(val path: String, val status: String = "", val added: Int = 0, val removed: Int = 0)
@Serializable data class Changes(val branch: String? = null, val added: Int = 0, val removed: Int = 0, val total: Int = 0, val files: List<ChangedFile> = emptyList(), val truncated: Boolean = false)
@Serializable data class DiffFile(val path: String, val status: String = "", val added: Int = 0, val removed: Int = 0, val patch: String? = null, val omitted: String? = null)
@Serializable data class SessionDiff(val branch: String? = null, val added: Int = 0, val removed: Int = 0, val total: Int = 0, val files: List<DiffFile> = emptyList(), val truncated: Boolean = false)
@Serializable data class Insight(val stats: Stats? = null, val changes: Changes? = null)
@Serializable data class Diff(val files: Int = 0, val additions: Int = 0, val deletions: Int = 0)
@Serializable data class Subagent(
    val id: String, val title: String? = null, val task: String? = null, val status: String = "", val review: String? = null, val diff: Diff? = null,
    val latestActivity: String? = null, val summary: String? = null, val error: String? = null,
    val canMerge: Boolean = false, val canDiscard: Boolean = false
)
@Serializable data class Subagents(val runs: List<Subagent> = emptyList())
@Serializable data class Patch(val patch: String = "", val truncated: Boolean = false)
@Serializable data class Job(val id: String, val command: String = "", val state: String = "", val live: Boolean = false) {
    val canStop get() = live && (state == "running" || state == "timeout")
}
@Serializable data class Jobs(val jobs: List<Job> = emptyList())
@Serializable data class WorkflowProgress(val total: Int = 0, val done: Int = 0)
@Serializable data class Workflow(
    val id: String, val name: String = "", val status: String = "", val progress: WorkflowProgress = WorkflowProgress(),
    val canPause: Boolean = false, val canResume: Boolean = false, val canStop: Boolean = false
)
@Serializable data class Workflows(val workflows: List<Workflow> = emptyList())
@Serializable data class Branch(val name: String, val current: Boolean = false, val busy: Boolean = false)
@Serializable data class Branches(val repo: Boolean = true, val current: String? = null, val branches: List<Branch> = emptyList())
@Serializable data class QuotaWindow(val label: String = "", val used: Double = 0.0, val total: Double = 0.0, val resetAt: Double? = null, val exceeded: Boolean = false) {
    val percent get() = if (total > 0) (used / total * 100).toInt().coerceIn(0, 100) else 0
}
@Serializable data class Balance(val label: String = "", val amount: Double? = null, val currency: String = "")
@Serializable data class QuotaCard(val key: String, val title: String = "", val active: Boolean = false, val status: String = "ok", val windows: List<QuotaWindow> = emptyList(), val balance: Balance? = null, val error: String? = null)
@Serializable data class Quota(val cards: List<QuotaCard> = emptyList(), val checkedAt: Double = 0.0)
@Serializable data class Usage(val sessions: Int = 0, val messages: Int = 0, val tokens: Double = 0.0, val cost: Double = 0.0)
@Serializable data class SearchHit(val sessionId: String, val snippet: String = "")
@Serializable data class SearchResult(val hits: List<SearchHit> = emptyList())
@Serializable data class NewSession(val sessionId: String? = null)
@Serializable data class NamedThing(val name: String = "")
@Serializable data class PairResult(val deviceId: String, val token: String, val computer: NamedThing? = null, val device: NamedThing? = null)
@Serializable data class ImageInput(val mimeType: String, val data: String)

@Serializable data class Envelope(val seq: Long = 0, val channel: String = "", val payload: JsonElement? = null, val runtime: JsonElement? = null) {
    val body get() = payload as? JsonObject
    val silent get() = body?.get("silent") == JsonPrimitive(true)
    val owner get() = (runtime as? JsonObject)?.str("sessionId")?.ifEmpty { null }
    val sessionId get() = owner ?: body?.str("sessionId")?.ifEmpty { null }
}
