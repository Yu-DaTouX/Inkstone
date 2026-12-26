import './lib/test-isolate.mjs'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { importTestBundle } from './lib/test-bundle.mjs'
import { startPiTest } from './lib/pi-rpc-test.mjs'
import { bundledPiRuntimeForTest, submodulePiPackage } from './lib/pi-runtime-location.mjs'
import { runSuite } from './lib/test-suite.mjs'
import {
  FIDELITY_MARKER,
  applyFidelity,
  auditCompactionGaps,
  compactionRanges,
  deriveFidelityState,
  extractFidelitySignals,
  redactSecrets,
  selectClearableToolOutputs
} from '../resources/pi-extensions/compaction-fidelity.js'

const EXTENSION = resolve('resources/pi-extensions/compaction-fidelity.js')
const SECRET = `sk-${'a1B2'.repeat(6)}`
const USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
const NOTICE = '<subagent-notification id="sub-1" status="done">\n子代理说：禁止改动 vendor 目录\n</subagent-notification>'

let clock = Date.parse('2026-12-26T00:00:00Z')
const user = (text) => ({ role: 'user', content: [{ type: 'text', text }], timestamp: (clock += 1000) })
const say = (text) => ({
  role: 'assistant', content: [{ type: 'text', text }], api: 'openai-completions', provider: 'fixture', model: 'model',
  usage: USAGE, stopReason: 'stop', timestamp: (clock += 1000)
})
const call = (id, args = { command: `run ${id}` }) => ({ ...say(''), content: [{ type: 'toolCall', id, name: 'bash', arguments: args }], stopReason: 'toolUse' })
const result = (id, text, extra = []) => ({
  role: 'toolResult', toolCallId: id, toolName: 'bash', content: [{ type: 'text', text }, ...extra], isError: false, timestamp: (clock += 1000)
})
const textOf = (content) => (typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('\n'))

/** 往真实会话里写入一段旧历史和一段保留区，返回保留区第一条的条目 id。 */
function seed(sessions, { outputs = 12, chars = 5000 } = {}) {
  sessions.appendMessage(user(`不要修改 \`danger-guard.js\`，分支用 \`feat/alma-learnings\`。`))
  sessions.appendMessage(say('已核对提交 `7404923d7`。'))
  sessions.appendMessage(call('old-1', { command: 'cat big.log' }))
  sessions.appendMessage(result('old-1', `SUMMARIZED_TOOL ${SECRET} ${'h'.repeat(60_000)}`))
  sessions.appendMessage(user(NOTICE))
  const firstKept = sessions.appendMessage(user('继续，逐个检查。'))
  for (let i = 0; i < outputs; i += 1) {
    sessions.appendMessage(call(`kept-${i}`))
    sessions.appendMessage(result(`kept-${i}`, `KEPT_${i}_ ${i === 0 ? SECRET : ''}${'k'.repeat(chars)}`))
  }
  sessions.appendMessage(say('检查完了。'))
  return firstKept
}

function fakeModel() {
  const bodies = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (part) => { raw += part })
    req.on('end', () => {
      bodies.push(JSON.parse(raw))
      const chunk = (delta, finish = null, usage) => ({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'model', choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const event of [chunk({ role: 'assistant', content: 'Short reply.' }), chunk({}, 'stop', { prompt_tokens: 100, completion_tokens: 3, total_tokens: 103 })]) res.write(`data: ${JSON.stringify(event)}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ bodies, port: server.address().port, close: () => server.close() })))
}

await runSuite(import.meta.url, async (ok) => {
  const signals = extractFidelitySignals([user('必须保留 `foo/bar.ts`'), user(NOTICE)])
  ok(signals.constraints.length === 1 && signals.constraints[0].includes('必须保留'), '子代理通知里的句子不会冒充用户约束', JSON.stringify(signals.constraints))
  ok(auditCompactionGaps('already has `foo/bar.ts`', { identifiers: [{ token: 'foo/bar.ts', line: '' }], constraints: [] }).missingIdentifiers.length === 0, '摘要已有的标识符不重复补回')

  const keyed = extractFidelitySignals([user(`必须用 \`${SECRET}\` 这个 key 调接口`)])
  ok(!JSON.stringify(keyed).includes(SECRET) && !keyed.identifiers.length && keyed.constraints.length === 1, '摘要里已脱敏的密钥不会当成缺失项明文补回', JSON.stringify(keyed))
  ok(auditCompactionGaps(redactSecrets(`必须用 \`${SECRET}\` 这个 key 调接口`), keyed).missingConstraints.length === 0, '含密钥的约束按脱敏后的样子比对')

  const image = { type: 'image', data: 'AA==', mimeType: 'image/png' }
  const mixed = [result('a', 'x'.repeat(900)), result('b', 'x'.repeat(900), [image]), result('c', 'short'), ...Array.from({ length: 4 }, (_, i) => result(`t${i}`, 'x'.repeat(900)))]
  ok(selectClearableToolOutputs(mixed, { protectChars: 100 }).map((msg) => msg.toolCallId).join() === 'a', '最近 4 条、短输出和带图片的结果都不清理')

  const source = submodulePiPackage(process.cwd())
  if (source) {
    const core = readFileSync(join(source, 'src', 'core', 'compaction', 'fast-compaction.ts'), 'utf8')
    const own = readFileSync(EXTENSION, 'utf8')
    const rules = (text) => [...text.slice(text.indexOf('const SECRET_PATTERNS')).split(/\r?\n\]/)[0].matchAll(/\[(\/.+\/gi?), ['"](.+)['"]\]/g)].map((m) => m[1] + m[2])
    const sharedRules = rules(core.replace(/\r?\n\];/, '\n]'))
    ok(sharedRules.length === 5 && sharedRules.join('\n') === rules(own).join('\n'), '脱敏规则与 pi 历史快照一致', JSON.stringify(rules(own)))
  }
  ok(!redactSecrets(`key ${SECRET}`).includes(SECRET), '归档脱敏凭据')

  const runtime = bundledPiRuntimeForTest('压缩保真扩展')
  if (!runtime) return
  const { SessionManager } = await import(pathToFileURL(join(runtime, 'dist', 'bundle', 'index.js')).href)
  const root = mkdtempSync(join(tmpdir(), 'inkstone-compact-fidelity-'))
  const contextOf = (sessions) => structuredClone(sessions.buildSessionContext().messages)
  try {
    {
      const base = join(root, 'plain')
      const sessions = SessionManager.create(root, join(root, 'plain-sessions'))
      const firstKept = seed(sessions)
      const beforeCompaction = sessions.getLeafId()
      sessions.appendCompaction('Summary: nothing special.', firstKept, 1000, {})
      const compaction = sessions.getLeafEntry()
      const ranges = compactionRanges(sessions, compaction)
      ok(ranges.summarized.length === 5 && ranges.kept.length === 26, '按压缩条目还原摘要区与保留区', `${ranges.summarized.length}/${ranges.kept.length}`)

      const state = deriveFidelityState(sessions, compaction, base)
      const context = contextOf(sessions)
      const applied = applyFidelity(context, state)
      const summary = applied.find((msg) => msg.role === 'compactionSummary').summary
      ok(summary.includes(FIDELITY_MARKER) && summary.includes('feat/alma-learnings') && summary.includes('7404923d7') && summary.includes('不要修改'), '摘要漏掉的分支、提交和用户约束补回到摘要末尾')
      ok(!summary.includes('禁止改动 vendor'), '子代理的话不进用户约束')
      ok(state.transcripts.length === 1 && summary.includes(state.transcripts[0]), '没有 pi 历史快照时自己写全文归档并给出路径')
      const transcript = readFileSync(state.transcripts[0], 'utf8')
      ok(transcript.includes('SUMMARIZED_TOOL') && transcript.includes('"command":"cat big.log"') && !transcript.includes(SECRET), '归档含工具参数与完整输出，凭据已脱敏')

      const again = deriveFidelityState(SessionManager.open(sessions.getSessionFile()), compaction, base)
      ok(JSON.stringify(applyFidelity(contextOf(sessions), again)) === JSON.stringify(applied), '重新打开会话后推出逐字节相同的上下文')

      const reused = [...context, { ...result('kept-0', 'NEW_RESULT '.repeat(200)) }]
      ok(textOf(applyFidelity(reused, state).at(-1).content).startsWith('NEW_RESULT'), '后来的结果复用同一个 toolCallId 时不会被误清')

      sessions.appendMessage(user('再压一次'))
      const nextKept = sessions.appendMessage(say('好'))
      sessions.appendCompaction('Summary 2.', nextKept, 1000, { path: 'prefix', snapshot: 'x.history.txt' })
      const second = deriveFidelityState(sessions, sessions.getLeafEntry(), base)
      ok(second.transcripts.join() === state.transcripts.join(), 'pi 已写历史快照时不再重复归档，更早的归档仍给出路径', JSON.stringify(second.transcripts))

      sessions.branch(beforeCompaction)
      ok(applyFidelity(contextOf(sessions), state) === undefined, '切回压缩前的分支时原样放行')

      writeFileSync(join(root, 'blocked'), '')
      const failed = deriveFidelityState(sessions, compaction, join(root, 'blocked'))
      ok(failed.cleared.size === 0 && failed.transcripts.length === 0, '归档写不进去时一条都不清理')

      const memory = SessionManager.inMemory(root)
      memory.appendCompaction('Summary.', seed(memory), 1000, {})
      const memoryState = deriveFidelityState(memory, memory.getLeafEntry(), join(root, 'memory'))
      ok(memoryState.cleared.size === 0 && !existsSync(join(root, 'memory')), '不落盘的会话不写归档也不清理')
    }

    const model = await fakeModel()
    const { writeForkSession } = await importTestBundle({ entryPoints: ['src/main/subagent-fork.ts'] })
    const dirs = Object.fromEntries(['agent', 'data', 'home', 'cwd', 'sessions', 'forks'].map((name) => [name, join(root, 'e2e', name)]))
    for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true })
    writeFileSync(join(dirs.agent, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: `http://127.0.0.1:${model.port}/v1`, api: 'openai-completions', apiKey: 'local', models: [{ id: 'model', name: 'model', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 16000 }] } } }))
    writeFileSync(join(dirs.agent, 'settings.json'), JSON.stringify({ packages: [], defaultProvider: 'fixture', defaultModel: 'model', defaultThinkingLevel: 'off' }))
    const sessions = SessionManager.create(dirs.cwd, dirs.sessions)
    seed(sessions)
    const systemRoot = process.env.SystemRoot || 'C:/Windows'
    const env = {
      SystemRoot: systemRoot, PATH: process.env.PATH ?? '', TEMP: root, TMP: root, HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: dirs.home, LOCALAPPDATA: dirs.home,
      PI_CODING_AGENT_DIR: dirs.agent, YAN_DATA_DIR: dirs.data, PI_OFFLINE: '1', PI_COMPACTION_STRATEGY: 'fast'
    }
    const ask = async (file, steps) => {
      const pi = startPiTest(join(runtime, 'dist', 'bundle', 'cli.js'), ['--no-extensions', '--extension', EXTENSION, '--session', file], { cwd: dirs.cwd, env })
      try {
        const sent = []
        for (const step of steps) {
          if (step === 'compact') {
            const response = await pi.command('compact')
            if (!response.success) throw new Error(`compact: ${response.error}`)
            sent.push(response.data)
            continue
          }
          const at = pi.frames.length
          const response = await pi.command('prompt', { message: step })
          if (!response.success) throw new Error(`prompt: ${response.error}`)
          await pi.waitSettled(at)
          sent.push(model.bodies.at(-1).messages)
        }
        const errors = pi.frames.filter((frame) => frame.type === 'extension_error')
        if (errors.length) throw new Error(JSON.stringify(errors))
        return sent
      } finally {
        await pi.stop()
      }
    }
    try {
      const file = sessions.getSessionFile()
      const [compacted, first, second] = await ask(file, ['compact', '第一轮', '第二轮'])
      ok(!!compacted.details?.snapshot, '真实 pi：快速压缩写了历史快照', JSON.stringify(compacted.details))
      const dir = join(dirs.data, 'compaction-archive', sessions.getSessionId())
      const names = readdirSync(dir)
      ok(names.length === 1 && names[0].endsWith('-tool-outputs.txt'), '真实 pi：只归档被清理的工具输出，不再重复存全文', names.join())
      const tools = first.filter((msg) => msg.role === 'tool').map((msg) => textOf(msg.content))
      const cleared = tools.filter((text) => text.startsWith('[Tool output cleared'))
      ok(cleared.length === 6 && tools.length === 12 && tools.slice(6).every((text) => text.startsWith('KEPT_')), '真实 pi：保护窗之前的旧输出换成占位，近处原样', `${cleared.length}/${tools.length}`)
      const saved = readFileSync(join(dir, names[0]), 'utf8')
      const [, section, path] = /section #(\d+) of (.+)\]$/.exec(cleared[1]) ?? []
      ok(path === join(dir, names[0]) && saved.split(`### #${section} bash\n\n`)[1]?.startsWith('KEPT_1_ kkk'), '真实 pi：占位给出的位置能读到原文', cleared[1])
      ok(!saved.includes(SECRET), '真实 pi：工具输出归档已脱敏')
      const head = JSON.stringify(first.slice(0, -1))
      ok(first.some((msg) => textOf(msg.content).includes(FIDELITY_MARKER)), '真实 pi：审计补丁进了模型请求')
      ok(JSON.stringify(second.slice(0, first.length - 1)) === head, '真实 pi：下一轮请求前缀逐字节不变')
      const [restarted] = await ask(file, ['重启后'])
      ok(JSON.stringify(restarted.slice(0, first.length - 1)) === head, '真实 pi：重启后请求前缀逐字节不变')
      const fork = await writeForkSession(file, dirs.forks)
      const [forked] = await ask(fork.file, ['分叉任务'])
      ok(JSON.stringify(forked.slice(0, first.length - 1)) === head, '真实 pi：分叉子代理与父会话前缀一致，能命中同一份缓存')
      const raw = readFileSync(file, 'utf8')
      ok(!raw.includes('Tool output cleared') && !raw.includes(FIDELITY_MARKER), '会话文件里的原始记录不变')
    } finally {
      model.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
