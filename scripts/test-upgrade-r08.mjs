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

const old = await load('queue-persistence', true)
const id = 'partial'
await old.saveQueue({ sessionId: id, steering: [], followUp: ['尚未发送'] })
const file = join(old.QUEUE_RECOVERY_DIR, id + '.json')
const damaged = JSON.parse(await readFile(file, 'utf8'))
delete damaged.items.steering
await writeFile(file, JSON.stringify(damaged))
assert.deepEqual((await old.loadQueue(id)).followUp, ['尚未发送'])
const upgraded = await load('queue-persistence')
assert.deepEqual((await upgraded.loadQueue(id))?.followUp, ['尚未发送'])
