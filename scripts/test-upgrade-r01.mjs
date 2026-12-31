import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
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
const applied = await current.applyPiProfile(p.id, 'global', '', opts)
assert.ok(applied.ok, applied.error)
assert.equal((await current.listPiProfiles('', opts)).active.global.id, p.id)
const library = join(root, 'agent-profiles.json')
const side = join(root, 'agent-profiles-applied.json')
const read = async file => JSON.parse(await readFile(file, 'utf8'))
const { applied: embedded } = await read(side)
await writeFile(library, JSON.stringify({ ...await read(library), applied: embedded }))
await rm(side)
assert.equal((await current.listPiProfiles('', opts)).active.global.id, p.id)
assert.deepEqual((await read(side)).applied, embedded)
assert.equal((await read(library)).applied, undefined)
assert.ok((await old.savePiProfile({ ...p, id: 'user:another', name: '其他预设' }, root)).ok)
const restart = await load('pi-custom/profiles')
assert.equal((await restart.listPiProfiles('', opts)).profiles.some(x => x.id === p.id), true)
assert.ok((await restart.cancelPiProfile('global', '', opts)).ok, '退回旧版另存预设后，原套用记录仍应可撤销')
