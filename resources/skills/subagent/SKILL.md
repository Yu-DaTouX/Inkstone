---
name: subagent
description: When the user requests another model, isolated context, or parallel delegation.
---

# 子 Agent 与工作流

只在任务确实可独立并行或需要隔离上下文时派子 Agent；能续派已有子 Agent 优先续派。完整选项见 `yan subagent --help`。

1. **模型**：用户指定时用 `--model`；名称写法不确定时先跑只读的 `yan subagent models --query <名称>`，照抄返回的 `match`（有歧义或没有时按返回信息问用户），不要靠反复 start 或翻配置文件去试，失败如实回报不自行改模型重试；没有指定时省略 `--model`，由宿主默认设置决定（未指定时跟随主会话），不主动传当前模型覆盖用户设置。`claude-bridge/*` 不支持 `--read-only`。
2. **上下文与隔离**：任务说明给足目标、输入与期望产出；需继承完整当前会话历史时加 `--fork`。只分析加 `--read-only`，代码修改隔离加 `--isolation worktree`；默认不启 MCP（需时加 `--mcp`）。
3. **启动与续接**：`yan subagent start --task "任务" --title "短标题"`（多独立任务同轮并行发出）。不用 sleep 轮询，结束由宿主通知；查询用 `list`/`get --id <ID>`，停止用 `stop --id <ID>`，追问/纠偏用 `send --id <ID> --message "信息"`（worktree 子代理已 merge 后也能续接：会从项目目录当前状态新建工作树，再次 merge 只应用新增改动；已 discard/归档的不能续接）。
4. **编排与直调**：子 Agent 不再派子 Agent；不要让多个写入任务改同一文件。大批量清单或多轮对抗复核改写工作流脚本，见同目录 `workflow.md`；纯材料处理（翻译/摘要/第二意见，无需读文件或跑命令）单次用 `yan model ask`，批量用工作流 `model()`。
5. **收尾**：汇报以回执实际 `model` 为准，失败或部分完成不得称成功。worktree 改动由主会话审阅后执行 `yan subagent merge --id <ID>` 或 `discard --id <ID>`（`.gitignore` 忽略产物看回执 `savedOutputs` 先另存）。
