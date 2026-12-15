import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  await runResponseDetailTests(ok)
})

export async function runResponseDetailTests(ok) {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  const dir = await mkdtemp(join(tmpdir(), 'yan-detail-'))
  const prev = process.env.YAN_DATA_DIR
  process.env.YAN_DATA_DIR = dir
  try {
    const mod = await import('../resources/pi-extensions/response-detail.js')
    const handlers = {}
    const pi = { on: (name, fn) => { (handlers[name] ??= []).push(fn) } }
    mod.default(pi)

    const list = handlers['before_agent_start'] ?? []
    ok(list.length === 1, '注册了一个 before_agent_start handler')

    const setMode = (v) =>
      writeFile(join(dir, 'desktop.json'), JSON.stringify({ responseDetail: v }), 'utf8')

    await setMode('standard')
    const std = await list[0]({ systemPrompt: 'BASE PROMPT' })
    ok(std === undefined || std?.systemPrompt === undefined, 'standard 档不注入任何东西（提示与缓存不变）')

    await setMode('brief')
    const brief = await list[0]({ systemPrompt: 'BASE PROMPT' })
    ok(
      typeof brief?.systemPrompt === 'string' && brief.systemPrompt.startsWith('BASE PROMPT'),
      'brief 档在原提示后面追加（不覆盖）'
    )
    ok(/BRIEF/.test(brief?.systemPrompt ?? ''), 'brief 档写明了 BRIEF')
    ok(!/DETAILED/.test(brief?.systemPrompt ?? ''), 'brief 档不含 DETAILED')
    const sections = {}
    const sectioned = await list[0]({ systemPrompt: 'BASE PROMPT', systemPromptOptions: { sections } })
    ok(sectioned === undefined && /BRIEF/.test(sections.inkstone_response_detail ?? ''), '有具名分区时只写分区、不返回整段提示')

    ok(/overrides general guidance on reply length/.test(sections.inkstone_response_detail ?? ''), 'brief 档写明压过通用的长度要求')
    ok(/one to three sentences/.test(sections.inkstone_response_detail ?? ''), 'brief 档给出具体篇幅')

    await setMode('detailed')
    const detailed = await list[0]({ systemPrompt: 'BASE PROMPT' })
    ok(/DETAILED/.test(detailed?.systemPrompt ?? ''), 'detailed 档写明了 DETAILED')
    ok(/overrides "Be concise"/.test(detailed?.systemPrompt ?? ''), 'detailed 档点名压过 pi 自带的 Be concise')
    ok(/trade-offs or alternatives/.test(detailed?.systemPrompt ?? '') && /limits or caveats/.test(detailed?.systemPrompt ?? ''), 'detailed 档要求讲取舍和限制')
    ok(!/BRIEF/.test(detailed?.systemPrompt ?? ''), 'detailed 档不含 BRIEF')

    await setMode('brief')
    const switched = {}
    await list[0]({ systemPrompt: 'BASE PROMPT', systemPromptOptions: { sections: switched } })
    ok(/BRIEF/.test(switched.inkstone_response_detail ?? ''), '每轮重新读设置，会话中途换档下一轮就生效')

    await setMode('whatever')
    const dirty = await list[0]({ systemPrompt: 'BASE PROMPT' })
    ok(dirty === undefined || dirty?.systemPrompt === undefined, '脏值回落到 standard')

    await writeFile(join(dir, 'desktop.json'), '{ not json', 'utf8')
    const broken = await list[0]({ systemPrompt: 'BASE PROMPT' })
    ok(broken === undefined || broken?.systemPrompt === undefined, '设置文件坏了也不炸，按 standard 处理')

    await setMode('detailed')
    process.env.YAN_RUNNER_KIND = 'subagent'
    const subHandlers = {}
    try {
      mod.default({ on: (name, fn) => { (subHandlers[name] ??= []).push(fn) } })
    } finally {
      delete process.env.YAN_RUNNER_KIND
    }
    ok(!subHandlers['before_agent_start'], '子智能体给主智能体写报告，不受回复详细程度影响')
  } finally {
    if (prev === undefined) delete process.env.YAN_DATA_DIR
    else process.env.YAN_DATA_DIR = prev
    await rm(dir, { recursive: true, force: true })
  }
}
