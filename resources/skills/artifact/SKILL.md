---
name: artifact
description: Create, preview, attach, and export HTML artifacts (pages, posters, interactive tools, or timeline/3D videos) in Inkstone's offline sandbox.
---

# 成果工具（Artifact）

把 HTML 文件写入项目目录后，砚可在右侧面板实时预览，并支持截图检查、挂载到回复以及导出 PNG / MP4。

## 可用命令

- **预览截图**：`yan artifact preview --path <文件>`
  - 视频合成（含 `data-composition-id`）：按合成画幅逐时间点 seek 截图，返回 `sheet` 总览图路径、`samples` 单帧路径、元素越界列表与控制台报错数；可用 `--at 0,1.5,4` 指定采样秒数。
  - 普通页面：按浅色/深色与桌面（1280×800）/ 窄屏（390×844）输出整页拼版截图，并返回控制台报错数、横向溢出与外链检查结果。
- **挂到回复**：`yan artifact attach --path <文件> --description "<说明>"`
  - 同一路径内容改变后再挂载才会递增版本（v2、v3…）。
  - 加 `--inline` 可在消息流里直接内联渲染（聊天与侧栏共享同一快照）。需要把内联交互状态带到侧栏时，可调用 `window.inkstoneSaveState?.(值)`（可 JSON 序列化，上限 64 KB）并监听 `inkstone:restore`（从 `event.detail` 恢复）；状态仅缓存在内存，不持久化。
  - 子 Agent 无 `attach` 权限，在结果中给出文件路径由主会话挂载。
- **导出图片**：`yan artifact export-image --path <文件> [--out <out.png>] [--width <px>] [--height <px>] [--scale <n>] [--selector <css>]`
  - 渲染 HTML 为 PNG（主会话与可写子 Agent 均可用）。
- **导出视频**：`yan artifact export-video --path <文件> [--out <out.mp4>] [--fps 30] [--scale 1]`
  - 逐帧调用 `window.__timelines[id].seek(t)` 并通过本机 FFmpeg 编码为 H.264 MP4（主会话与可写子 Agent 均可用，支持并行/排队导出）。合成格式与 3D 写法见 `guides/video.md`。

## 离线沙箱边界

- **单文件与外链拦截**：预览与导出环境的 CSP 拦截所有外链资源（CDN 脚本、网络字体、外链图片、`fetch`、`XMLHttpRequest`、`<iframe>`）。挂载到回复时仅复制 HTML 文件本身，不含同目录外部文件，因此样式、脚本和素材需内联（`<style>`、`<script>`、内联 SVG、`data:` URI）。
- **禁用存储与原生弹窗**：`localStorage`、`sessionStorage`、cookie 会抛错；`alert` / `confirm` / `prompt`、表单提交与新窗口不可用。
- **字体**：仅可使用系统字体，网络字体会被拦截。
- **内置 three.js**：需要 3D 渲染时在 `<head>` 加入 `<script data-yan-lib="three"></script>`，砚会在预览、导出与挂载时注入内置 three.js（详见 `guides/video.md`）。
- **体积上限**：单个 HTML 文件最大 5MB。
