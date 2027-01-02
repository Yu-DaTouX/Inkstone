# 第三方许可

砚本身以 [MIT](LICENSE) 发布。本文件是仓库中**随分发保留及按需下载**的第三方组件唯一索引，不替代各组件原始许可文本。

## 字体

桌面端界面随包字体均为 [SIL Open Font License 1.1](https://openfontlicense.org)，未修改字形（霞鹜文楷只删去少用的字）：

- [Inter](https://github.com/rsms/inter)（界面与数字，`@fontsource-variable/inter`）
- [思源黑体 / Noto Sans SC](https://github.com/notofonts/noto-cjk)（界面中文，`@fontsource-variable/noto-sans-sc`）
- [霞鹜文楷 LXGW WenKai](https://github.com/lxgw/LxgwWenKai)（长文阅读中文）1.311 精简版，留下的字与依据见 [`FONTLOG.txt`](src/renderer/src/assets/fonts/lxgw-wenkai/FONTLOG.txt)，文件与原许可在 [`src/renderer/src/assets/fonts/lxgw-wenkai/`](src/renderer/src/assets/fonts/lxgw-wenkai/)
- [Maple Mono CN](https://github.com/subframe7536/maple-font)（`@mogeko/maple-mono-cn`，只随包含 GB2312 汉字和非汉字的切片，文件原样）
- [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) 2.304 无连字版 JetBrains Mono NL（代码），由原版 TTF 转为 WOFF2，文件与原许可在 [`src/renderer/src/assets/fonts/jetbrains-mono-nl/`](src/renderer/src/assets/fonts/jetbrains-mono-nl/)
- [OpenSI Serif](https://github.com/auraunii/opensi-fonts)（长文阅读英文，保留字体名 “OpenSI”），文件与原许可在 [`src/renderer/src/assets/fonts/opensi-serif/`](src/renderer/src/assets/fonts/opensi-serif/)

## 图标

- 桌面端界面图标是本仓库自绘的「石刻」（MIT，源码在 [`scripts/design/icons/stone/icons.mjs`](scripts/design/icons/stone/icons.mjs)，生成 `src/renderer/src/ui/icon-paths.ts`）；离线生成脚本使用 [paper](https://github.com/paperjs/paper.js)（MIT）与 [paperjs-offset](https://github.com/glenzli/paperjs-offset)（MIT），不随应用分发。
- Android 图标是本仓库自绘的「砚线」（MIT，`src/renderer/src/icons/sprite.ts` 读取 [`inkline.json`](scripts/design/icons/inkline.json) 与 [`catalog.json`](scripts/design/icons/catalog.json)）。
- 文件类型图标在 [`src/renderer/src/assets/file-icons/`](src/renderer/src/assets/file-icons/)。语言、工具与品牌标志取自 [Simple Icons](https://simpleicons.org) 16.35.0（整体 CC0-1.0，仅缩放至 16 网格并调色；文档类与 Vue/VS Code/PostCSS/Java/C#/PowerShell/Sass 为自绘 MIT），其中个别标志适用原项目单独许可：
  - CC0-1.0：TypeScript、React、Python、Go、HTML5、CSS、Swift、Svelte、Astro、GraphQL、WebAssembly、Terraform、Docker、npm、Bun、Vite、ESLint、Prettier、Biome、Oxc、Babel、stylelint、Tailwind CSS、SVGO、Model Context Protocol、Claude、C、C++、Kotlin、Lua、Dart、TOML、YAML、pnpm、Node.js、Gradle、CMake、.ENV、GitHub Actions、NGINX、Prisma、Jest、Vitest、Elixir、Erlang、Haskell、Scala、Perl、Julia、Jupyter、Electron、Next.js、Turborepo、Vercel、Netlify、Cypress、esbuild、Nx、Markdown
  - MIT：JavaScript（logo.js）、Bootstrap、Deno、Storybook
  - CC-BY-3.0：Git（Jason Long） · CC-BY-4.0：Yarn、Solidity、Angular · CC-BY-SA-2.5：Ruby · CC-BY-SA-4.0：Rust、Zig、PHP、R
  - webpack：按 [OpenJS 商标政策](https://js.foundation/about/governance/trademark-policy) 使用
- 上述标志的商标归各自所有者，仅用于文件类型标识。更早历史版本使用过的 Phosphor Icons（MIT）、Lucide（ISC）与 reicon（MIT）已移除，分发旧版本时其原许可声明继续保留。

## 首页背景与模型 Bot

| 组件 | 许可 | 说明 |
| --- | --- | --- |
| [Paper Shaders](https://github.com/paper-design/shaders)（`@paper-design/shaders` / `-react`） | Apache-2.0 | 动态网点与图片抖动；[`FlowImageDither.tsx`](src/renderer/src/features/ambient/FlowImageDither.tsx) 在此基础上增加流动偏移与明暗波带。NOTICE：`Paper Shaders / Copyright 2026 Paper` |
| 《Twilight in the Wilderness》（1860，Frederic Edwin Church） | CC0 | [`twilight-in-the-wilderness.webp`](src/renderer/src/assets/wallpapers/twilight-in-the-wilderness.webp)，取自克利夫兰美术馆藏品 1965.233；[`blossom.webp`](src/renderer/src/assets/wallpapers/blossom.webp) 为自生成黑白素材 |
| [Lobe Icons](https://github.com/lobehub/lobe-icons)（`@lobehub/icons-static-png@1.97.0`） | MIT | 模型 logo 源图在 [`assets/lobe-icons/`](assets/lobe-icons/)（附原许可），预生成至 `bot-forms.json` 与 `resources/bot-icons/`；商标归各厂商所有 |
| [agent-hud-open](https://github.com/jazzenchen/agent-hud-open) | Apache-2.0 | Bot 形体、动作算法与品牌参数移植自其 `Sources/AgentHUDDesktop/Bots/`，原许可见 [`LICENSE-agent-hud-open`](src/renderer/src/patterns/model-bot/LICENSE-agent-hud-open) |

## 随包技能与内置资源

| 组件 | 许可 | 说明 |
| --- | --- | --- |
| [Anthropic Agent Skills](https://github.com/anthropics/skills)（`dbd4588`） | Apache-2.0 | `frontend-design`、`theme-factory`、`canvas-design`、`algorithmic-art` 原样收录在 `resources/skills/artifact/official/`（各附原 `LICENSE.txt`） |
| [OpenAI Codex](https://github.com/openai/codex)（`c2d5ea52`） | Apache-2.0 | 系统提示 Frontend tasks 段落摘录在 `resources/skills/artifact/official/openai-codex-frontend/` |
| [open-design](https://github.com/nexu-io/open-design)（`e03d5c23`） | Apache-2.0（部分改编自 [refero_skill](https://github.com/referodesign/refero_skill)，MIT） | 10 份 craft 原文在 `resources/skills/artifact/official/open-design-craft/`；`src/main/artifact-lint.ts` 参考其检查规则改写 |
| [Vercel Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines)（`434b7f91`） | MIT | 原文在 `resources/skills/artifact/official/vercel-web-interface-guidelines/` |
| [three.js](https://threejs.org)（`0.186.1`）与 `helvetiker_bold.typeface.json` | MIT / MgOpen | 打包为 `resources/skills/artifact/vendor/three.min.js`，许可见同目录 `LICENSE-three.txt` 与 `LICENSE-mgopen-fonts.txt` |
| [ripgrep](https://github.com/BurntSushi/ripgrep)（`rg.exe` 15.2.0）与 [fd](https://github.com/sharkdp/fd)（`fd.exe` 10.5.2） | Unlicense / MIT / Apache-2.0 | 随包搜索二进制，在 `resources/search-tools/` |

## 移植代码与随包插件

| 组件 | 许可 | 说明 |
| --- | --- | --- |
| [T3 Code](https://github.com/pingdotgg/t3code) | MIT，Copyright (c) 2026 T3 Tools Inc. | 左栏、右栏与输入框结构复刻于 [`src/renderer/src/t3/`](src/renderer/src/t3/)（去除 Tailwind/base-ui，接入砚 store 与 `src/renderer/src/ui/`），许可见 [`src/renderer/src/t3/LICENSE`](src/renderer/src/t3/LICENSE) |
| [shadcn/ui](https://github.com/shadcn-ui/ui)（Base Nova 控件样式） | MIT，Copyright (c) 2023 shadcn | 样式已并入 `src/renderer/src/ui/` 原语层（`ui.css`、`Controls.css`），许可见 [`LICENSE-shadcn-ui`](src/renderer/src/ui/LICENSE-shadcn-ui) |
| [coss ui](https://github.com/cosscom/ui)（`30e2d2bc`） | MIT，Copyright (c) 2025 coss.com and Origin UI | Button、Switch、Select、Slider、SegmentedControl、Input、Frame、Progress、Kbd、Alert、Badge 收录于 [`src/renderer/src/ui-coss/`](src/renderer/src/ui-coss/)（基于 `@base-ui/react` 与 Tailwind CSS，颜色映射到砚的令牌），目前用于外观、会话、通知、权限、源代码管理、关于、快捷键、浏览器、项目、手机与远程设置页，许可见 [`src/renderer/src/ui-coss/LICENSE`](src/renderer/src/ui-coss/LICENSE) |
| [Beautiful UI](https://github.com/TurboKach/ai-native-react-components)（`05dab2d`） | MIT，Copyright (c) 2026 Turbo | Orbit 像素环适配到消息流过程行，许可见 [`LICENSE-beautiful-ui`](src/renderer/src/ui/LICENSE-beautiful-ui) |
| [Rare UI](https://rareui.com) Grid Reveal（`swamimalode07/rare-ui`） | MIT + Commons Clause + 署名要求 | 改写为 [`GridReveal.tsx`](src/renderer/src/ui/GridReveal.tsx)，许可见 [`LICENSE-rare-ui`](src/renderer/src/ui/LICENSE-rare-ui) |
| DeepSeek Harness（`file-link.ts`，`ddefc45fbc`） | MIT | 本地 Markdown 文件链接解析逻辑适配至 [`src/shared/links.ts`](src/shared/links.ts) |
| [ego-lite](https://github.com/citrolabs/ego-lite)（`aecc583`） | MIT | 键鼠与滚动驱动移植至 [`src/main/browser/driver/`](src/main/browser/driver/)，许可见 [`LICENSE-ego-lite`](src/main/browser/driver/LICENSE-ego-lite) |
| [Browser Cookie Bridge](https://github.com/apoorvdarshan/browser-cookie-bridge) | MIT，Copyright (c) 2026 Apoorv Darshan | 适配至 `resources/browser-cookie-bridge/` 与 `src/main/browser/cookie-bridge.ts`（仅留用户触发的一次性导入），许可见 [`LICENSE`](resources/browser-cookie-bridge/LICENSE) |
| [commandcode-proxy](https://github.com/MAXeaglet/commandcode-proxy)（`972828a`） | MIT，Copyright (c) 2026 MAXeaglet | 随包插件 [`integrations/commandcode-proxy/`](integrations/commandcode-proxy/)，附原 `LICENSE` |
| [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) | MIT | 随包桌宠插件 [`integrations/desktop-pet/`](integrations/desktop-pet/) |

## 其它运行时依赖

- `@noble/post-quantum` 0.8.2（桌面、网页和 MCP 的 ML-KEM-1024），MIT，Copyright (c) 2024 Paul Miller (https://paulmillr.com)。

| 组件 | 许可 |
| --- | --- |
| 内置 pi 运行时（`resources/pi-runtime/`，基于 [pi-mono](https://github.com/badlogic/pi-mono) / [`Yu-DaTouX/pi`](https://github.com/Yu-DaTouX/pi)） | MIT |
| Electron、React、Zustand、CodeMirror 6、xterm.js、ProseMirror、`@dnd-kit/*`、`virtua`、`proper-lockfile`、`react-markdown`、`remark-*`、`rehype-*`、`turndown`、`dequal`、`ws`、`electron-updater`、`node-pty` | MIT（各见包内声明） |
| `@modelcontextprotocol/client` / `server` / `node` | Apache-2.0（早期代码为 MIT） |
| `@ff-labs/fff-node` 及原生绑定 `ffi-rs` / `@yuuang/ffi-rs-*`（文件与内容搜索） | MIT |
| `react-aria` / `react-aria-components`、`@pierre/diffs`、`pdfjs-dist`（PDF.js）、`@mozilla/readability` | Apache-2.0 |
| [pele](https://github.com/obsidianmd/pele)（Mermaid 渲染） | MIT |
| [DOMPurify](https://github.com/cure53/DOMPurify) | MPL-2.0 或 Apache-2.0 |
| [LinkeDOM](https://github.com/WebReflection/linkedom)、`qrcode.react` | ISC |
| [unbash](https://github.com/webpro-nl/unbash)（命令检查用的 bash 语法解析，打包在 `resources/pi-extensions/generated/unbash.mjs`） | ISC |
| highlight.js（经 `lowlight`、`rehype-highlight`） | BSD-3-Clause |
| KaTeX（含字体，按需加载） | MIT |
| `tar` | BlueOak-1.0.0 |
| [rrweb](https://github.com/rrweb-io/rrweb)（`@rrweb/record` 与 `rrweb-player`） | MIT，原许可见 [`resources/friction-player/LICENSE-rrweb`](resources/friction-player/LICENSE-rrweb) |

## 按需下载的组件

| 组件 | 许可 | 说明 |
| --- | --- | --- |
| [Git for Windows](https://gitforwindows.org/)（PortableGit） | GPL-2.0 及所含组件各自许可 | **不随包分发**；用户确认后按需下载并校验 SHA-256，仅在缺少系统 Git 时使用 |
| [open-design](https://github.com/nexu-io/open-design)（`design-systems/`） | Apache-2.0 | **不随包分发**；`yan artifact style --remote <id>` 从固定提交 `61ab0f2a` 按需下载参考文件 |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | MIT | **不随包分发**；启用 `voice-input` 语音插件后按需下载二进制与模型 |
| [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp)（`0.6.0`）与 [koffi](https://koffi.dev/)（`3.5.0`） | MIT | **不随包分发**：`voice-input` 插件在用户确认后从 npm 下载，按 sha512 校验 |
| [SenseVoice Small](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)、[Qwen3-ASR 0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B)（GGUF 转换版来自 [handy-computer](https://huggingface.co/handy-computer)） | [FunASR Model License 1.1](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE) / Apache-2.0 | **不随包分发**：用户选用后按固定提交下载、校验 SHA-256，存入本机共享目录 `%LOCALAPPDATA%\yan-speech` |
| [Cua Driver](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.73.7)（`0.73.7`） | MIT | **不随包分发**。Windows x64 的电脑操作按需下载并校验驱动，保留 LICENSE 和第三方声明。 |

## Android 应用

随 APK 分发：

| 组件 | 许可 |
| --- | --- |
| React Native / Hermes、`@noble/ciphers` / `@noble/curves` / `@noble/hashes`、`react-native-keychain`、`react-native-svg`、`react-native-webview`、`react-native-safe-area-context`、`react-native-get-random-values` | MIT |
| AndroidX（`window` / `activity` / `camera:*`） | Apache-2.0 |
| [ZXing Android Embedded](https://github.com/journeyapps/zxing-android-embedded) / [ZXing Core](https://github.com/zxing/zxing)（配对扫码） | Apache-2.0 |

完整许可文本随各自分发包一起保留；升级或增删依赖时同步核对本表。
