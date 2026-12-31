package com.yudatoux.yan.mobile.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.yudatoux.yan.mobile.AppModel

/** 写新任务。发出去才在电脑上建会话，半路退出不会留下空会话，草稿下次还在 */
@Composable
fun NewTask(model: AppModel, asked: Boolean, onBack: (() -> Unit)?, onComputers: (Spot) -> Unit, sideButton: @Composable () -> Unit) {
    var projects by remember { mutableStateOf(false) }
    val project = remember { Spot() }
    val computer = remember { Spot() }
    LaunchedEffect(model.client, model.liveIndex, model.link, model.sessionId, model.composing) { model.loadDraftModels() }
    LaunchedEffect(model.projects) { if (model.projects.none { it.id == model.newProject }) model.newProject = model.projects.firstOrNull()?.id }
    val projectName = model.projects.find { it.id == model.newProject }?.name?.ifBlank { "未命名项目" }
    Column(Modifier.fillMaxSize()) {
        TopBar("", left = { sideButton(); if (onBack != null) BackBtn(onBack) })
        Banner(model)
        Column(Modifier.weight(1f).fillMaxWidth(), Arrangement.Center, Alignment.CenterHorizontally) {
            Logo(44.dp)
            // 全角问号右半格是空的，往右挪四分之一个字才看着居中
            Text("要做什么？", Modifier.padding(top = 18.dp).offset(x = with(LocalDensity.current) { (T.head.fontSize * .25f).toDp() }), style = T.head)
        }
        Column(Modifier.widthIn(max = 800.dp).align(Alignment.CenterHorizontally).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal).union(bottomBar()))) {
            if (projectName != null) Box(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 2.dp).spot(project)) {
                Chip(projectName, model.projects.size > 1, Icons.Folder) { projects = true }
            }
            Composer(model, fresh = true, asked = asked) {
                if (model.connections.size > 1) Box(Modifier.spot(computer)) { Chip(model.connection?.computerName.orEmpty(), true, Icons.Monitor) { onComputers(computer) } }
            }
        }
    }
    if (projects) Panel(project, "项目", { projects = false }, 288.dp) {
        model.projects.forEach { p -> Row2(p.name.ifBlank { "未命名项目" }, icon = Icons.Folder, trailing = { if (p.id == model.newProject) Ic(Icons.Check, 18.dp, c.accentText) }) { projects = false; model.newProject = p.id } }
    }
}
