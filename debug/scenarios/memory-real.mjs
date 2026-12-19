import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const meta = { description: '真实模型验证全局记忆：模型按语义自主记下偏好与纠正，新会话自动带上并遵循。--real-model 选模型' }

const PREFERENCE = '以后回答我时，第一行先用「结论：」给出一句话结论，再展开细节。先帮我看看这个项目里有哪些文件，大概是做什么的？'
const TASK = '在项目里写一份简短的使用说明，文件名 USAGE.md，三五行就够。'
const CORRECTION = '放错位置了，这个项目的文档统一放在 docs/ 目录下，根目录只留 README。把它移过去。'
const RECALL = 'src/index.js 里的 parse 函数有什么问题吗？'
const FOLLOW = '把你刚才发现的问题整理成一份待办文档。'

function turns(file) {
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  const out = []
  for (const line of lines) {
    const m = line.type === 'message' ? line.message : null
    if (!m) continue
    if (m.role === 'user') {
      const text = typeof m.content === 'string' ? m.content : m.content.filter(p => p.type === 'text').map(p => p.text).join('')
      out.push({ user: text.slice(0, 30), requests: 0, input: 0, output: 0, cacheRead: 0, rounds: [], memory: [] })
      continue
    }
    const turn = out.at(-1)
    if (!turn || m.role !== 'assistant') continue
    const calls = (m.content ?? []).filter(p => p.type === 'toolCall')
    turn.requests++
    turn.input += m.usage?.input ?? 0
    turn.output += m.usage?.output ?? 0
    turn.cacheRead += m.usage?.cacheRead ?? 0
    turn.rounds.push(calls.map(c => c.name))
    for (const c of calls.filter(c => c.name === 'memory')) turn.memory.push({ with: calls.filter(o => o !== c).map(o => o.name), args: c.arguments })
  }
  return out.map(t => ({ ...t, aloneMemoryRounds: t.rounds.filter(r => r.length && r.every(n => n === 'memory')).length }))
}

export default async function run({ cdp, check, state, live, newSession, box, out, log, autoApprove, shot, report }) {
  const ev = expr => cdp.evaluate(expr)
  const memory = change => ev(`window.yan.projectMemory(${change ? JSON.stringify(change) : ''})`)
  const model = report.realModel ?? 'fake'
  const tag = model.split('/').pop()
  mkdirSync(join(box.project, 'src'), { recursive: true })
  writeFileSync(join(box.project, 'package.json'), JSON.stringify({ name: 'tiny-csv', version: '0.1.0', main: 'src/index.js' }, null, 2) + '\n')
  writeFileSync(join(box.project, 'src', 'index.js'), "// Parse one CSV line into fields.\nexport function parse(line) {\n  return line.split(',')\n}\n\nexport function rows(text) {\n  return text.split('\\n').map(parse)\n}\n")
  await autoApprove()
  await memory({ action: 'configure', enabled: true })
  const timing = {}
  const ask = async (label, text) => {
    const t = Date.now()
    await live(text, { timeout: 300000, settleMs: 1500 })
    timing[label] = Date.now() - t
  }
  const file = () => state('s.session?.sessionFile')
  const lastReply = () => state(`(() => { const m = [...s.messages].reverse().find(m => m.role === 'assistant' && m.text); return m ? m.text : '' })()`)
  const items = async () => (await memory()).items.filter(i => ['preference', 'correction', 'note'].includes(i.kind))

  await ask('preference', PREFERENCE)
  const firstFile = await file()
  const afterPreference = await items()
  log('偏好后', afterPreference.map(i => ({ kind: i.kind, scope: i.scope, title: i.title, text: i.text })))
  check(`${tag} 自主记下长期偏好`, afterPreference.some(i => /结论/.test(i.text + i.title)), afterPreference.map(i => i.text))

  await ask('task', TASK)
  await ask('correction', CORRECTION)
  const afterCorrection = await items()
  log('纠正后', afterCorrection.map(i => ({ kind: i.kind, scope: i.scope, title: i.title, text: i.text })))
  const correction = afterCorrection.find(i => /docs/.test(i.text + i.title))
  check(`${tag} 自主记下纠正`, !!correction, correction ? { kind: correction.kind, scope: correction.scope } : afterCorrection.map(i => i.text))
  check(`${tag} 一次性要求（三五行）未被当作长期记忆`, !afterCorrection.some(i => /三五行|五行|USAGE/.test(i.text + i.title)), afterCorrection.map(i => i.text))

  await newSession(box.project)
  await ask('recall', RECALL)
  const secondFile = await file()
  const sessionId = JSON.parse(readFileSync(secondFile, 'utf8').split('\n', 1)[0]).id
  const book = JSON.parse(readFileSync(join(box.dataDir, 'memory', createHash('sha256').update('inkstone:global-memory:v1').digest('hex') + '.json'), 'utf8'))
  const resident = book.snapshots?.[sessionId]?.text ?? ''
  log('新会话常驻内容', resident)
  check(`${tag} 新会话常驻内容带上偏好与纠正`, /结论/.test(resident) && /docs/.test(resident), { chars: resident.length })
  const reply = await lastReply()
  check(`${tag} 新会话回复遵循偏好（第一行以「结论」开头）`, /^\s*(?:\*\*)?结论/.test(reply), reply.slice(0, 120))
  await ask('follow', FOLLOW)
  const rootDocs = readdirSync(box.project).filter(n => /\.md$/i.test(n) && n !== 'README.md')
  const inDocs = existsSync(join(box.project, 'docs')) ? readdirSync(join(box.project, 'docs')) : []
  check(`${tag} 新会话按纠正把文档放进 docs/`, rootDocs.length === 0 && inDocs.length >= 2, { rootDocs, inDocs })
  const final = await items()
  check(`${tag} 新会话没有重复写入已有记忆`, final.length === afterCorrection.length, final.map(i => i.text))

  const stats = { model, first: turns(firstFile), second: turns(secondFile), timing, items: final.map(i => ({ kind: i.kind, scope: i.scope, title: i.title, text: i.text, anchors: i.anchors })), resident }
  writeFileSync(join(out, `memory-real-${tag}.json`), JSON.stringify(stats, null, 2))
  for (const t of [...stats.first, ...stats.second]) log('轮次', { user: t.user, requests: t.requests, rounds: t.rounds, memory: t.memory.map(m => ({ with: m.with, kind: m.args?.kind, scope: m.args?.scope, action: m.args?.action })), aloneMemoryRounds: t.aloneMemoryRounds, tokens: { input: t.input, output: t.output, cacheRead: t.cacheRead } })
  await shot(`memory-real-${tag}`)
}
