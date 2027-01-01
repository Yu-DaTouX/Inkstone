package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.foundation.horizontalScroll
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.core.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** 手机横过来只剩这么高：审批时先收起输入框，不然「允许」会被挤出屏幕 */
const val SHORT = 480

@Composable
fun AskDock(model: AppModel, list: List<Question>, hasComposer: Boolean = true) {
    val max = LocalConfiguration.current.screenHeightDp.let { it * if (it < SHORT) .74f else .55f }.dp
    val questions = list.filterNot { it.isApproval }
    var selected by remember { mutableStateOf<String?>(null) }
    val current = if (hasComposer) model.activeQuestion else questions.firstOrNull { it.id == selected } ?: questions.firstOrNull()
    val soloForm = list.none { it.isApproval } && !current?.form.isNullOrEmpty()
    val scroll = rememberScrollState()
    LaunchedEffect(current?.id) { scroll.scrollTo(0) }
    Column(Modifier.fillMaxWidth().heightIn(max = max).then(if (soloForm) Modifier else Modifier.verticalScroll(scroll))
        .padding(start = 10.dp, end = 10.dp, top = 12.dp, bottom = 8.dp), Arrangement.spacedBy(8.dp)) {
        if (questions.size > 1) Row(Modifier.horizontalScroll(rememberScrollState())) {
            questions.forEachIndexed { index, q ->
                TextBtn("第 ${index + 1} 题", if (q == current) c.accentText else c.fg2) {
                    if (hasComposer) model.selectQuestion(q.id) else selected = q.id
                }
            }
        }
        list.forEach { q -> key(q.id, q.runId, q.approvalDigest) {
            val state = remember(q.form) { FormState(q.form.orEmpty()) }
            if (q.isApproval || q == current) AskCard(model, q, hasComposer, state, soloForm)
        } }
    }
}

/** 审批标题要从 JSON 里取，取不出来就用电脑给的标题 */
fun approvalOf(q: Question): ApprovalInfo? = if (q.isApproval) runCatching { AppJson.decodeFromString<ApprovalInfo>(q.message) }.getOrNull() else null
fun askTitle(q: Question): String = approvalOf(q)?.headline(q.heading) ?: q.heading

internal fun Question.countdown(seconds: Long): String {
    val action = when (onTimeout.takeIf { isApproval }) {
        "deny" -> "拒绝"
        "review" -> "转审"
        else -> "超时"
    }
    return "%d:%02d 后%s".format(seconds / 60, seconds % 60, action)
}

@Composable
private fun AskCard(model: AppModel, q: Question, hasComposer: Boolean, state: FormState, soloForm: Boolean) {
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    fun run(block: suspend (RemoteClient) -> Unit) {
        if (busy) return
        busy = true; error = ""
        scope.launch { try { model.reply(q, block) } catch (cause: CancellationException) { throw cause } catch (cause: Exception) { error = cause.message ?: "没有提交成功"; busy = false } }
    }
    val left by produceState(0L, q.deadline) {
        while (true) {
            val ms = (q.deadline.toLong() - System.currentTimeMillis()).coerceAtLeast(0)
            value = (ms + 999) / 1000
            if (ms == 0L) break
            delay((ms - 1) % 1000 + 1)
        }
    }
    On(Plane.Lift) { Column(Modifier.fillMaxWidth().lifted(R.pill, c.dark, high = true).clip(R.pill).background(c.surface).solid().padding(16.dp), Arrangement.spacedBy(10.dp)) {
        val form = !q.isApproval && !q.form.isNullOrEmpty() && (!q.sensitive || (q.approvalDigest != null && q.protectedKind != null))
        val body = if (soloForm) Modifier.weight(1f, false).verticalScroll(key(state.index) { rememberScrollState() }) else Modifier
        Column(body, Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Ic(if (q.isApproval) Icons.Shield else Icons.Ask, 17.dp, c.askText)
                Text(if (q.isApproval) "等你确认" else "等你回答", Modifier.weight(1f).padding(start = 8.dp), c.askText, style = T.small, fontWeight = FontWeight.Medium)
                if (left > 0) Note(q.countdown(left))
                if (!q.isApproval && (q.method != "confirm" || q.sensitive)) Box(Modifier.offset(x = 10.dp).height(18.dp).wrapContentHeight(unbounded = true)) {
                    Text("跳过", Modifier.clip(R.ctl).clickable(enabled = !busy, role = Role.Button) { run { it.answer(q, buildJsonObject { put("cancelled", true) }) } }.padding(horizontal = 10.dp, vertical = 8.dp), c.fg2, style = T.small, fontWeight = FontWeight.Medium)
                }
            }
            val info = remember(q.message, q.isApproval) { approvalOf(q) }
            Text(info?.headline(q.heading) ?: q.heading, fontWeight = FontWeight.SemiBold)
            when {
                q.isApproval -> Approval(q, info, busy, ::run)
                form -> {
                    if (q.message.isNotBlank() && q.message != q.heading) Text(q.message, color = c.fg2)
                    Form(state, q, busy)
                }
                else -> Ask(q, busy, hasComposer, ::run)
            }
            if (error.isNotEmpty()) Text(error, color = c.fail, style = T.small)
        }
        if (form) FormActions(state, busy) { json ->
            run { client ->
                if (q.protectedKind == "input") client.protectedAnswer(q) { put("kind", "input"); put("value", json) }
                else client.answer(q, buildJsonObject { put("value", json) })
            }
        }
    } }
}

@Composable
private fun Approval(q: Question, info: ApprovalInfo?, busy: Boolean, run: (suspend (RemoteClient) -> Unit) -> Unit) {
    info?.shownReasons(q.heading)?.let { all -> all.forEach { Text(if (all.size > 1) "• $it" else it, color = c.fg2, style = T.small) } }
    info?.cwd?.let { cwd -> Row(Modifier, Arrangement.spacedBy(6.dp), Alignment.CenterVertically) { Ic(Icons.Folder, 14.dp, c.fg3, "工作目录"); Note(cwd.split('/', '\\').filter { it.isNotEmpty() }.let { if (it.size > 2) "…/" + it.takeLast(2).joinToString("/") else cwd }) } }
    // 内容可能是别人写好等着骗人点「允许」的：原样整段显示，自动换行，不截断
    (if (info == null) q.message else info.detail)?.takeIf { it.isNotBlank() }?.let {
        SelectionContainer { Text(it, Modifier.fillMaxWidth().clip(R.ctl).background(c.muted).padding(12.dp), style = T.mono) }
    }
    val haptic = LocalHapticFeedback.current
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Btn("拒绝", Modifier.weight(1f).heightIn(min = 48.dp), enabled = !busy) { haptic.performHapticFeedback(HapticFeedbackType.Reject); run { it.approve(q, yes = false, wholeSession = false) } }
        AllowBtn(Modifier.weight(1.6f), info?.sessionGrant == true, !busy) { whole -> haptic.performHapticFeedback(HapticFeedbackType.Confirm); run { it.approve(q, yes = true, wholeSession = whole) } }
    }
}

/** 主按钮只放行这一次；放行整个会话收在右边的箭头里，要多点一下才选得到 */
@Composable
private fun AllowBtn(modifier: Modifier, canGrant: Boolean, enabled: Boolean, onAllow: (Boolean) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val tint = c.onPrimary.copy(alpha = if (enabled) 1f else .5f)
    Row(modifier.height(IntrinsicSize.Min).heightIn(min = 48.dp).clip(R.ctl).background(c.primary.copy(alpha = if (enabled) 1f else .5f))) {
        Box(Modifier.weight(1f).fillMaxHeight().clickable(enabled = enabled, role = Role.Button) { onAllow(false) }.padding(horizontal = 8.dp, vertical = 8.dp), Alignment.Center) { Text("允许这一次", color = tint, fontWeight = FontWeight.Medium) }
        if (canGrant) {
            Box(Modifier.width(1.dp).fillMaxHeight().padding(vertical = 10.dp).background(c.onPrimary.copy(alpha = .25f)))
            Box {
                Box(Modifier.width(48.dp).fillMaxHeight().clickable(enabled = enabled, role = Role.DropdownList) { open = true }, Alignment.Center) { Ic(Icons.Down, 16.dp, tint, "更多允许方式") }
                DropdownMenu(open, { open = false }, shape = R.box, containerColor = c.surface) {
                    DropdownMenuItem({ Text("在此会话中允许") }, { open = false; onAllow(true) })
                }
            }
        }
    }
}

@Composable
private fun Ask(q: Question, busy: Boolean, hasComposer: Boolean, run: (suspend (RemoteClient) -> Unit) -> Unit) {
    if (q.message.isNotBlank() && q.message != q.heading) Text(q.message, color = c.fg2)
    when {
        q.sensitive && (q.approvalDigest == null || q.protectedKind == null) -> Note("请在电脑上处理，或更新电脑端后重试。")
        q.protectedKind == "input" -> {
            var value by remember { mutableStateOf("") }
            Input(value, { value = it }, q.placeholder, secret = true)
            Btn("提交", Modifier.fillMaxWidth(), Kind.Primary, !busy && value.isNotEmpty()) { val sent = value; value = ""; run { it.protectedAnswer(q) { put("kind", "input"); put("value", sent) } } }
        }
        q.method == "confirm" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn("取消", Modifier.weight(1f), enabled = !busy) { run { it.answer(q, buildJsonObject { put("confirmed", false) }) } }
            Btn("确认", Modifier.weight(1.4f), Kind.Primary, !busy) { run { it.answer(q, buildJsonObject { put("confirmed", true) }) } }
        }
        else -> {
            q.options.orEmpty().forEachIndexed { i, option ->
                Choice(option, q.optionDescription(i), q.optionDetail(i)?.recommended == true, false, !busy, if (q.protectedKind == null) Mark.One else Mark.None) { run { client -> if (q.protectedKind == "package") client.protectedAnswer(q) { put("kind", "package"); put("index", i); put("confirmed", true) } else client.answer(q, buildJsonObject { put("value", option) }) } }
            }
            if (q.answersInComposer && q.options.isNullOrEmpty()) {
                if (hasComposer) Note("在下方输入框回答") else {
                    var value by remember { mutableStateOf("") }
                    Input(value, { value = it }, q.placeholder)
                    Btn("提交", Modifier.fillMaxWidth(), Kind.Primary, !busy && value.isNotBlank()) { run { it.answer(q, buildJsonObject { put("value", value) }) } }
                }
            }
        }
    }
}

private enum class Mark { None, One, Many }

/** 和电脑端一样：单选是圆圈，多选是方框，都在文字左边 */
@Composable
private fun Tick(mark: Mark, on: Boolean) {
    val shape = if (mark == Mark.One) CircleShape else R.sm
    Box(Modifier.size(18.dp).clip(shape).background(if (on) c.accent else Color.Transparent).border(1.dp, if (on) c.accent else c.fg3, shape), Alignment.Center) {
        if (on && mark == Mark.One) Box(Modifier.size(7.dp).background(c.onAccent, CircleShape)) else if (on) Ic(Icons.Check, 13.dp, c.onAccent)
    }
}

@Composable
private fun Choice(text: String, detail: String?, recommended: Boolean, on: Boolean, enabled: Boolean, mark: Mark, onClick: () -> Unit) {
    val shape = R.ctl
    Row(Modifier.fillMaxWidth().clip(shape).background(c.muted).then(if (on) Modifier.border(1.5.dp, c.accent, shape) else Modifier).clickable(enabled = enabled, onClick = onClick).semantics { if (mark != Mark.None) selected = on }.heightIn(min = 46.dp).padding(14.dp, 10.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        if (mark != Mark.None) Tick(mark, on)
        Column(Modifier.weight(1f)) { Text(text); if (!detail.isNullOrBlank()) Note(detail) }
        if (recommended) Text("推荐", Modifier.clip(R.sm).background(c.askBg).padding(horizontal = 6.dp, vertical = 2.dp), c.askText, style = T.small)
    }
}

@Composable
private fun Input(value: String, onChange: (String) -> Unit, hint: String?, secret: Boolean = false, number: Boolean = false) = OutlinedTextField(
    value, onChange, Modifier.fillMaxWidth(), placeholder = { if (!hint.isNullOrBlank()) Text(hint, color = c.fg3) }, shape = R.ctl,
    visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None, singleLine = secret || number,
    keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else if (number) KeyboardType.Decimal else KeyboardType.Text, autoCorrectEnabled = !secret)
)

// 仅存于本次组合，禁止把受保护回答放进 SavedState。
internal class FormState(val fields: List<Field>) {
    var index by mutableIntStateOf(0)
    val text = mutableStateMapOf<String, String>().apply { fields.forEach { if (it.kind == "range") put(it.name, num(it.min ?: 0.0)) } }
    val picked = mutableStateMapOf<String, List<String>>()
    val plain = mutableStateListOf<String>()
    var missing by mutableStateOf(emptySet<String>())
}

@Composable
private fun Form(state: FormState, q: Question, busy: Boolean) = with(state) {
    if (fields.size > 1) Note("${index + 1} / ${fields.size}")
    val f = fields[index]
    key(f.name) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (f.label != q.message.ifBlank { q.heading }.trim() && f.label != q.heading) Text(f.label + if (f.optional) "（选填）" else "", style = T.small, fontWeight = FontWeight.Medium)
            else if (f.optional) Note("选填")
            val value = text[f.name].orEmpty()
            when (f.kind) {
                "choice", "multi" -> {
                    val now = picked[f.name].orEmpty()
                    f.choices.forEach { (label, detail, recommended) ->
                        val on = label in now
                        Choice(label, detail, recommended, on, !busy, if (f.kind == "multi") Mark.Many else Mark.One) { picked[f.name] = if (f.kind == "multi") (if (on) now - label else now + label) else { text.remove(f.name); listOf(label) }; missing = missing - f.name }
                    }
                    Input(value, {
                        text[f.name] = it
                        if (f.kind == "choice" && it.isNotBlank()) picked.remove(f.name)
                        missing = missing - f.name
                    }, "其他，自己写")
                }
                "range" -> {
                    val min = f.min ?: 0.0; val max = f.max ?: 100.0; val step = f.step?.takeIf { it > 0 } ?: 1.0
                    Text(value, fontWeight = FontWeight.SemiBold)
                    Slider((value.toDoubleOrNull() ?: min).toFloat(), { text[f.name] = num((min + Math.round((it - min) / step) * step).coerceIn(min, max)) }, enabled = !busy, valueRange = min.toFloat()..max.toFloat())
                }
                else -> {
                    val secret = f.kind == "secret" && f.name !in plain
                    Input(value, { text[f.name] = it; missing = missing - f.name }, f.placeholder ?: if (f.kind == "date") "例如 2026-12-23" else null, secret, f.kind == "number")
                    if (f.kind == "secret") Row(verticalAlignment = Alignment.CenterVertically) {
                        Note(if (secret) "不会显示在聊天里" else "会按普通文字提交", Modifier.weight(1f))
                        if (f.detected && secret) TextBtn("这不是密码") { plain += f.name }
                    }
                }
            }
            if (f.name in missing) Text(when (f.kind) { "number" -> "请填写数字"; "date" -> "请填写日期，例如 2026-12-23"; else -> "请填写或选择此项" }, color = c.fail, style = T.small)
        }
    }
}

@Composable
private fun FormActions(state: FormState, busy: Boolean, onSubmit: (String) -> Unit) = with(state) {
    val last = index == fields.lastIndex
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (index > 0) Btn("上一题", Modifier.weight(1f), enabled = !busy) { index-- }
        Btn(if (last) "提交" else "下一题", Modifier.weight(1f), Kind.Primary, !busy) {
            missing = invalidAnswers(if (last) fields else listOf(fields[index]), text, picked)
            when {
                missing.isNotEmpty() -> index = fields.indexOfFirst { it.name in missing }
                !last -> index++
                else -> onSubmit(answers())
            }
        }
    }
}

internal fun FormState.answers() = buildJsonObject {
    fields.forEach { f ->
        val own = text[f.name].orEmpty()
        when (f.kind) {
            "multi" -> putJsonArray(f.name) { picked[f.name].orEmpty().forEach { add(JsonPrimitive(it)) }; if (own.isNotBlank()) add(JsonPrimitive(own.trim())) }
            "date" -> put(f.name, own.trim())
            "choice" -> put(f.name, own.trim().ifEmpty { picked[f.name]?.firstOrNull().orEmpty() })
            "number", "range" -> put(f.name, numberAnswer(own))
            else -> put(f.name, own)
        }
    }
    if (plain.isNotEmpty()) putJsonArray("__plain") { plain.forEach { add(JsonPrimitive(it)) } }
}.toString()

internal fun invalidAnswers(fields: List<Field>, text: Map<String, String>, picked: Map<String, List<String>>): Set<String> =
    fields.filter { f ->
        val own = text[f.name].orEmpty().trim()
        when {
            own.isEmpty() -> !f.optional && picked[f.name].isNullOrEmpty()
            f.kind == "date" -> own.length != 10 || runCatching { java.time.LocalDate.parse(own) }.isFailure
            f.kind == "number" -> own.toDoubleOrNull()?.isFinite() != true
            else -> false
        }
    }.map { it.name }.toSet()

internal fun numberAnswer(own: String) = own.trim().toDoubleOrNull()?.takeIf { it.isFinite() }?.let {
    if (it.toLong().toDouble() == it && it < Long.MAX_VALUE.toDouble()) JsonPrimitive(it.toLong()) else JsonPrimitive(it)
} ?: JsonNull

private fun num(v: Double) = java.math.BigDecimal(v).setScale(6, java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
