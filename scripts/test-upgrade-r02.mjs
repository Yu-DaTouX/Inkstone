import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { importTestOutput } from './lib/test-bundle.mjs'

const root = process.env.YAN_DATA_DIR
const base = 'a049e3951680ae4b7040b93d7307d987d62a67c3'
let n = 0
function load(path, old = false) {
  return importTestOutput({
    entryPoints: [resolve('src/main/' + path + '.ts')], outfile: join(root, 'mod-' + n++ + '.mjs'),
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)" },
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

const old = await load('pi-custom/profiles', true)
const current = await load('pi-custom/profiles')
const opts = { dataDir: root, agentDir: process.env.YAN_PI_DIR }
const p = { id: 'user:r', name: '旧预设', appendSystem: '原有的指令', defaultThinkingLevel: 'high' }
assert.ok((await old.savePiProfile(p, root)).ok)
assert.ok((await old.applyPiProfile(p.id, 'global', '', opts)).ok)
const path = join(opts.agentDir, 'APPEND_SYSTEM.md')
const original = await readFile(path, 'utf8')
assert.ok(original.includes(p.appendSystem))
const applied = await current.applyPiProfile(p.id, 'global', '', opts)
assert.ok(applied.ok, applied.error)
// 恢复“已写 applied，尚未追加”断点，两次套用使用相同设置，无需改 settings。
await writeFile(path, original)
const restart = await load('pi-custom/profiles')
assert.ok((await restart.cancelPiProfile('global', '', opts)).ok)
assert.equal(await readFile(path, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; return null }), original)
