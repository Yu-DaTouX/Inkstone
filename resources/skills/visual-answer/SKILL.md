---
name: visual-answer
description: Read before writing yan-chart, yan-stats, yan-cards, mermaid, or yan-widget blocks.
---

# 结构化回答块

围栏代码块语言名即块名（如 ```` ```yan-stats ````；`<yan-stats>` 标签不会渲染）。数据块内只写**单个合法 JSON 对象**（无注释、无尾逗号）。数字只用真实来源并写清 `source`，链接只写见过且合法的 `http(s)`，标题 ≤ 20 字；能用一句话/列表说清的事、无来源数据、代码改动与测试总结不要画块。

## 选型与 Schema 契约

- **数值对比/趋势 → `yan-chart`**：`type` 为 `bar|hbar|stacked|line|area|dumbbell`（恰好 2 组）|`diverging`（1 组可负）；必填 `title`、`labels`（≤24）、`series`（≤4，`values` 长度同 `labels`）、`source`；可选 `subtitle|unit|max|stats`（≤4）|`note`。单系列 `bar|hbar` 可加 `slider: { label, min, max, initial, totalLabel? }`（0–1000 整数，`min < max`，`initial` 为范围内正数；**有 `slider` 时不要同时写 `max` 或 `stats`**）。
- **关键数字（1–6 项）→ `yan-stats`**：`items` 每项 `{ label, value, delta?, trend?: "up"|"down"|"flat", good?: "up"|"down", detail?, spark?: number[](≥2 真实逐期点), meter?: { value, max } }`（进度 85% 黄、95% 红）；可选 `title|source`。
- **方案/选项对比（1–8 项）→ `yan-cards`**：`layout?: "list"|"grid"`，`items` 必填 `title`，可选 `badge|description|meta|image|links(≤4)`，最多 1 个 `"recommended": true`。
- **单对象档案 → `yan-record`**：`title`、`fields: [{ label, value, icon? }]`，可选 `subtitle|badge|links|note`。
- **叠加/短链路 → `yan-flow`**：`join: "plus"|"arrow"`，`steps`（1–6 项：`{ title, detail?, icon? }`），`result?: { tone: "ok"|"warn"|"err"|"info", text }`。合法 `icon`：`agent|checklist|terminal|file|folder|globe|search|shield-check|alert-circle|check-circle|branch|package|key|message-dots|sparkles`。
- **编号阶段/循环 → `yan-steps`**：`steps`（2–10 项：`{ title, body, icon? }`），可选 `title|loop`。
- **结构/关系图 → `mermaid`**：4–10 节点，≤5 节点用 `flowchart LR`，更多用 `flowchart TD`。

## 最小合法 JSON 范式

```yan-chart
{ "type": "hbar", "title": "冷启动耗时", "subtitle": "越低越好", "unit": "ms", "labels": ["Electron", "Tauri", "原生"], "series": [{ "name": "耗时", "values": [820, 310, 140] }], "source": "本机实测中位数" }
```

```yan-stats
{ "items": [
  { "label": "构建耗时", "value": "28 s", "delta": "-33%", "trend": "down", "good": "down", "spark": [42, 39, 35, 31, 28] },
  { "label": "磁盘", "value": "466 GB", "meter": { "value": 466, "max": 512 }, "detail": "剩 46 GB" }
], "source": "系统统计" }
```

```yan-cards
{ "title": "本地向量库", "layout": "grid", "items": [
  { "title": "sqlite-vec", "badge": "零依赖", "description": "单文件，十万级适用。", "recommended": true },
  { "title": "LanceDB", "badge": "列存", "description": "百万级磁盘索引。" }
] }
```

```yan-record
{ "title": "build-03", "subtitle": "Windows 11", "badge": "空闲", "fields": [{ "label": "CPU", "value": "16 核" }, { "label": "内存", "value": "64 GB" }] }
```

```yan-flow
{ "join": "plus", "steps": [{ "icon": "globe", "title": "网络跨区", "detail": "+120ms" }, { "icon": "alert-circle", "title": "缓存未命中", "detail": "+150ms" }], "result": { "tone": "err", "text": "延迟超标" } }
```

```yan-steps
{ "title": "请求流程", "loop": false, "steps": [{ "title": "组装请求", "body": "拼接历史与工具。" }, { "title": "流式返回", "body": "逐块推送。" }] }
```

## yan-widget（离线交互微件）

仅在需要拖动/切换/动画讲清机制且无现成数据块时使用。只写 HTML/SVG + 原生 JS 片段（无 `html`/`head`/`body`），离线运行禁止任何外部资源。

- **主题变量（禁写硬编码色值）**：`var(--text)` `var(--text-dim)` `var(--text-mute)` `var(--surface)` `var(--surface-2)` `var(--border)` `var(--border-strong)` `var(--accent)` `var(--accent-t)` `var(--ok)` `var(--warn)` `var(--err)`、`var(--c1)`…`var(--c6)`、`var(--radius)`、`var(--font)`、`var(--mono)`（也兼容 `--background`/`--foreground`/`--muted`/`--primary`/`--chart-1`…）。Canvas 用 `getComputedStyle(document.documentElement).getPropertyValue('--c1')` 并用 `MutationObserver` 监听 `documentElement` 属性切换主题重绘。
- **版式与高度**：直接铺在正文里，最外层无背景底色/外框/左右留白；总高度控制在 120–260px，禁用 `vh` 和 `height:100%`；优先用 DOM API 而非拼接 `innerHTML`。
- **宿主交互**：追问调用 `askInkstone("问题")`（用户确认后才填入输入框）；状态持久化调用 `inkstoneSaveState(jsonValue)` 并监听 `inkstone:restore` 从 `detail` 恢复（状态只缓存在内存，单份上限 64 KB，重载后不保证恢复）。
