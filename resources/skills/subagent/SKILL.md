---
name: subagent
description: Requested delegation, parallel work, isolated context or another model.
---

# 子 Agent 与工作流

仅在用户要求委派、任务可独立并行、需隔离上下文或使用其他模型时派子 Agent；能续派就优先续派。选项细节见 `yan subagent --help`。

1. **模型**：用户指定时用 `--model`；名称写法不确定时先跑只读的 `yan subagent models --query <名称>`，照抄返回的 `match`（有歧义或没有时按返回信息问用户），不要靠反复 start 或翻配置文件去试；失败如实回报，不自行换模型重试。没有指定时省略 `--model`，按宿主默认设置运行（普通 pi 会话跟随主会话），不主动传当前模型。
2. **任务**：写清目标、输入和交付物（`brief`）。只分析用 `--read-only`，要隔离修改用 `--isolation worktree`，要 MCP 工具加 `--mcp`；任务依赖当前对话的上下文时用 `--fork`（限制见 help）。子 Agent 看不到用户发给你的图：任务要照图做时加 `--images 图1,图3`（或图片路径），只附用得到的，任务里说明每张图看什么。
3. **启动与续接**：`yan subagent start --task "任务" --title "短标题"`，多个独立任务同一轮并行发出。派出后不要 sleep 或轮询：继续做不依赖它的事，或结束本轮；宿主默认在结束时通知，关闭通知时稍后用 `list` 或 `get --id <ID>` 查一次。纠偏、追问或续派用 `send --id <ID> --message "信息"`（同样可加 `--images`），停止用 `stop --id <ID>`。
4. **编排**：子 Agent 不再派子 Agent；不要让多个写入任务改同一文件。大批量清单或多轮对抗复核改写工作流脚本，见同目录 `workflow.md`；纯材料处理（翻译/摘要/第二意见，无需读文件或跑命令）单次用 `yan model ask`，批量用工作流 `model()`。
5. **收尾**：汇报以回执实际 `model` 为准，失败或部分完成不得称成功。worktree 改动由你审阅后 `yan subagent merge --id <ID>` 或 `discard --id <ID>`；回执有 `savedOutputsSkipped` 时先报告路径并保留工作树。
