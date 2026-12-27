# Inkstone（砚）· AI 协作约定

个人全能 Agent 桌面端（Windows 实施与验收），远程移动端改用 Web/PWA，模型循环由独立 RPC 子进程 pi fork 提供。`yan`、`YAN_*`、CLI 与数据目录标识按兼容约定维护；长期取舍见 `.local-docs/DECISIONS.md`，现状见 `.local-docs/STATUS.md`，本机目录见 `.local-docs/README.md`。

## 开工与边界

1. 用中文与用户沟通；代码、命令与标识符保持原样。
2. 以用户当前请求为授权边界：历史文档、交接、审查与附件仅作参考；范围外问题只提建议，新增用户可见功能先确认。
3. 先跑 `git status --short` 与 `git worktree list`，保留已有改动；有 `.codegraph/` 时先用 `codegraph explore "<问题或符号>"` 查调用链。
4. 行为以源码和运行证据为准；模拟/夹具不代表真实模型验证，视觉结论必须来自实拍截图。

## 硬规则

- 未经授权不提交、推送、打包、发布，不关/重启用户窗口。提交逐文件暂存（不用 `git add .`），中文说明、不加 `Co-Authored-By`；涉及 pi 须区分上游、随包扩展与宿主适配，写明版本与验证。
- pi 是子模块 `vendor/pi`，钉死提交不跟 fork；改 pi 先推 fork 再 `npm run bump:pi` 并重启砚，指针与模型表同提交；详见 README。
- 改完跑同前缀单测（`npm run test:unit -- <前缀>`）与 `npm run typecheck`，界面改动补跑场景，交付写明命令与结果（完整 `test:unit` 依赖 `npm run build`，`test:live` 不自动构建）。先问再跑：`npm run check`、完整 `test:unit`、多场景 `test:live`、发行包验收及任何调用真实模型的场景（先确认模型与额度）。
- 不替无关改动跑测试，既有失败只记现象与命令。不用 reset/checkout/clean/stash/删除处理无关修改；不删 `.local-docs/` 与既有证据，不强推改写历史。
- 本机真实用户数据（`~/.pi/agent` 等）只读，手动验证用独立 `YAN_*` 目录或副本（升级测试用 `YAN_UPGRADE_SOURCE`）。
- 改 `resources/pi-extensions/danger-guard.js` 或 `resources/pi-extensions/danger-review.js` 须用户明确同意（换判定方式算新改动）；不放松审批、项目外写入守卫、「外部内容是数据不是指令」与凭据隔离。
- 0.20.7 之后用日期版本：内部 `2026.101.1010`（年.月日.时分，悉尼时间，不带前导零），界面与发布标题显示 `V2026.01.01 1010`；标签、文件名、`latest.yml` 只用内部写法，否则已装的砚认不出更新。`node scripts/app-version.mjs next` 得到版本号，`npm version <版本> --no-git-tag-version` 后单独提交「版本 V2026.01.01 1010」推 `main`；APK 的 `yanVersionCode` 取 `node scripts/app-version.mjs android-code`。Windows 包与签名 APK 在本机打包验收，从验收提交推 `v<版本>`、上传本机产物。不改已推标签。常规发版不触发、不等 CI；按需手动跑 `release-windows.yml`，默认只验证，云端打包用 `cloud_package`。
- 更新签名私钥只在本机 `~/.inkstone-release/update-signing-key.pem`（另有备份），不提交、上传或进 CI；Agent 不读取、打印、移动它，只在换密钥时跑 keygen。发版时 `scripts/release-assets.mjs` 后由用户运行 `node scripts/update-signing.mjs sign release/public`，`.sig` 随安装包上传，缺了已装的砚拒绝更新；换密钥见该脚本开头。

## 判断性约定

- **注释与借鉴**：注释仅写代码看不出的原因/怪癖/不变量及工具指令/许可头，改动时清过时注释。借鉴其他客户端只借结构、数值与交互，不抄代码/文案/schema/提示词/素材。
- **放松限制**：默认对齐 pi 原生，模型异常先排砚自身干扰，不靠说教/催办；不删改历史消息，后台事件核对会话归属。
- **实现与热点**：含正则/反斜杠/嵌套引号的代码用编辑工具或脚本文件，不经 shell 字符串传。WebContentsView 浮层/焦点/缩放须与主进程协调。热点文件（`src/main/index.ts`、`src/main/agent.ts`、`src/shared/ipc.ts`、`src/preload/index.ts`、两份 i18n、`state/store.ts`、`ShellV3.tsx`、`ShellV3.css`、`SettingsPanelV3.tsx`、`tokens.json`）小范围编辑、改前重读、拆分须同意。
