package com.yudatoux.yan.mobile.ui

import android.app.StatusBarManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import com.yudatoux.yan.mobile.AppModel
import com.yudatoux.yan.mobile.BuildConfig
import com.yudatoux.yan.mobile.NewTaskTile
import com.yudatoux.yan.mobile.Notifier
import com.yudatoux.yan.mobile.QuotaWidget
import com.yudatoux.yan.mobile.SessionsWidget
import com.yudatoux.yan.mobile.core.Reminder
import com.yudatoux.yan.mobile.core.RemoteClient
import com.yudatoux.yan.mobile.core.str
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** 卡片自己的内边距只给按压底色留边；里面的文字、分段控件和外面的标题都从 INNER 起 */
private val EDGE = 6.dp
private val INNER = 20.dp
private val inset = Modifier.padding(horizontal = INNER - EDGE, vertical = 6.dp)
private val label = Modifier.padding(start = INNER - EDGE, top = 8.dp)

// 和电脑端 src/shared/app-version.ts 同一种写法：2026.101.1010 显示成 V2026.01.01 1010
internal fun displayVersion(version: String): String {
    val (year, day, time) = Regex("(20\\d{2})\\.(\\d{3,4})\\.(\\d{1,4})").matchEntire(version)?.destructured ?: return version
    return "V$year.${day.padStart(4, '0').chunked(2).joinToString(".")} ${time.padStart(4, '0')}"
}

@Composable
private fun Section(title: String, note: String? = null, content: @Composable ColumnScope.() -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(title, Modifier.padding(start = INNER, top = 10.dp), c.fg2, style = T.small, fontWeight = FontWeight.Medium)
    Card(pad = EDGE, content = content)
    if (note != null) Note(note, Modifier.padding(horizontal = INNER))
}

@Composable
fun SettingsScreen(model: AppModel, onBack: () -> Unit, onHostSettings: () -> Unit, onReminder: (Reminder, Boolean) -> Unit) {
    val context = LocalContext.current
    var ask by remember { mutableStateOf<Confirm?>(null) }
    val client = model.client
    Column(Modifier.fillMaxSize()) {
        TopBar("设置", left = { BackBtn(onBack) })
        val scroll = rememberScrollState()
        Column(Modifier.weight(1f).topFade(c.bg, { scroll.value.toFloat() }).verticalScroll(scroll).padding(horizontal = 14.dp).padding(bottom = 24.dp).windowInsetsPadding(bottomBar()), Arrangement.spacedBy(8.dp)) {
            Section("外观") { Segmented(listOf("system" to "跟随系统", "light" to "浅色", "dark" to "深色", "oled" to "纯黑"), model.theme, inset) { model.changeTheme(it) } }
            Section("后台提醒", "电脑前台使用时静默；开启后以常驻通知保活并显示进度。") {
                ToggleRow("审批与提问", "需要你确认操作或回答问题时提醒", model.reminders?.ask == true) { onReminder(Reminder.Ask, it) }
                ToggleRow("任务完成", "任务结束或出错时提醒", model.reminders?.done == true) { onReminder(Reminder.Done, it) }
                if (model.keepAlive == true && !Notifier.allowed(context)) Row2("系统没有允许通知", "点按去系统设置里打开", Icons.Alert, danger = true) { context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)) }
                val promote = Intent(Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                // 安卓 16 首版有这套接口却没有这个开关，那时提示了也没处去开
                if (model.keepAlive == true && Notifier.allowed(context) && Build.VERSION.SDK_INT >= 36 && !NotificationManagerCompat.from(context).canPostPromotedNotifications() && promote.resolveActivity(context.packageManager) != null) Row2("状态栏不显示进度", "点按去系统设置里打开", Icons.Alert) {
                    runCatching { context.startActivity(promote) }
                }
                Row2("收不到提醒？", "把砚加入系统的电池优化白名单") { runCatching { context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) } }
            }
            val widgets = AppWidgetManager.getInstance(context)
            val pinnable = widgets?.isRequestPinAppWidgetSupported == true
            if (client != null && (pinnable || Build.VERSION.SDK_INT >= 33)) Section("放到手边") {
                if (pinnable) {
                    Row2("会话小组件", icon = Icons.Panel) { widgets.requestPinAppWidget(ComponentName(context, SessionsWidget::class.java), null, null) }
                    Row2("额度小组件", icon = Icons.Zap) { widgets.requestPinAppWidget(ComponentName(context, QuotaWidget::class.java), null, null) }
                }
                if (Build.VERSION.SDK_INT >= 33) Row2("快捷设置磁贴", icon = Icons.Plus) {
                    context.getSystemService(StatusBarManager::class.java).requestAddTileService(ComponentName(context, NewTaskTile::class.java), "新任务", Icon.createWithResource(context, com.yudatoux.yan.mobile.R.drawable.ic_notify), context.mainExecutor) {}
                }
            }
            if (client != null) Section("这台电脑") {
                Row2(client.connection.computerName, client.connection.fingerprint?.let { "指纹 $it" }, Icons.Monitor) {}
                Row2("电脑端全局设置", "执行权限、回复详略、自动继续与防休眠", Icons.Settings, trailing = { Ic(Icons.Right, 16.dp, c.fg3) }) { onHostSettings() }
                Row2("解除配对", "这台手机将不能再连接这台电脑", Icons.Trash, danger = true) { ask = Confirm("解除配对", "解除后，要重新扫码才能连接「${client.connection.computerName}」。", "解除配对") { model.scope.launch { model.unpair() }; onBack() } }
            }
            Spacer(Modifier.height(4.dp))
            Card(pad = EDGE) { Row2("更新和源代码", "版本 ${displayVersion(BuildConfig.VERSION_NAME)}") { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/Yu-DaTouX/Inkstone/releases"))) } } }
        }
    }
    ask?.let { ConfirmDialog(it) { ask = null } }
}

@Composable
fun HostSettingsScreen(model: AppModel, onBack: () -> Unit) {
    val client = model.client
    Column(Modifier.fillMaxSize()) {
        TopBar("电脑端全局设置", left = { BackBtn(onBack) })
        val scroll = rememberScrollState()
        Column(Modifier.weight(1f).topFade(c.bg, { scroll.value.toFloat() }).verticalScroll(scroll).padding(horizontal = 14.dp).padding(bottom = 24.dp).windowInsetsPadding(bottomBar()), Arrangement.spacedBy(8.dp)) {
            if (client != null) HostPreferences(model, client)
            else Note("当前未连接电脑", Modifier.padding(16.dp))
        }
    }
}

private val groups = listOf(
    Triple("responseDetail", "回复详略", listOf("brief" to "简洁", "standard" to "标准", "detailed" to "详细")),
    Triple("thinkingDisplay", "思考显示", listOf("summarized" to "摘要", "updates" to "实时更新"))
)
private val toggles = listOf(
    "checkpointsEnabled" to "文件检查点", "nativeWebSearch" to "原生联网搜索", "visualAnswers" to "可视化回答", "streamLoopAutoContinue" to "流式输出中断后自动继续", "quotaAutoResume" to "额度恢复后自动继续",
    "promptSuggestions" to "输入建议", "keepAwake" to "保持唤醒", "keepAwakeWhileWorking" to "任务运行时防止电脑休眠", "keepAwakeOnBattery" to "使用电池时也保持唤醒"
)
private val modes = listOf("danger" to "有疑问就问我", "all" to "只拦危险操作", "open" to "全部放开")

@Composable
private fun InkRow(now: String, enabled: Boolean, onChange: (String) -> Unit) = Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = INNER - EDGE), verticalAlignment = Alignment.CenterVertically) {
    Text("荧光笔颜色", Modifier.weight(1f), if (enabled) c.fg else c.fg.copy(alpha = .4f), style = T.item)
    inks.forEach { (key, name) ->
        val on = key == now
        val ink = inkColor(key)
        Box(Modifier.size(44.dp).clip(CircleShape).clickable(enabled = enabled, role = Role.RadioButton) { if (!on) onChange(key) }.semantics { selected = on; contentDescription = name }, Alignment.Center) {
            if (on) Box(Modifier.size(28.dp).border(2.dp, ink, CircleShape))
            Box(Modifier.size(20.dp).background(ink, CircleShape))
        }
    }
}

@Composable
private fun HostPreferences(model: AppModel, client: RemoteClient) {
    var version by remember { mutableIntStateOf(0) }
    var prefs by remember(client) { mutableStateOf<JsonObject?>(null) }
    var error by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var ask by remember { mutableStateOf<Confirm?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(client, version) { error = ""; try { prefs = client.preferences() } catch (cause: CancellationException) { throw cause } catch (_: Exception) { error = "无法读取设置，请检查连接或更新电脑端" } }
    fun save(key: String, value: JsonPrimitive, confirmed: Boolean) {
        val expected = prefs?.get(key) ?: return
        if (busy || expected == value) return
        busy = true; error = ""
        scope.launch {
            try {
                prefs = client.setPreference(buildJsonObject { put("key", key); put("value", value); put("expected", expected); if (confirmed) put("confirmed", true) })
                prefs?.str("suggestionInk")?.let { model.suggestionInk = it }
            }
            catch (cause: CancellationException) { throw cause } catch (_: Exception) { error = "没有保存，或已在其他设备上改过"; prefs = null } finally { busy = false }
        }
    }
    val now = prefs
    fun flag(key: String) = (now?.get(key) as? JsonPrimitive)?.booleanOrNull == true
    Section("电脑端全局设置", "会影响这台电脑上的所有会话。") {
        if (error.isNotEmpty()) Row2(error, "点按刷新", Icons.Refresh) { version++ }
        if (now == null) { if (error.isEmpty()) Box(Modifier.padding(16.dp)) { Spinner() }; return@Section }
        val mode = now.str("permissionMode")
        Note("执行权限", label)
        Segmented(modes, mode, inset, !busy) { next ->
            val looser = modes.indexOfFirst { it.first == next } > modes.indexOfFirst { it.first == mode }
            if (!looser) save("permissionMode", JsonPrimitive(next), false)
            else ask = Confirm(modes.first { it.first == next }.second, if (next == "open") "切换后，所有会话里的任何操作都不再询问，包括删除整个磁盘、读取账号与 Key、安装插件。" else "切换后，看不懂的命令和修改项目外文件不再询问，只拦确定危险的操作。对所有会话生效。", if (next == "open") "确认全部放开" else "确认切换") { save("permissionMode", JsonPrimitive(next), true) }
        }
        ToggleRow("写入项目外文件前询问", on = mode == "danger" && flag("guardOutsideWrites"), enabled = !busy && mode == "danger") { on ->
            if (on) save("guardOutsideWrites", JsonPrimitive(true), false) else ask = Confirm("关闭询问", "关闭后，砚写入项目外文件时不再单独询问。", "确认关闭") { save("guardOutsideWrites", JsonPrimitive(false), true) }
        }
        groups.forEach { (key, name, options) -> Note(name, label); Segmented(options, now.str(key), inset, !busy) { save(key, JsonPrimitive(it), false) } }
        // 旧版电脑端不返回新开关，点了也存不下
        toggles.filter { (key, _) -> key in now }.forEach { (key, name) ->
            val covered = key == "keepAwakeWhileWorking" && flag("keepAwake")
            val usable = key != "keepAwakeOnBattery" || flag("keepAwake") || flag("keepAwakeWhileWorking")
            ToggleRow(name, if (key == "keepAwake") "砚开着时电脑不睡" else null, on = covered || (usable && flag(key)), enabled = !busy && usable && !covered) { save(key, JsonPrimitive(it), false) }
            if (key == "promptSuggestions" && flag(key)) now.str("suggestionInk")?.let { InkRow(it, !busy) { next -> save("suggestionInk", JsonPrimitive(next), false) } }
        }
    }
    ask?.let { ConfirmDialog(it) { ask = null } }
}
