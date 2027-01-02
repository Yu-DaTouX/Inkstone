# 工作流：用脚本编排子 Agent

把 JS 编排脚本存为文件后执行 `yan workflow run --file .tmp/run.js [--args '{...}']`，宿主后台运行，成功时通知 `return` 值，失败时通知错误；主动 `stop` 不发完成通知。不要 sleep 或轮询；继续做不依赖它的事，或结束本轮。先查清文件或任务清单再并行派发。

## 语法与最小示例

- **首条语句**为纯字面量 `export const meta = { name, description?, phases? }`（不可用变量、函数调用、展开或带 `${}` 的模板字符串；`phases` 与 `phase()` 标题一致）。
- 支持顶层 `await` 与可 JSON 序列化 `return`。**禁止** `import` / `import()`、`Date.now()`、`Math.random()`、无参 `new Date()` / `Date()`（需要时间/种子从 `args` 传入，保证续跑重放一致）。

```js
export const meta = {
  name: 'audit-routes',
  description: '逐个审计路由鉴权并对抗复核发现',
  phases: ['侦察', '审计', '复核']
}

const FINDINGS = {
  type: 'object',
  required: ['findings'],
  properties: {
    findings: { type: 'array', items: { type: 'object', required: ['text', 'where'], properties: { text: { type: 'string' }, where: { type: 'string' } } } }
  }
}
const VERDICT = { type: 'object', required: ['refuted', 'why'], properties: { refuted: { type: 'boolean' }, why: { type: 'string' } } }

phase('侦察')
const files = await listFiles('src/routes', '**/*.ts')

phase('审计')
const audits = await pipeline(files, (file) =>
  agent(`审计 ${file} 是否缺鉴权，给出 文件:行 证据`, { label: file, readOnly: true, schema: FINDINGS })
)

phase('复核')
const claims = audits.filter(Boolean).flatMap((a) => a.findings)
const verdicts = await pipeline(claims, (c) =>
  parallel(['正确性', '边界与异常', '安全'].map((angle) =>
    agent(`从「${angle}」设法证明结论是错的：${c.text}（${c.where}）。拿不准按驳倒处理。`, { label: `复核 ${c.where}`, readOnly: true, schema: VERDICT })
  ))
)
log(`${claims.length} 条发现已复核`)
return claims.filter((c, i) => (verdicts[i] ?? []).filter((v) => v && v.refuted === false).length >= 2)
```

## 全局 API 与选项

| 全局 | 签名与要点 |
| --- | --- |
| `agent(prompt, opts)` | 派子 Agent；合法选项：`label`、`model`、`thinking`、`readOnly`、`mcp`、`isolation`（`'worktree'\|'none'`，只有 `'worktree'` 与 `readOnly: true` 互斥）、`timeoutMinutes`（1–60，到点仅提醒主会话，不停止子代理）、`goal`/`deliverables`/`sources`/`boundary`、`images`（写法同 `yan subagent` 的 `--images`，图1 按运行启动时算）、`schema`（无 `stallMs`）。 |
| `model(prompt, opts)` | 无工具直调一次模型（批量翻译/摘要/分类）；合法选项：`model`、`system`、`thinking`（默认 off）、`schema`、`label`、`timeoutMinutes`（1–30，默认 5）、`retries`（0–5，默认 1，仅重试超时/限流/5xx）。 |
| `readText` / `writeText` / `listFiles` | 读写列项目目录内文件（单文件 ≤ 4MB，禁止 `..`/项目外路径/`.git`/符号链接逃逸）。 |
| `parallel(tasks)` / `pipeline(items, fn)` | 单次上限 1000 项；失败或被停返回 `null`，消费前先 `.filter(Boolean)`。直接 `await agent()`/`model()` 失败会抛错中止运行。 |
| `phase(title)` / `log(text)` / `args` | 阶段分组、进度说明、`--args` 解析后的 JSON。 |

## Schema、限额与续跑

- **Schema 白名单**：`type`（object/array/string/number/integer/boolean/null）、`required`、`properties`、`items`、`enum`、`const`、`additionalProperties`、`nullable`、`anyOf`/`oneOf`/`allOf`、`minLength`/`maxLength`、`minItems`/`maxItems`、`minimum`/`maximum`、`exclusiveMinimum`/`exclusiveMaximum`、`description`、`title`。其他关键字（如 `pattern`、`format`、`$ref`）会直接报错不启动，需要时在脚本里自己检查。指定 `schema` 时，最终回复只交一个符合要求的 `json` 代码块，不附普通报告。`agent()` 校验失败最多自动续接 3 次，`model()` 不续接。
- **限额与并发**：单次最多 200 个 `agent()`、5000 个 `model()`、1000 项 `parallel`/`pipeline`；默认并发 8（`--concurrency` ≤ 200，不占手动子代理的 24 个名额，实际按可用内存放行；`--model-concurrency` ≤ 32；超出 `yan subagent list` 的 `memory.room` 须先问用户再加 `--confirm-memory`）。运行中不能向用户提问；worktree 不在脚本内合并，结束后由主会话 `yan subagent merge` / `discard`。
- **续跑（`yan workflow resume --id <ID>`）**：`agent()` 按序号、提示词和选项（除 `label`、`timeoutMinutes`）重放——如依次派了 A、B、C、D，B 失败或变动，则 A 直接复现缓存，B、C、D 全部重跑；`model()` 无副作用，按提示词和选项（除 `label`、`timeoutMinutes`、`retries`）逐项复用成功结果。

## 常用模式与汇报

- **一项一代理**：先侦察出具体清单，再 `pipeline` 逐项窄任务，结论带 `文件:行`。
- **对抗复核投票**：重要结论派 3 名不同角度（可换模型）只读复核者设法证伪，多数未驳倒才保留。
- **连续两轮没有新发现**：循环查找并把已见/已否列表传入下一轮，连续两轮无新增即停。
- **多角度出方案**：并行多视角方案，再由只读代理比较综合。
- **改到检查通过**：检查 → 按文件拆分写入（冲突用 `isolation: 'worktree'`）→ 复查，两轮无进展即停。
- **完整性检查**：收尾派只读代理核对漏项、未读来源与未验证说法。
- 规模随用户措辞调整；汇报正文给结论与待决项，补充说明标注覆盖范围与未复核项，部分失败不得称成功。
