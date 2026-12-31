import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { createRequire, Module } from 'node:module'
import { readFileSync, writeFileSync, readdirSync, lstatSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile, utimes, symlink } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const output = resolve('.tmp/full-audit-fixes/storage')
await mkdir(output, { recursive: true })
const run = await mkdtemp(join(output, 'run-'))
const previous = Module._extensions['.ts']
Module._extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText.replaceAll('import.meta.url', "require('node:url').pathToFileURL(__filename).href"), file)
const results = []
async function test(name, action) {
  await action()
  results.push(name)
  console.log(`PASS ${name}`)
}
try {
  const { createDataBackup, readDataBackup } = require('../src/main/data-backup.ts')
  const { restoreDataBackup } = require('../src/main/data-restore.ts')
  await test('data root pointer survives a partial disk-full write', async () => {
    const { dataRootPointerFile, writeDataRootPointer, readDataRootPointer } = require('../src/main/paths.ts')
    const control = join(run, 'control')
    writeDataRootPointer(run, control)
    const fs = require('node:fs')
    const original = fs.writeFileSync
    fs.writeFileSync = (file, data, options) => {
      if (!String(file).startsWith(dataRootPointerFile(control))) return original(file, data, options)
      original(file, data.slice(0, 4), options)
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    try {
      assert.throws(() => writeDataRootPointer(join(run, 'new'), control), { code: 'ENOSPC' })
    } finally {
      fs.writeFileSync = original
    }
    assert.equal(readDataRootPointer(control), run)
    assert.deepEqual(readdirSync(control), ['data-root.json'])
  })
  await test('session quote backup checksums and restore attachment path rebasing', async () => {
    const source = join(run, 'backup-source')
    const sessions = join(source, 'sessions')
    const yan = join(source, 'yan')
    const quote = join(yan, 'session-quotes', '20261029-fixture', 'quote.jsonl')
    await mkdir(sessions, { recursive: true })
    await mkdir(resolve(quote, '..'), { recursive: true })
    const body = '{"title":"fixture"}\n{"role":"user","text":"saved history"}\n'
    await writeFile(quote, body)
    await writeFile(join(sessions, 'fixture.jsonl'), JSON.stringify({ type: 'message', attachment: { path: quote } }) + '\n')
    const backup = await createDataBackup(run, sessions, yan)
    const { manifest } = await readDataBackup(backup.path)
    assert(manifest.files.some((entry) => entry.path === 'yan/session-quotes/20261029-fixture/quote.jsonl'))
    const restored = await restoreDataBackup(backup.path, run)
    const rebound = join(restored.path, 'pi-agent', 'yan', 'session-quotes', '20261029-fixture', 'quote.jsonl')
    assert.equal(await readFile(rebound, 'utf8'), body)
    const session = JSON.parse(await readFile(join(restored.path, 'pi-agent', 'sessions', 'fixture.jsonl'), 'utf8'))
    assert.equal(session.attachment.path, rebound)
  })
  for (const scenario of ['source-change', 'target-change', 'target-collision', 'success', 'link']) {
    await test(`migration ${scenario}: content validation and retained backup`, async () => {
      const root = join(run, scenario)
      const home = join(root, 'home')
      const appdata = join(root, 'appdata')
      const from = join(home, '.inkstone')
      const target = join(root, 'target')
      await mkdir(from, { recursive: true })
      if (scenario === 'target-collision') await mkdir(target)
      await mkdir(join(appdata, 'yan-desktop'), { recursive: true })
      await writeFile(join(from, 'note.txt'), 'old!')
      await writeFile(join(from, 'future.txt'), 'mask')
      if (scenario === 'link') {
        await mkdir(join(root, 'outside'))
        await writeFile(join(root, 'outside', 'secret.txt'), 'outside')
        await symlink(join(root, 'outside'), join(from, 'ln'), 'junction')
        await mkdir(join(from, 'skills'))
        await writeFile(join(from, 'skills', 'a.md'), 'inner')
        await symlink(join(from, 'skills'), join(from, 'inner-ln'), 'junction')
      }
      await utimes(join(from, 'future.txt'), new Date('2099-01-01'), new Date('2099-01-01'))
      await writeFile(join(appdata, 'yan-desktop', 'storage-move.json'), JSON.stringify({ target }))
      const saved = { ...process.env }
      process.env.APPDATA = appdata
      process.env.USERPROFILE = home
      process.env.HOME = home
      delete process.env.PORTABLE_EXECUTABLE_DIR
      delete process.env.YAN_PI_DIR
      delete process.env.YAN_DATA_DIR
      delete process.env.YAN_SESSIONS_DIR
      delete process.env.YAN_USER_DATA
      const file = resolve('src/main/storage-move.ts')
      const mod = new Module(file)
      mod.filename = file
      mod.paths = Module._nodeModulePaths(resolve('src/main'))
      const nativeRequire = mod.require.bind(mod)
      mod.require = (id) => id === 'node:os' ? { homedir: () => home } : nativeRequire(id)
      Module._extensions['.ts'](mod, file)
      try {
        const result = await mod.exports.runPendingStorageMove((progress) => {
          if (progress.phase === 'copy' && progress.files === 0 && scenario === 'target-collision') writeFileSync(join(target, 'note.txt'), 'external collision')
          if (progress.phase === 'verify' && scenario === 'source-change') writeFileSync(join(from, 'note.txt'), 'new!!')
          if (progress.phase === 'verify' && scenario === 'target-change') {
            writeFileSync(join(target, 'note.txt'), 'new!')
            writeFileSync(join(target, 'concurrent.txt'), 'external file')
          }
        })
        assert.equal(result.ok, scenario === 'success' || scenario === 'link', JSON.stringify(result))
                if (scenario === 'success' || scenario === 'link') {
          assert(result.leftover)
          assert.equal(await readFile(join(result.leftover, 'note.txt'), 'utf8'), 'old!')
          assert.equal(await readFile(join(target, 'note.txt'), 'utf8'), 'old!')
          if (scenario === 'link') {
            assert.equal(await readFile(join(target, 'ln', 'secret.txt'), 'utf8'), 'outside')
            assert.equal(await readFile(join(target, 'inner-ln', 'a.md'), 'utf8'), 'inner')
            assert.equal(readdirSync(join(root, 'outside')).join(), 'secret.txt')
            assert.equal(readdirSync(join(target, 'skills')).join(), 'a.md')
          }
          const pointer = JSON.parse(await readFile(join(appdata, 'yan-desktop', 'data-root.json'), 'utf8'))
          assert.equal(pointer.root, target)
        } else {
          assert.equal(await readFile(join(from, 'note.txt'), 'utf8'), scenario === 'source-change' ? 'new!!' : 'old!')
          assert.equal(lstatSync(from).isSymbolicLink(), false)
          assert.ok(result.error.includes(target))
          const expected = scenario === 'target-change' ? 'new!' : scenario === 'target-collision' ? 'external collision' : 'old!'
          assert.equal(await readFile(join(target, 'note.txt'), 'utf8'), expected)
          if (scenario === 'target-change') assert.equal(await readFile(join(target, 'concurrent.txt'), 'utf8'), 'external file')
        }
      } finally {
        process.env = saved
      }
    })
  }
  await test('data root pointer read errors must not silently select the default root', async () => {
    const { dataRootPointerFile, writeDataRootPointer, readDataRootPointer } = require('../src/main/paths.ts')
    const control = join(run, 'pointer-fault')
    writeDataRootPointer(run, control)
    const fs = require('node:fs')
    const original = fs.readFileSync
    let failed = false
    fs.readFileSync = (file, ...args) => {
      if (file === dataRootPointerFile(control) && !failed) {
        failed = true
        throw Object.assign(new Error('synthetic EIO'), { code: 'EIO' })
      }
      return original(file, ...args)
    }
    let selected
    try {
      selected = readDataRootPointer(control)
    } catch (error) {
      assert.match(error.message, /EIO/)
      return
    } finally {
      fs.readFileSync = original
    }
    assert.equal(selected, run, '读失败不能按从未迁移处理')
  })

  await writeFile(join(run, 'result.json'), JSON.stringify({ passed: results.length, results }, null, 2))
  console.log(`PASS ${results.length} scenarios; artifacts: ${run}`)
} finally {
  if (previous) Module._extensions['.ts'] = previous
  else delete Module._extensions['.ts']
}
