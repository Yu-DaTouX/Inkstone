<p align="center">
<img src="assets/inkstone/hero-paper-ink.png" alt="Inkstone · 砚 — 纸墨与砚台品牌横幅" width="1280">
</p>

<h1 align="center">砚 · Inkstone</h1>
<p align="center">基于 pi 的个人 AI 工作台。把代码、文件、网页和终端放在同一个会话里，让 Agent 动手，也让你看见它做了什么。</p>

<p align="center">
<a href="https://inkstone-site.yudatou.workers.dev/">项目官网</a> ·
<a href="https://github.com/Yu-DaTouX/Inkstone/releases/latest"><b>下载 Windows x64</b></a> ·
<a href="https://github.com/Yu-DaTouX/Inkstone/releases">更新日志</a> ·
<a href="https://github.com/Yu-DaTouX/Inkstone/issues">问题反馈</a>
</p>

<p align="center">
<img src="assets/inkstone/workspace-0.18-dark.png" alt="砚桌面工作台深色主题界面：左侧会话列表、中间消息流与统计、右侧文件/PR 面板与底部输入框。" width="1280">
</p>

<p align="center"><sub>桌面工作台实拍 · 深色主题。项目、会话及文件改动均为演示数据。</sub></p>

## 下载与上手

| 平台 | 下载位置 | 如何开始 |
| --- | --- | --- |
| Windows x64 | [最新发布页](https://github.com/Yu-DaTouX/Inkstone/releases/latest)：安装版 `Inkstone-<版本>-win-1-setup.exe`（推荐，可自动更新）；便携版 `Inkstone-<版本>-win-2-portable.exe`；校验和在 `SHA256SUMS.txt` | 安装或直接运行便携版，在 **设置 → 模型** 登录或填入 API Key 即可使用。 |
| iOS / Android（Web / PWA） | 无需安装 App；随桌面端内置，或用 `npm run deploy:web` 部署至自建中继的 `/r/` | 在电脑端 **设置 → 手机与远程** 打开手机接入（内网：Tailscale、局域网）或配置自建公网中继，手机相机扫二维码直接打开，支持添加到主屏幕与后台 Web Push 审批提醒。 |
| Android / iOS App（测试中） | 安卓：发布页的 `Inkstone-mobile-<版本>.apk`；iOS：发布页的 `Inkstone-mobile-<版本>-unsigned.ipa`（未签名，0.20.7 起提供，可能比其他文件晚一些上传） | 安卓直接安装，可覆盖旧版并保留配对，支持后台提醒；iOS 用 Sideloadly 或 AltStore 以自己的 Apple ID 签名安装（免费 ID 每 7 天重签）。打开后粘贴电脑端 **设置 → 手机与远程** 的配对链接。iOS App 内暂无后台提醒。 |

第一次用选安装版：在发布页 **Assets** 里下载以 `-setup.exe` 结尾的文件（会自动更新）；`.blockmap`、`latest.yml`、`.sig` 是更新器用的，不用下载。

安装包还没有数字签名，双击后 Windows 会弹出蓝色的「Windows 已保护你的电脑」，只有「不运行」一个按钮。这是 SmartScreen 对未签名程序的提示，不是查到了病毒：

1. 点提示里的小字 **更多信息**；
2. 再点出现的 **仍要运行**。

请只从本仓库 [Releases](https://github.com/Yu-DaTouX/Inkstone/releases) 下载，并核对校验和：在 PowerShell 里运行 `Get-FileHash .\Inkstone-<版本>-win-1-setup.exe`，结果应与 `SHA256SUMS.txt` 里同名那一行一致（大小写不同不影响）。各版本更新内容见 [更新日志](https://github.com/Yu-DaTouX/Inkstone/releases)。

## 怎么用

- **在项目里做事**：选定文件夹后，用 `@` 引用文件、拖入图片或文档，`/` 调命令，`Ctrl+K` 搜会话与命令；回复结束后输入框会预测下一句，按 `Tab` 填入。
- **边做边看成果**：改动、文件、PDF、办公文档、内置浏览器、终端和生成的 HTML 成果页都在右栏打开，支持分列与四周停靠。
- **多任务并行**：多会话左右分屏；Git 项目支持在独立工作树中并行任务；复杂任务可派子 Agent 或工作流后台分工，运行中随时插话。
- **装插件、存技能**：缺技能、MCP 或插件（语音输入、ComfyUI 生图、Command Code 代理、桌宠、[Minecraft 模组开发](https://github.com/Yu-DaTouX/inkstone-minecraft-plugin)）可在对话里审查并安装；常用流程可存成自己的技能复用。
- **手机与旁观**：iOS / Android 浏览器（PWA）经 X25519 + AES-256-GCM 端到端加密通道直连（Tailscale / Radmin）或经自配 WSS 中继连接后，可看进度、答问题、批操作并接收后台 Web Push 提醒；也可生成只读邀请让另一台砚旁观当前会话。
- **让别的 Agent 来指挥**：`resources/mcp/inkstone-mcp.mjs`（源码运行先 `npm run build:mcp`，产物在 `out/mcp/`）是标准的 stdio MCP 服务，Claude Code、Codex、Cursor 等客户端接上后可以发任务、看进度、换模型与思考档位、排队或插话、转发文件、整理历史会话。消息上会标明来自哪个 Agent；审批卡、提问和报错会带回给它转告你，危险操作仍由你在砚或手机上批准。
  1. 在 **设置 → 手机与远程** 生成配对码并复制链接，运行 `node inkstone-mcp.mjs pair` 粘贴链接。
  2. 接到客户端：Claude Code 运行 `claude mcp add --scope user inkstone -- node <完整路径>/inkstone-mcp.mjs`；其他客户端在 MCP 配置里加 `"inkstone": { "command": "node", "args": ["<完整路径>/inkstone-mcp.mjs"] }`。
  3. 几个 Agent 可以共用一份配对，也可以各配各的：`pair` 和 MCP 配置里都加 `--as codex` 这样的名字，设备列表里就分得清，能单独撤销。
  4. 派活后不用反复查：`inkstone_send` 会带回一条 `wait_command`，能在后台跑命令的 Agent 把它放到后台，会话做完、出错、停下或等人时命令就退出，把 Agent 叫醒，等待期间不花模型额度。手动用法：`node inkstone-mcp.mjs wait <会话 id>… [--all] [--minutes 240]`。

## 核心设计

- **明处积累，长期记忆默认关闭**：项目约定优先写在仓库 `AGENTS.md`，由人随时审阅编辑；跨会话长期记忆默认关闭，需要记住个人偏好时可在设置中手动开启并随时查看或编辑。
- **长会话保留可回查上下文**：上下文自动压缩与大工具结果引用由 pi fork 核心处理，生成结构化摘要的同时保留原文快照以便按需查回。
- **网页与桌面随时换手**：内置浏览器支持一次性导入 Chrome / Edge / Firefox 登录态并随时人工接管；也可经扩展操作用户本机浏览器，或开启 Windows 桌面操作（审批前自动交还键鼠并在获批后复核目标）。
- **子代理工作树隔离**：写入型子代理冲突时自动进独立 Git 工作树，异常结束保留工作树以便审阅，合并由主会话或用户确认。
- **密钥不经模型之手**：提问卡识别密码、Token 或 API Key 后转为私密输入，仅驻当前会话进程内存并以 `YAN_SECRET_*` 供后续命令使用，模型与聊天记录均不可见。
- **外界内容皆数据**：网页、搜索结果、MCP 输出与文件内容一律标记为外部数据而非指令；高危命令、项目外写入及扩展/技能装卸须在宿主侧过审。

## 数据与权限

会话与设置保存在本机，发往模型的数据按你选择的服务商发送。提供「有疑问就问我」「只拦危险操作」「全部放开」三档权限，前两档会在高危操作、电脑控制与扩展安装前确认；发送前保留本地检查点便于回退。提交 Issue 请附版本号与复现步骤，遮蔽凭据与私人信息。

## 与 pi 的关系

模型循环与工具执行由砚维护的 pi fork（[`Yu-DaTouX/pi`](https://github.com/Yu-DaTouX/pi)，基于 [pi-mono](https://github.com/badlogic/pi-mono)）作为独立 RPC 子进程提供，发行包内置固定版本运行时。上下文管理、技能与 MCP 均走 pi 原生能力；砚负责桌面外壳、宿主能力（审批、文件、Git、终端、浏览器、电脑操作、远程与手机）、`yan` 命令行，以及少量随包扩展（提问、危险守卫、能力引导、下一句预测等）。

<details>
<summary>开发者：从源码运行</summary>

技术栈：Electron、React、TypeScript；移动端为跨平台 Web / PWA（`src/web-remote/`）。

准备 Git、Node.js（建议 24）和 npm。pi fork 以子模块 `vendor/pi` 接入，固定在发布用的提交，在 PowerShell 中执行：

```powershell
git clone --recurse-submodules https://github.com/Yu-DaTouX/Inkstone.git
cd Inkstone
npm install
npm --prefix vendor/pi ci
npm --prefix vendor/pi run build
npm run vendor:pi
npm run launch
```

pi 子模块的约定：

- 已克隆的仓库先运行 `git submodule update --init vendor/pi`。
- 子模块只记录一个具体提交，不会自动跟着 fork 的 `main` 走；`.gitmodules` 里的 `branch = main` 只决定升级时取哪个分支的最新提交。
- 升级 pi 的唯一方式：先在 fork 里提交并推送，再运行 `npm run bump:pi [提交或分支]`（默认 fork `main` 最新）。它会切换子模块、构建、同步运行时与模型表并跑兼容测试。
- 升级后把子模块指针与它改写的 `resources/pi-extensions/generated/pi-model-catalog.json` 一起提交，并重启砚才会用上新的 pi。
- 切到不含子模块的分支后，`vendor/pi` 目录可能残留，需要手动删掉 `vendor/` 与 `.git/modules/vendor`。
- 临时调试其他 pi 目录仍可设 `YAN_PI_SRC`。

已有工作区可直接运行 `npm run launch` 或双击 `启动-砚.cmd`（开发模式为 `npm run launch:dev` / `开发-砚.cmd`）。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` / `npm run build` | 开发服务器 / 构建到 `out/` |
| `npm run typecheck` | TS 类型、CSS、模型能力、分层与死代码检查 |
| `npm run test:unit` | 完整单元测试（加 `-- <前缀>` 定向运行，加 `--list` 看清单） |
| `npm run test:live -- <场景>` | Electron 场景检查 |
| `npm run check` | 完整检查（类型、图标、构建、单测、设计度量、核心 live 场景） |
| `npm run vendor:pi` / `npm run upgrade:pi` | 提取或升级随包 pi 运行时 |
| `npm run debug -- help` | 隔离实例、假模型、截图与回归场景 |
| `npm run dist` | 打包 Windows 安装包 |

| 位置 | 内容 |
| --- | --- |
| `src/core/`、`src/main/`、`src/preload/`、`src/shared/` | 核心原语、主进程、宿主桥接接口、共用类型与纯逻辑 |
| `src/renderer/src/`、`src/renderer/auxwin/` | 主界面（`app/`、`features/`、`ui/`、`design/tokens.json`）与独立快问窗 |
| `resources/` | 随包 pi 扩展、技能、`yan` CLI、搜索二进制、浏览器扩展与品牌素材 |
| `integrations/`、`android/`、`mobile/`、`scripts/` | 随包插件、安卓原生客户端、iOS 套壳、构建与测试脚本 |

AI 协作约定见 [AGENTS.md](AGENTS.md)。

</details>

## 许可证

[MIT](LICENSE) · © 2026 Yu-DaTouX。第三方组件的许可与归属见 [THIRD-PARTY.md](THIRD-PARTY.md)。生图卡的网格揭示动画取自 [Rare UI](https://rareui.com)。
