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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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

@Composable
fun AskDock(model: AppModel) {
    val list = model.here
    if (list.isEmpty()) return
    val max = (LocalConfiguration.current.screenHeightDp * .55f).dp
    Column(Modifier.fillMaxWidth().heightIn(max = max).padding(horizontal = 12.dp).padding(bottom = 8.dp).verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
        list.forEach { q -> key(q.id, q.runId, q.approvalDigest) { AskCard(model, q) } }
    }
}

@Composable
private fun AskCard(model: AppModel, q: Question) {
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    fun run(block: suspend (RemoteClient) -> Unit) {
        if (busy) return
        busy = true; error = ""
        scope.launch { try { model.reply(q, block) } catch (cause: CancellationException) { throw cause } catch (cause: Exception) { error = cause.message ?: "没有提交成功"; busy = false } }
    }
    val left by produceState(0L, q.deadline) { while (q.deadline > 0) { value = ((q.deadline - System.currentTimeMillis()) / 1000).toLong().coerceAtLeast(0); delay(1000) } }
    val shape = R.box
    Column(Modifier.fillMaxWidth().clip(shape).background(c.surface).border(1.dp, c.ask.copy(alpha = .6f), shape).padding(16.dp), Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Ic(if (q.isApproval) Icons.Shield else Icons.Ask, 17.dp, c.askText)
            Text(if (q.isApproval) "等你确认" else "等你回答", Modifier.weight(1f).padding(start = 8.dp), c.askText, style = T.small, fontWeight = FontWeight.Medium)
            if (left > 0) Note("%d:%02d 后超时".format(left / 60, left % 60))
            if (!q.isApproval && (q.method != "confirm" || q.sensitive)) Text("跳过", Modifier.offset(x = 8.dp).clip(R.sm).clickable(enabled = !busy, role = Role.Button) { run { it.answer(q, buildJsonObject { put("cancelled", true) }) } }.padding(horizontal = 8.dp), c.fg2, style = T.small, fontWeight = FontWeight.Medium)
        }
        val info = remember(q.message, q.isApproval) { if (q.isApproval) runCatching { AppJson.decodeFromString<ApprovalInfo>(q.message) }.getOrNull() else null }
        Text(info?.headline(q.heading) ?: q.heading, fontWeight = FontWeight.SemiBold)
        if (q.isApproval) Approval(q, info, busy, ::run) else Ask(q, busy, ::run)
        if (error.isNotEmpty()) Text(error, color = c.fail, style = T.small)
    }
}

@Composable
private fun Approval(q: Question, info: ApprovalInfo?, busy: Boolean, run: (suspend (RemoteClient) -> Unit) -> Unit) {
    info?.shownReasons(q.heading)?.forEach { Text("• $it", color = c.fg2, style = T.small) }
    info?.cwd?.let { cwd -> Row(Modifier, Arrangement.spacedBy(6.dp), Alignment.CenterVertically) { Ic(Icons.Folder, 14.dp, c.fg3, "工作目录"); Note(cwd.split('/', '\\').filter { it.isNotEmpty() }.let { if (it.size > 2) "…/" + it.takeLast(2).joinToString("/") else cwd }) } }
    // 内容可能是别人写好等着骗人点「允许」的：原样整段显示，自动换行，不截断
    (if (info == null) q.message else info.detail)?.takeIf { it.isNotBlank() }?.let {
        SelectionContainer { Text(it, Modifier.fillMaxWidth().clip(R.ctl).background(c.muted).padding(12.dp), style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 19.sp)) }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Btn("拒绝", Modifier.weight(1f), enabled = !busy) { run { it.approve(q, yes = false, wholeSession = false) } }
        Btn("允许这一次", Modifier.weight(1.4f), Kind.Primary, !busy) { run { it.approve(q, yes = true, wholeSession = false) } }
    }
    if (info?.sessionGrant == true) Btn("在此会话中允许", Modifier.fillMaxWidth(), enabled = !busy) { run { it.approve(q, yes = true, wholeSession = true) } }
}

@Composable
private fun Ask(q: Question, busy: Boolean, run: (suspend (RemoteClient) -> Unit) -> Unit) {
    if (q.message.isNotBlank() && q.message != q.heading) Text(q.message, color = c.fg2)
    when {
        q.sensitive && (q.approvalDigest == null || q.protectedKind == null) -> Note("请在电脑上处理，或更新电脑端后重试。")
        !q.form.isNullOrEmpty() -> Form(q, busy) { json -> run { client -> if (q.protectedKind == "input") client.protectedAnswer(q) { put("kind", "input"); put("value", json) } else client.answer(q, buildJsonObject { put("value", json) }) } }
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
                Choice(option, null, false, !busy, if (q.protectedKind == null) Mark.One else Mark.None) { run { client -> if (q.protectedKind == "package") client.protectedAnswer(q) { put("kind", "package"); put("index", i); put("confirmed", true) } else client.answer(q, buildJsonObject { put("value", option) }) } }
            }
            if (q.answersInComposer) Note(if (q.options.isNullOrEmpty()) "在下方输入框回答" else "都不合适就在下方输入框写")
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
private fun Choice(text: String, detail: String?, on: Boolean, enabled: Boolean, mark: Mark, onClick: () -> Unit) {
    val shape = R.ctl
    Row(Modifier.fillMaxWidth().clip(shape).background(if (on) c.muted else Color.Transparent).border(1.dp, if (on) c.accent else c.line2, shape).clickable(enabled = enabled, onClick = onClick).heightIn(min = 46.dp).padding(14.dp, 10.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        if (mark != Mark.None) Tick(mark, on)
        Column(Modifier.weight(1f)) { Text(text); if (!detail.isNullOrBlank()) Note(detail) }
    }
}

@Composable
private fun Input(value: String, onChange: (String) -> Unit, hint: String?, secret: Boolean = false, number: Boolean = false) = OutlinedTextField(
    value, onChange, Modifier.fillMaxWidth(), placeholder = { if (!hint.isNullOrBlank()) Text(hint, color = c.fg3) }, shape = R.ctl,
    visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None, singleLine = secret || number,
    keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else if (number) KeyboardType.Decimal else KeyboardType.Text, autoCorrectEnabled = !secret)
)

@Composable
private fun Form(q: Question, busy: Boolean, onSubmit: (String) -> Unit) {
    val fields = q.form.orEmpty()
    val text = remember { mutableStateMapOf<String, String>().apply { fields.forEach { if (it.kind == "range") put(it.name, num(it.min ?: 0.0)) } } }
    val picked = remember { mutableStateMapOf<String, List<String>>() }
    val plain = remember { mutableStateListOf<String>() }
    var missing by remember { mutableStateOf(emptySet<String>()) }
    fields.forEach { f ->
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (f.label != q.message.ifBlank { q.heading }.trim() && f.label != q.heading) Text(f.label + if (f.optional) "（选填）" else "", style = T.small, fontWeight = FontWeight.Medium)
            else if (f.optional) Note("选填")
            val value = text[f.name].orEmpty()
            when (f.kind) {
                "choice", "multi" -> {
                    val now = picked[f.name].orEmpty()
                    f.choices.forEach { (label, detail) ->
                        val on = label in now
                        Choice(label, detail, on, !busy, if (f.kind == "multi") Mark.Many else Mark.One) { picked[f.name] = if (f.kind == "multi") (if (on) now - label else now + label) else { text.remove(f.name); listOf(label) }; missing = missing - f.name }
                    }
                    Input(value, { text[f.name] = it; missing = missing - f.name }, "其他，自己写")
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
                        if (f.detected && secret) TextButton({ plain += f.name }) { Text("这不是密码", color = c.fg2) }
                    }
                }
            }
            if (f.name in missing) Text(if (f.kind == "number") "请填写数字" else "请填写或选择此项", color = c.fail, style = T.small)
        }
    }
    Btn("提交", Modifier.fillMaxWidth(), Kind.Primary, !busy) {
        missing = invalidAnswers(fields, text, picked)
        if (missing.isEmpty()) onSubmit(buildJsonObject {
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
        }.toString())
    }
}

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
