---
name: subagent
description: Requested delegation, parallel work, isolated context or another model.
---

# 子 Agent 与工作流

仅在用户要求委派、任务可独立并行、需隔离上下文或使用其他模型时派子 Agent；能续派就优先续派。完整选项见 `yan subagent --help`。

1. **模型**：用户指定时用 `--model`；名称写法不确定时先跑只读的 `yan subagent models --query <名称>`，照抄返回的 `match`（有歧义或没有时按返回信息问用户），不要靠反复 start 或翻配置文件去试，失败如实回报不自行改模型重试；没有指定时省略 `--model`，按宿主默认设置运行（普通 pi 会话跟随主会话），不主动传当前模型。
2. **上下文与隔离**：写清目标、输入和交付物。普通子代理只分析用 `--read-only`，隔离修改用 `--isolation worktree`，需要 MCP 加 `--mcp`。需继承当前上下文用 `--fork`：沿用当前目录、模型和思考档，不可同时传 `--read-only`、`--isolation worktree`、`--thinking` 或指定其他 `--model`；上下文占用超过 60% 时会被拒绝。
3. **启动与续接**：`yan subagent start --task "任务" --title "短标题"`（多独立任务同轮并行发出）。`--fast` / `--no-fast`（请求文件 `fastMode` 布尔值）只影响该子代理，启动默认跟随全局，结束后 `send` 续接默认保持上次值、可覆盖；不支持的模型不能 `--fast`，fork 沿用来源会话、不可指定。不要 sleep 或轮询；继续做不依赖它的事，或结束本轮。宿主默认在结束时通知，关闭通知时稍后用 `list` 或 `get --id <ID>` 查一次。停止用 `stop --id <ID>`，追问/纠偏用 `send --id <ID> --message "信息"`（worktree 子代理已 merge 后也能续接：会从项目目录当前状态新建工作树，再次 merge 只应用新增改动；已 discard/归档的不能续接）。
4. **编排与直调**：子 Agent 不再派子 Agent；不要让多个写入任务改同一文件。大批量清单或多轮对抗复核改写工作流脚本，见同目录 `workflow.md`；纯材料处理（翻译/摘要/第二意见，无需读文件或跑命令）单次用 `yan model ask`，批量用工作流 `model()`。
5. **收尾**：汇报以回执实际 `model` 为准，失败或部分完成不得称成功。worktree 改动由主会话审阅后执行 `yan subagent merge --id <ID>` 或 `discard --id <ID>`（忽略的产物看回执 `savedOutputs`；若有 `savedOutputsSkipped`，先报告路径并保留工作树）。
