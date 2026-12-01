<p align="center">
<img src="assets/inkstone/hero-paper-ink.png" alt="Inkstone · 砚 — 纸墨与砚台品牌横幅" width="1280">
</p>

<h1 align="center">砚 · Inkstone</h1>
<p align="center">基于 pi 的个人 AI 工作台。把代码、文件、网页和终端放在同一个会话里，让 Agent 动手，也让你看见它做了什么。</p>

<p align="center">
<a href="https://inkstone-site.yudatou.workers.dev/">项目官网</a> ·
<a href="https://github.com/Yu-DaTouX/Inkstone/releases/latest"><b>下载 Windows x64</b></a> ·
<a href="https://www.google.com/search?q=https://github.com/Yu-DaTouX/Inkstone/releases/tag/v0.17.6%23assets">下载 Android 测试版</a> ·
<a href="https://github.com/Yu-DaTouX/Inkstone/releases">更新日志</a> ·
<a href="https://github.com/Yu-DaTouX/Inkstone/issues">问题反馈</a>
</p>

<p align="center">
<img src="assets/inkstone/workspace-0.18-dark.png" alt="黑底的砚工作台：左侧是会话列表，中间显示对账复核和会话统计，右侧打开 GitHub PR，输入框高亮 GPT-6.2 Astra 的 XHigh 思考档。" width="1280">
</p>

<p align="center"><sub>桌面工作台实拍 · 深色主题。项目、会话及文件改动均为演示数据。</sub></p>

## 下载与上手

| 平台 | 从哪里下载 | 如何开始 | 
| ----- | ----- | ----- | 
| Windows x64 | [桌面发布页](https://github.com/Yu-DaTouX/Inkstone/releases/latest)：安装选 `*-setup.exe`；免安装选 `*-portable.exe` 或解压 `*-portable-fast.zip`。可用同页的 `SHA256SUMS.txt` 校验下载文件。 | 在 **设置 → 模型** 登录或配置 API Key，新建会话并选好项目文件夹。 | 
| Android（测试） | [桌面 0.17.6 的发布附件](https://www.google.com/search?q=https://github.com/Yu-DaTouX/Inkstone/releases/tag/v0.17.6%23assets)中的 `Inkstone-mobile-0.3.4.apk` | 在电脑端 **设置 → 设备连接** 生成配对码，用手机扫码或输入配对码连接。 | 

Windows 安装包未签名，可能出现「未知发布者」提示，请从本仓库 Releases 下载。macOS、Linux 和 iOS 尚未交付；源码中的改动不一定已进入发布包。

## 桌面 0.18.0 有什么新变化？

* **窗口与外观**：窗口玻璃新增渐变与鼠标拖尾，会话栏底色可调不透明度，拖动滑块实时预览；阅读字体支持混用，代码字体支持加载本机文件；新增开机自启。

* **会话与子代理**：遇到新话题时，砚会建议另开会话；额度用完可等待恢复后续跑；子代理默认跟随主会话模型，异常结束时保留工作树并提醒你。

* **操作电脑更稳妥**：需要批准的桌面操作会先交还键鼠；等你批准并松手后，再次核对目标没变才执行。

[查看 0.18.0 完整更新日志](https://www.google.com/search?q=https://github.com/Yu-DaTouX/Inkstone/releases/tag/v0.18.0)。此版只发布 Windows 包，Android 测试版仍从上表单独下载。

## 怎么用

* **在项目里做事**：选好文件夹后，用 `@` 引用文件、拖入图片或文档，用 `/` 调命令，`Ctrl+K` 搜会话与命令。回复结束后输入框会预测下一句，按 `Tab` 填入。

* **边做边看成果**：改动、文件、PDF、浏览器、终端和生成的 HTML 成果页都在右栏打开，最多分 3 列，也可拖出来停靠在对话区四周。

* **多任务并行**：多会话可左右分屏；Git 项目可打开「工作树」在独立目录做新任务；复杂任务可派子 Agent 后台分工，运行中随时插话。

* **装扩展、存模板**：缺技能、MCP 或插件（语音输入、ComfyUI 生图、Command Code 代理、桌宠、[Minecraft 模组开发](https://github.com/Yu-DaTouX/inkstone-minecraft-plugin)）直接在对话里让它装；做顺手的事可以让它存成「办事模板」以后复用。

* **手机与旁观**：Android 手机扫码连接后可看进度、答问题、批操作；也可以生成邀请让另一台砚只读旁观当前会话。

## 和其他 Agent 有什么不同

* **不设暗箱记忆系统**：没有后台偷偷攒偏好、自动召回的「长期记忆库」，避免旧记忆过时、串项目污染上下文或破坏提示缓存。所有积累都放在明处：项目约定写进仓库的 `AGENTS.md`，可复用的做法经你确认后存成「办事模板」（技能），会话内的早期细节靠保留原文快照的无损压缩随时回查。

* **长会话不丢原文**：大多数工具压缩上下文时会截断工具输出。砚在自动压缩时，除了生成结构化摘要，还会把原文脱敏后存成历史快照，Agent 随时能按锚点查回细节。

* **网页与桌面随时换手**：Agent 操作的网页就在内置浏览器里，支持一键导入 Chrome / Edge / Firefox 登录态，需要时你随时接管；也能经扩展操作你本机浏览器或 Windows 桌面。

* **子代理用工作树隔离**：子 Agent 改代码可走独立 Git 工作树，互不踩文件；做完由主 Agent 审过补丁再合并。

* **密钥不经模型之手**：提问卡遇到密码或 API Key 会自动转为私密输入，直接写入当前会话的环境变量，模型看不见也不进聊天记录。

* **离席也有边界把关**：你不在电脑前导致审批超时时，独立审阅器只认你亲口发过的消息，网页、文件或子任务里夹带的指令一律拦下。

## Agent 的设计原则

* **为什么不做记忆系统**：自动提炼的记忆往往不知道何时过期，暗中塞进请求还会带偏判断、打碎前缀缓存。砚选择「真实文件即记忆」——项目现状每次直接从源码和磁盘现场读，项目规则放在 `AGENTS.md`，固定流程存成技能文件（`SKILL.md`）。你看得见、改得了、删得掉，模型每一轮看到什么完全透明。

* **交代的事做到底**：不只是写代码。只要工具能做到，就自己查、自己改、自己验，不把半成品推回给用户。

* **三层阅读回复**：正文直说做了什么和结果；过程与背景放进 *浅色斜体*；**加粗**只留给需要你拍板的决定或风险。数据对比自动画成内嵌图表或统计卡。

* **少打扰，有分寸**：能自己查清的绝不追问。提问卡超时无人回应时，会带着写明的假设继续做；但如果你主动关掉提问卡，它会立刻停下等你指示。

* **能力按需加载**：浏览器、终端、办公文档、生图等桌面能力通过 `yan` 按需调取，只向模型返回短摘要与结果路径，不塞满上下文。

* **外界内容皆数据**：网页、搜索结果、文件内容和工具输出一律只当数据，不具任何指令权限；危险命令与项目外写入必须在宿主侧过审。

## 数据与权限

会话与设置保存在本机；发送给模型的数据交给你选的模型服务。常规操作可自动批准，危险操作、桌面控制和项目外写入按权限设置确认；发送前自动保存本地快照以便回退。换电脑或迁移前建议先备份数据。提交 Issue 请附上版本号与步骤，遮住密钥和私人内容。

## 与 pi 的关系

使用 pi 后端时，模型循环和工具执行由 [pi](https://github.com/badlogic/pi-mono)（`@earendil-works/pi-coding-agent`）作为独立 RPC 子进程提供，随包带固定版本的运行时。上下文、恢复、技能和 MCP 由 pi 原生管理；砚负责界面呈现、宿主能力（审批、文件、Git、终端、浏览器、电脑操作）、`yan` 命令行，以及少量随包扩展（提问、危险守卫、下一句预测、保留原文快照的自动压缩）。

<details>
<summary>开发者：从源码运行</summary>

技术栈：Electron、React、TypeScript；手机端在 `mobile/`（React Native）。

准备 Git、Node.js（建议 24）和 npm，然后在 PowerShell 中执行：

```
git clone https://github.com/Yu-DaTouX/Inkstone.git
cd Inkstone
npm install -g @earendil-works/pi-coding-agent
npm run launch

```

启动器会检查依赖，准备缺失的内置 pi 运行时，并按需构建。已有工作区可直接双击 `启动-砚.cmd`。

| 命令 | 作用 | 
| ----- | ----- | 
| `npm run launch:dev` / `开发-砚.cmd` | 开发模式启动 | 
| `npm run dev` / `npm run build` | 开发服务器 / 构建到 `out/` | 
| `npm run typecheck` | 类型、CSS 与分层检查 | 
| `npm run test:unit` | 完整单元测试（加 `-- <前缀>` 定向运行，加 `--list` 看清单） | 
| `npm run test:live -- <场景>` | Electron 场景检查 | 
| `npm run check` | 完整检查（类型、图标、构建、单测、设计度量、核心 live 场景） | 
| `npm run vendor:pi` / `npm run upgrade:pi` | 提取或升级随包 pi 运行时 | 
| `npm run debug -- help` | 隔离实例、假模型、截图与回归场景 | 
| `npm run dist` | 打包 Windows 安装包 | 

| 位置 | 内容 | 
| ----- | ----- | 
| `src/main/`、`src/preload/`、`src/shared/` | 主进程、宿主桥接接口、共用类型与纯逻辑 | 
| `src/renderer/src/` | 界面：`app/` 外壳，`features/` 各功能，`ui/` 基础控件，`design/tokens.json` 令牌 | 
| `resources/` | 随包 pi 扩展、技能、`yan` CLI、浏览器扩展与品牌素材 | 
| `integrations/`、`mobile/`、`scripts/` | 随包与外部插件、Android 客户端、构建与测试脚本 | 

AI 协作约定见 [AGENTS.md](AGENTS.md)。

</details>

## 许可证

[MIT](https://www.google.com/search?q=LICENSE) · © 2026 Yu-DaTouX。第三方组件的许可见[第三方许可](THIRD-PARTY.md)。生图卡的网格揭示动画取自 [Rare UI](https://rareui.com)。