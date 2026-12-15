---
name: playbook
description: Save or run reusable workflows.
---

# 办事模板

办事模板即用户自存的 `SKILL.md`（经 `yan skill save` 保存，新会话生效；`yan capabilities search` 可查，id 形如 `skill:<名称>`，旧版迁移名为 `playbook-…`）。

## 1. 存成模板

只在事情已做成且以后会复用时主动提议。调用 `yan skill save` 前先展示待保存内容并征得同意；用户已明确同意这份内容则不必重复问。保存或覆盖仍须用户在宿主面板批准。

- 整理：目标、输入、产出、按序步骤，每步标明影响等级：**只读** / **会改东西**（写清文件范围，可变对象用 `<占位>`）/ **会对外发出**（写清对象与内容，执行前必确认）。
- 写入 `skill.json` 后执行 `yan skill save --request-file skill.json`：
  - `name`：小写字母/数字/连字符英文短名；`description`：写清做什么与触发时机；`body`：完整 Markdown 正文。
  - 同名已存在时先问用户是否覆盖，同意后加 `"replace": true`。
- 保存后告知用户名称、步骤概要，且下次新会话生效。

## 2. 按模板办事

1. 用 `yan skill read --id skill:<名称>` 读全文；将 `<占位>` 替换为本次对象，查不到就问不猜。
2. 只读和「会改东西」按模板范围执行；「会对外发出」先告知对象和内容并获确认再发；不做模板范围外的事。
3. 完成后汇报实际改动；模板有误或过时则建议更新，不悄悄改做法。
