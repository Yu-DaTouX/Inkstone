---
name: doc-sync
description: Only when the user or project instructions (AGENTS.md / CLAUDE.md) ask to sync or update docs; skip for ordinary coding tasks.
---

# 代码改完同步文档

1. **找文档**：先读项目约定（`AGENTS.md` / `CLAUDE.md`），只在项目允许维护的文档范围内按功能名/命令名/文件名搜索；不硬造新文档（需要时先问用户），不更新项目禁止维护的文档。
2. **时机**：本轮代码改动全部完成后按实际结果统一更新一次，不写中途放弃的方案。
3. **口径**：区分**已实现**、**未完成/限制**与**建议**；不借文档回填批准新需求。已实现说明与代码冲突时按代码同步并明示冲突；授权/协作规范/用户决定不得因代码不同而改写，应直接报告冲突。已删功能同步清除入口与死链。
4. **汇报**：分两段说明「代码改了什么」与「文档改了什么」；无需同步时明说。
