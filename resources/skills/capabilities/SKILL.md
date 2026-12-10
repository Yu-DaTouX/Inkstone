---
name: capabilities
description: When a task needs a missing capability (database, audio transcription, messaging, etc.), the user asks what Inkstone can do or install, or to install skills or add/remove/toggle MCP servers, plugins, or pi packages in chat.
---

# 缺能力时怎么办

装技能，以及 MCP、插件、pi 包的增删改，均在对话内经 `yan` 命令完成（不让用户自己去设置页）；删除或停用已装技能没有 `yan` 命令，如实告诉用户在「设置 → 能力」的技能列表里操作；每次增删改宿主都会弹出限时批准面板，你不可替用户批准，也不必先在对话里口头征求同意。命令参数见各组 `--help`。

## 1. 查找与接入顺序

1. **先查已有**：`yan capabilities search --query-text "<要做的事>"`（含已登记 MCP 工具），已有就直接用并告知用户。
2. **再联网发现**：`yan capabilities discover --query-text "<英文短词>"`（指定仓库加 `--repo owner/name`），认不出时不猜包名。
3. **申请接入**：`yan capabilities acquire --candidate <候选ID>`（单次任务最多申请一两项，申请前一句说明用途）：
   - 技能：装好后立即读返回的 `skillFile` 继续任务；
   - MCP：返回 `needs-config` 时用 `question` 工具的 `secret` 字段要密钥，再带 `--env` 重试；
   - pi 包（`npm:`）：本轮结束后自动装到当前项目并继续。
4. 被用户跳过不再重复申请；被审查拦截（`blocked`/`failed`）如实说明原因并换候选或走退路，不绕过审查。

## 2. 用户点名增删改

| 需求 | 命令 |
| --- | --- |
| 加/管 MCP 服务 | `yan mcp add --name <名> --command <命令> [--arg …] [--env K=$YAN_SECRET_…]`（远端用 `--url`）；`yan mcp services` / `remove` / `enable` / `disable` |
| 装/卸砚插件 | `yan plugin list` → `yan plugin install / remove --id <ID>` |
| 装/卸 pi 包 | `yan package install --source npm:<包>@<版本>` 或 `git:github.com/<用户>/<仓库>`；`yan package list` / `remove` |
| 存办事模板 | 见 `playbook` 技能（`yan skill save`） |

- 密钥/令牌一律用 `question` 工具的 `secret` 字段获取并以 `$YAN_SECRET_<名>` 传参，绝不进对话或文件。
- 改动在本轮结束后重启生效，告知用户下一条消息可用（或用 `yan mcp list` 确认），生效后先做最小验证再继续原任务。
