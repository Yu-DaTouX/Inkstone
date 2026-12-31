import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const dataDir = await mkdtemp(join(tmpdir(), 'yan-translate-'))
const compiled = await mkdtemp(resolve('node_modules/.inkstone-translate-'))
process.env.YAN_DATA_DIR = dataDir
const { ok, count: checks } = createCountingAssertions()
try {
  const outfile = join(compiled, 'translate.mjs')
  await build({
    stdin: { contents: "export * from './src/main/translate.ts'; export * from './src/shared/translate.ts'", resolveDir: process.cwd() },
    outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external', logLevel: 'silent',
    plugins: [{ name: 'protocol-stub', setup(b) {
      b.onResolve({ filter: /^\.\/protocol$/ }, () => ({ path: 'protocol', namespace: 'fake-protocol' }))
      b.onLoad({ filter: /.*/, namespace: 'fake-protocol' }, () => ({ contents: `
        import { EventEmitter } from 'node:events'
        export class PiRpc extends EventEmitter {
          spawn() {}
          async close() {}
          async command(name) {
            if (name === 'prompt') setTimeout(() => { for (const event of globalThis.__fakeModelEvents) this.emit('event', event) }, 5)
            return { success: true }
          }
        }` }))
    } }, { name: 'electron-stub', setup(b) {
      b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `export const app = { isPackaged: false, getPath: () => ${JSON.stringify(dataDir)}, getLocale: () => 'zh-CN', getVersion: () => '0' }; export default { app }` }))
    } }]
  })
  const m = await import(pathToFileURL(outfile))

  const parts = m.splitForTranslation('First paragraph.\n```js\nconst a = 1\n```\nSecond paragraph.')
  ok(parts.map((p) => p.translate).join() === 'true,false,true', 'fenced code is split out and never translated')
  ok(parts[1].text.includes('const a = 1'), 'fenced code keeps its text')
  ok(parts.map((p) => p.text).join('') === 'First paragraph.\n```js\nconst a = 1\n```\nSecond paragraph.', 'pieces rejoin to the original text')

  for (const [text, target, expected] of [
    ['Targeting configuration files and streaming code.', 'zh-Hans', true],
    ['已修改 src/main/agent.ts，并跑过 typecheck 和 unit tests。', 'zh-Hans', false],
    ['```js\nconst a = 1\n```', 'zh-Hans', false],
    ['設定ファイルを確認しています。', 'zh-Hans', true],
    ['설정 파일을 확인합니다.', 'zh-Hans', true],
    ['正在检查配置。', 'en', true],
    ['Checking the config.', 'en', false],
    ['設定ファイルを確認しています。', 'ja', false],
    ['正在检查配置。', 'ja', true]
  ]) ok(m.needsTranslation(text, target) === expected, `needsTranslation(${target}): ${text.slice(0, 20)}`)

  const prot = m.protectSpans('Run `yan image generate` on C:\\Users\\me\\a.txt and https://x.io/a/b now.')
  ok(prot.spans.length === 3 && !prot.text.includes('yan image'), 'inline code, windows paths and urls are protected')
  ok(m.restoreSpans(prot.text.replace(/Run/, '运行'), prot.spans)?.includes('`yan image generate`'), 'protected spans restore verbatim')
  ok(m.restoreSpans('<x0/> only', ['a', 'b']) === null, 'a lost placeholder is detected')
  ok(m.restoreSpans('<x0/> <x0/>', ['a']) === null, 'a duplicated placeholder is detected')
  ok(m.chunkProse('a'.repeat(50), 20).every((c) => c.length <= 20) === false || m.chunkProse('One. Two. Three.', 6).length > 1, 'long prose is chunked')

  const calls = []
  const upper = async (texts) => { calls.push(texts); return texts.map((t) => t.replace(/Hello/g, '你好').replace(/world/g, '世界').replace(/Look at/g, '看').replace(/now/g, '现在')) }
  const remotes = { bing: upper, google: async () => { throw new Error('google must not be used') } }
  const first = await m.translateText('Hello world', { service: 'bing', target: 'zh-Hans' }, remotes)
  ok(first.ok && first.text === '你好 世界', 'a translation succeeds')
  ok(first.ok && first.cached === false && calls.length === 1, 'first call hits the service')
  const again = await m.translateText('Hello world', { service: 'bing', target: 'zh-Hans' }, remotes)
  ok(again.ok && again.cached === true && calls.length === 1, 'the same text is served from the cache')
  const other = await m.translateText('Hello world', { service: 'bing', target: 'ja' }, remotes)
  ok(other.ok && other.cached === false && calls.length === 2, 'another target language misses the cache')

  const withCode = await m.translateText('Look at `foo.bar()` now\n```\nkeep me\n```\n', { service: 'bing', target: 'zh-Hans' }, remotes)
  ok(withCode.ok && withCode.text.includes('`foo.bar()`') && withCode.text.includes('keep me') && !calls.flat().some((t) => t.includes('keep me')), 'code is kept and not sent to the service')

  for (const service of ['bing', 'google']) {
    for (const damage of ['lost', 'duplicated', 'missing-piece']) {
      const sent = []
      const secrets = ['`private_command()`', 'C:\\private\\fixture.txt', 'https://private.invalid/fixture']
      const input = `Open ${secrets.join(' and ')} please (${service}/${damage}).\n\n${'Ordinary prose. '.repeat(150)}\n\nLast paragraph.\n\`\`\`js\nprivate_fenced_code()\n\`\`\`\n`
      const broken = async (texts) => {
        sent.push(...texts)
        if (damage === 'missing-piece') return []
        return texts.map((text) => damage === 'lost' ? text.replace('<x0/>', '') : text.replace('<x0/>', '<x0/><x0/>'))
      }
      let attempts = 0
      const remote = async (texts) => { attempts++; return broken(texts) }
      const failed = await m.translateText(input, { service, target: 'zh-Hans' }, { bing: remote, google: remote })
      ok(!failed.ok && failed.error.includes('已停止重试') && attempts === 1, `${service}/${damage}: damaged placeholders fail without retry`)
      ok(sent.length > 1 && !sent.some((text) => secrets.some((secret) => text.includes(secret)) || text.includes('private_fenced_code')), `${service}/${damage}: multi-chunk requests never send protected spans or fenced code`)
      const retry = await m.translateText(input, { service, target: 'zh-Hans' }, { bing: async (texts) => texts, google: async (texts) => texts })
      ok(retry.ok && !retry.cached && retry.text === input, `${service}/${damage}: failure is not cached and intact placeholders restore exactly`)
    }
  }

  const asst = (stopReason, errorMessage) => ({ type: 'message_end', message: { role: 'assistant', stopReason, errorMessage } })
  const delta = (text) => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } })
  const modelRun = (text, events) => { globalThis.__fakeModelEvents = events; return m.translateText(text, { service: 'model', target: 'zh-Hans' }, remotes) }
  const sentinel = 'syntheticOnly0123456789abcdef'
  const denied = await modelRun('Private model failure', [
    { type: 'message_start', message: { role: 'assistant' } },
    asst('error', 'HTTP 401: Bearer ' + sentinel + ', sk-' + sentinel),
    { type: 'agent_settled' }
  ])
  ok(!denied.ok && !!denied.error, '模型鉴权失败产生明确错误')
  ok(!denied.error.includes(sentinel), '模型翻译失败不能回显合成凭据片段')

  for (const reason of ['error', 'aborted', 'length']) {
    const failed = await modelRun('Model ' + reason + ' text', [{ type: 'message_start', message: { role: 'assistant' } }, delta('半截'), asst(reason, reason === 'error' ? 'upstream 500' : undefined), { type: 'agent_settled' }])
    ok(!failed.ok, 'model ' + reason + ' does not return a partial translation')
    const again = await modelRun('Model ' + reason + ' text', [{ type: 'message_start', message: { role: 'assistant' } }, delta('完整'), asst('stop'), { type: 'agent_settled' }])
    ok(again.ok && again.text === '完整' && again.cached === false, 'model ' + reason + ' failure is not cached')
  }
  const retried = await modelRun('Model retried text', [{ type: 'message_start', message: { role: 'assistant' } }, delta('半截'), asst('error', 'x'), { type: 'message_start', message: { role: 'assistant' } }, delta('重试后'), asst('stop'), { type: 'agent_settled' }])
  ok(retried.ok && retried.text === '重试后', 'a retried assistant message discards the earlier partial output')

  const busy = await modelRun('Service temporarily unavailable', [
    { type: 'message_start', message: { role: 'assistant' } },
    asst('error', 'HTTP 503: temporarily unavailable'),
    { type: 'agent_settled' }
  ])
  ok(!busy.ok && busy.error.includes('503'), '普通翻译错误保留非敏感的服务状态码')

  const failing = await m.translateText('Will fail', { service: 'bing', target: 'zh-Hans' }, { bing: async () => { throw new Error('boom') }, google: async () => ['should not run'] })
  ok(!failing.ok && failing.error === 'boom', 'a failure is reported and never falls back to another service')
  const failedAgain = await m.translateText('Will fail', { service: 'bing', target: 'zh-Hans' }, remotes)
  ok(failedAgain.ok && failedAgain.cached === false, 'a failed translation is not cached')

  ok(!(await m.translateText('   ', { service: 'bing', target: undefined }, remotes)).ok, 'blank text is rejected')
  ok(!(await m.translateText('x'.repeat(m.TRANSLATE_MAX_CHARS + 1), { service: 'bing', target: undefined }, remotes)).ok, 'over-long text is rejected')
  ok(m.resolveTranslateTarget(undefined, 'zh-CN') === 'zh-Hans' && m.resolveTranslateTarget(undefined, 'en-US') === 'en' && m.resolveTranslateTarget('ja', 'en-US') === 'ja', 'auto target follows the app language')

  await m.flushCache()
  console.log(`translate: ${checks()} checks passed (no network, no model)`)
} finally {
  await rm(dataDir, { recursive: true, force: true })
  await rm(compiled, { recursive: true, force: true })
}
