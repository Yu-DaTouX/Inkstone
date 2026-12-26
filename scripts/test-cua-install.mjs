import { runSuite } from './lib/test-suite.mjs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, _compile, { compileInline, tempDir }) => {
  const source = await readFile('src/main/mcp/cua-install.ts', 'utf8')
  const swap = source.slice(source.indexOf('    const from = join(stage, folder)'), source.indexOf('    return exe'))
  const { publish } = await compileInline(`
    import { rename as move, readFile, lstat, mkdtemp, rm } from 'node:fs/promises'
    import { join } from 'node:path'
    const verified = async dir => (await readFile(join(dir, 'fixture'), 'utf8').catch(() => null)) === 'valid'
    export async function publish(base, stage, fail) {
      const folder = 'driver', dest = join(base, folder), exe = join(dest, 'fixture')
      const rename = async (a, b) => {
        if (fail && a === join(stage, folder)) throw new Error('publish failed')
        return move(a, b)
      }
      ${swap}
    }
  `)
  for (const mode of ['repair', 'fail', 'concurrent', 'invalid']) {
    const root = await tempDir('inkstone-driver-')
    const stage = join(root, 'stage'), target = join(root, 'driver')
    await mkdir(join(stage, 'driver'), { recursive: true })
    await writeFile(join(stage, 'driver', 'fixture'), mode === 'invalid' ? 'bad' : 'valid')
    await mkdir(target)
    await writeFile(join(target, 'original'), 'keep')
    if (mode === 'concurrent') await writeFile(join(target, 'fixture'), 'valid')
    if (mode === 'invalid' || mode === 'fail') await assert.rejects(publish(root, stage, mode === 'fail'))
    else await publish(root, stage, false)
    if (mode === 'repair' || mode === 'concurrent') assert.equal(await readFile(join(target, 'fixture'), 'utf8'), 'valid')
    if (mode !== 'repair') assert.equal(await readFile(join(target, 'original'), 'utf8'), 'keep')
    else ok((await readdir(root)).some(name => name.startsWith('.cua-invalid-')), '损坏的非空目录隔离保留')
  }
})
