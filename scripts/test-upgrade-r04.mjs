import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { importTestOutput } from './lib/test-bundle.mjs'

const root = process.env.YAN_DATA_DIR
const base = 'a049e3951680ae4b7040b93d7307d987d62a67c3'
let n = 0
function load(path, old = false) {
  return importTestOutput({
    entryPoints: [resolve('src/main/' + path + '.ts')], outfile: join(root, 'mod-' + n++ + '.mjs'),
    plugins: old ? [{ name: 'legacy', setup(build) {
      build.onLoad({ filter: /\.ts$/ }, ({ path }) => {
        const file = relative(process.cwd(), path).replaceAll('\\', '/')
        if (file.startsWith('src/')) return { loader: 'ts', contents: execFileSync('git', ['show', base + ':' + file], {
          windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }
        }) }
      })
    } }] : []
  })
}

const { SubagentHistory: Old } = await load('subagent-history', true)
const { SubagentHistory } = await load('subagent-history')
const { pruneSubagentArchive } = await load('subagent-prune')
const dir = join(root, 'subagents')
const legacy = new Old(dir)
const run = { id: 'sub-r', task: '旧任务', startedAt: 1, endedAt: 2, status: 'done', review: 'none',
  parentSessionId: 'session-a', usage: { totalTokens: 23, cost: 4 }, transcript: [] }
await legacy.hide(run, root)
const history = new SubagentHistory(dir)
await history.load()
assert.equal(history.clearedUsage()[0].tokens, 23)
const prune = async () => pruneSubagentArchive(dir, { keepCount: 0, keepDays: 1, now: Date.now() + 3 * 86400000 })
const removed = await prune()
assert.deepEqual(removed, [run.id])
await history.forget(removed)
const ledger = join(dir, 'cleared-usage.json')
const damaged = (await readFile(ledger, 'utf8')).slice(0, -1)
await writeFile(ledger, damaged)
await legacy.hide({ ...run, id: 'sub-next', parentSessionId: 'session-b' }, root)
const restart = new SubagentHistory(dir)
await restart.load()
const more = await prune()
assert.deepEqual(more, ['sub-next'])
await restart.forget(more).catch(() => {})
const copies = (await readdir(dir)).filter(n => n.startsWith('cleared-usage.json'))
assert.ok((await Promise.all(copies.map(n => readFile(join(dir, n), 'utf8')))).includes(damaged), '覆盖损坏的唯一账本前必须保留可恢复原件')
