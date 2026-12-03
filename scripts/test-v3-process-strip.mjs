#!/usr/bin/env node
import './lib/test-isolate.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, normalize } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const posix = (p) => p.replace(/\\/g, '/')
const abs = (rel) => normalize(resolve(ROOT, rel))

let pass = 0
let fail = 0
function ok(cond, label, detail) {
  if (cond) {
    pass += 1
    process.stdout.write(`  ✓ ${label}\n`)
  } else {
    fail += 1
    process.stdout.write(`  ✗ ${label}  ← 实际: ${detail === undefined ? '' : JSON.stringify(detail)}\n`)
  }
}
function group(name) {
  process.stdout.write(`\n▌${name}\n`)
}

async function loadModule() {
  const outdir = await mkdtemp(join(tmpdir(), 'v3-process-strip-'))
  const outfile = join(outdir, 'process-strip.mjs')
  try {
    await build({
      entryPoints: [abs('src/renderer/src/features/session/process-strip.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      write: true,
      outfile,
      logLevel: 'silent'
    })
    return await import(pathToFileURL(posix(outfile)).href)
  } finally {
    await rm(outdir, { recursive: true, force: true })
  }
}

const tool = (id, name, extra = {}) => ({ id, name, status: 'ok', args: {}, ...extra })

function seg(id, { tools = [], thinking = '', thinkingMs, thinkingParts } = {}) {
  return {
    id,
    sourceMessageId: `m-${id}`,
    runId: null,
    thinking,
    ...(thinkingMs ? { thinkingMs } : {}),
    ...(thinkingParts ? { thinkingParts } : {}),
    thinkingLive: false,
    tools,
    texts: [],
    response: null,
    commentary: []
  }
}

const shape = (parts) => parts.map((part) => `${part.kind}:${part.ms}`).join(' ')

const { processStrip, stripEntryAt, compactStrip, STRIP_MAX_PARTS, processOperations, lastProcessFailure } = await loadModule()
const processStripParts = (segments) => processStrip(segments).parts

group('时间条：按步骤种类和耗时分段')
{
  const parts = processStripParts([
    seg('s1', { thinking: '想一下', thinkingMs: 4000, tools: [tool('r1', 'read', { startedAt: 10000, endedAt: 10400 })] }),
    seg('s2', { tools: [tool('b1', 'bash', { status: 'error', startedAt: 11000, endedAt: 13000 })] })
  ])
  ok(shape(parts) === 'think:4000 tool:1000 fail:2000', '思考、工具、失败各成一段，不足一秒按一秒', shape(parts))
}

group('时间条：等用户决定的时间单独成段')
{
  const approved = tool('b1', 'bash', { startedAt: 1000, endedAt: 16000, approval: { id: 'a', toolCallId: 'b1', kind: 'danger', tool: 'bash', title: 'rm', choice: 'once', askedAt: 1000, at: 13000 } })
  const parts = processStripParts([seg('s1', { tools: [approved] })])
  ok(shape(parts) === 'wait:12000 tool:3000', '审批等待从工具耗时里拆出来', shape(parts))
  const denied = tool('b2', 'bash', { status: 'error', denied: true, startedAt: 1000, endedAt: 3000 })
  ok(shape(processStripParts([seg('s2', { tools: [denied] })])) === 'tool:2000', '被拒绝的调用不算失败', shape(processStripParts([seg('s2', { tools: [denied] })])))
}

group('时间条：子代理与没有时间戳的调用')
{
  const parts = processStripParts([
    seg('s1', { tools: [tool('g1', 'bash', { args: { command: 'yan subagent start --brief x' }, startedAt: 1000, endedAt: 39000 }), tool('e1', 'edit')] })
  ])
  ok(shape(parts) === 'sub:38000 tool:1000', '派子代理单独着色，缺时间戳的按一秒', shape(parts))
}

group('时间条：相邻同类合并，过长时按时间分箱')
{
  const same = compactStrip([{ kind: 'tool', ms: 1000 }, { kind: 'tool', ms: 2000 }, { kind: 'think', ms: 500 }])
  ok(shape(same) === 'tool:3000 think:500', '相邻同类合成一段', shape(same))
  const many = []
  for (let index = 0; index < 400; index += 1) many.push({ kind: index % 2 ? 'tool' : 'think', ms: 1000 })
  many[201] = { kind: 'fail', ms: 1000 }
  const binned = compactStrip(many)
  ok(binned.length <= STRIP_MAX_PARTS, '段数不超过上限', binned.length)
  ok(binned.some((part) => part.kind === 'fail'), '分箱后失败仍然可见', shape(binned))
  const total = binned.reduce((sum, part) => sum + part.ms, 0)
  ok(Math.abs(total - 400000) < 1, '分箱前后总时长不变', total)
}

group('单步悬停：同色段按实际占位区分，混合段与颜色一致')
{
  const failed = tool('failed', 'bash', { status: 'error', startedAt: 1000, endedAt: 3000 })
  const missing = tool('missing', 'read', { status: 'error' })
  const success = tool('success', 'read', { startedAt: 4000, endedAt: 4330 })
  const strip = processStrip([seg('steps', { tools: [failed, missing, success] })])
  ok(strip.parts.length === 2 && stripEntryAt(strip, 0, 0.25)?.call === failed && stripEntryAt(strip, 0, 0.9)?.call === missing, '同一红色段内可以预览两条失败')
  ok(stripEntryAt(strip, 0, 0.9)?.recordedMs === null && stripEntryAt(strip, 1, 0.5)?.recordedMs === 330, '提示不把最小图示宽度当成真实耗时')
  const compacted = processStrip([seg('mixed', { tools: [success, failed] })], 1)
  ok(compacted.parts[0].kind === 'fail' && stripEntryAt(compacted, 0, 0.1)?.call === failed, '压缩的红段提示该段中的失败，颜色与详情一致')
  const thinking = processStrip([seg('thinking', { tools: [success, failed], thinkingParts: [{ text: 'plan', at: 1, ms: 1500 }] })])
  ok(shape(thinking.parts) === 'tool:1000 think:1500 fail:2000', '思考保留在原工具调用间的位置', shape(thinking.parts))
}

group('操作时间线：保留原消息归属与实测耗时')
{
  const first = tool('first-failure', 'bash', { status: 'error', startedAt: 1000, endedAt: 1340 })
  const denied = tool('denied', 'bash', { status: 'error', denied: true })
  const cancelled = tool('cancelled', 'bash', { status: 'error', cancelled: true })
  const retried = tool('retried', 'read', { status: 'error', args: { path: 'file.txt' } })
  const success = tool('success', 'read', { args: { path: 'file.txt' } })
  const rows = processOperations([
    seg('start', { tools: [first, tool('outer', 'bash'), tool('inner', 'ls', { parentToolCallId: 'outer' }), retried] }),
    seg('end', { tools: [denied, cancelled, success, tool('todo', 'todos')] })
  ])
  ok(rows.map(({ call }) => call.id).join(' ') === 'first-failure inner retried denied cancelled success', '与操作数口径一致，保留嵌套操作及原顺序')
  ok(rows[0]?.messageId === 'm-start' && rows[0]?.ms === 340 && rows.at(-1)?.messageId === 'm-end' && rows.at(-1)?.ms === null, '按各自原消息定位；耗时不以图示的 1 秒下限代替')
  ok(lastProcessFailure(rows)?.call.id === first.id, '最新失败定位跳过拒绝、取消和已成功重试的同文件操作')
}

process.stdout.write(`\n结果：${pass} 通过，${fail} 失败\n`)
if (fail > 0 || pass === 0) process.exitCode = 1
