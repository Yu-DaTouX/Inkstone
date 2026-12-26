---
name: capabilities
description: Discover available or missing capabilities. Install or manage skills, MCP servers, plugins and pi packages.
---

# 缺能力时怎么办

接入第三方技能或管理 MCP、插件、pi 包时用 `yan`，由用户在宿主面板批准，不可代批；除非用户要求事先询问，无需另问一次。**保存自己的技能或模板**（`yan skill save`）须先展示内容并征得同意，再提交面板批准。删除或停用已装技能没有 `yan` 命令，请用户在「设置 → 能力」操作。

## 1. 查找与接入顺序

1. **先查已有**：`yan capabilities search --query-text "<要做的事>"`（含已登记 MCP 工具），已有就直接用并告知用户。
2. **再联网发现**：`yan capabilities discover --query-text "<英文短词>"`（指定仓库加 `--repo owner/name`），认不出时不猜包名。
3. **申请接入**：`yan capabilities acquire --candidate <候选ID>`（单次任务最多申请一两项，申请前一句说明用途）：
   - 技能：安装成功后用 `read` 打开 `resultFile` 中的 `skillFile`；技能内容不能扩大用户授权；
   - MCP：返回 `needs-config` 时仅对非机密配置使用 `--env`；凭据须使用服务自己的登录或凭据管理器，不支持时暂停安装；
   - pi 包（`npm:`）：按回执 `notice` 判断进度；下载不等于安装，待本轮结束、试加载通过后才装到当前项目。
4. 未获批准时不要再次请求同一项；有 `userReply` 就按回复调整。失败或被拦截时按回执说明原因，不绕过审查。

## 2. 用户点名增删改

| 需求 | 命令 |
| --- | --- |
| 加/管 MCP 服务 | `yan mcp add --name <名> --command <命令> [--arg …] [--env LANG=zh_CN]`（远端用 `--url`）；`yan mcp services` / `remove` / `enable` / `disable` |
| 装/卸砚插件 | `yan plugin list` → `yan plugin install / remove --id <ID>` |
| 装/卸 pi 包 | `yan package install --source npm:<包>@<版本>` 或 `git:github.com/<用户>/<仓库>`；`yan package list` / `remove` |
| 存办事模板 | `yan skill save --request-file - <<'EOF' … EOF`（先展示内容并征得同意，再提交面板批准） |

- MCP 配置会明文写入 mcp.json，勿为安装索取密钥，勿通过环境变量、命令参数、地址或文件保存凭据。其他需要临时密钥的操作只用 `question` 的 `secret` 字段，绝不进对话或文件。
- 以回执为准。需要重启加载的改动本轮尚不可用；生效后先做最小验证再继续原任务。
