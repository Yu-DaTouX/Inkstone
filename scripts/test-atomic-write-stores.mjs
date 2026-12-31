import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildTest, deferred, runSuite } from './lib/test-suite.mjs'

// 只截住沙盒中这一笔写入，读者和下一笔写入都走真实文件系统。
async function interruptWrite(file, save, next) {
  const original = await fs.readFile(file, 'utf8')
  const partial = deferred()
  const resume = deferred()
  const open = fs.open
  fs.open = async (path, ...args) => {
    const handle = await open(path, ...args)
    if (String(path).startsWith(`${file}.`) && path.endsWith('.tmp')) {
      fs.open = open
      syncBuiltinESMExports()
      const write = handle.writeFile.bind(handle)
      handle.writeFile = async (data) => {
        await write(data.slice(0, Math.floor(data.length / 2)))
        partial.resolve()
        await resume.promise
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
      }
    }
    return handle
  }
  syncBuiltinESMExports()
  try {
    const first = save()
    await Promise.race([partial.promise, first.then(() => assert.fail('未触发写入中断'))])
    assert.equal(await fs.readFile(file, 'utf8'), original)
    const second = next()
    resume.resolve()
    const [failure, success] = await Promise.all([first, second])
    assert.equal(failure.ok, false)
    assert.match(failure.error, /ENOSPC/)
    assert.equal(success.ok, true)
    assert.deepEqual((await fs.readdir(dirname(file))).filter(name => name.startsWith(`${basename(file)}.`)), [])
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } finally {
    resume.resolve()
    fs.open = open
    syncBuiltinESMExports()
  }
}

await runSuite(import.meta.url, async (ok, _, { tempDir, withEnv }) => {
  const root = await tempDir()
  const data = join(root, 'data')
  const pi = join(root, 'pi')
  await withEnv({ YAN_DATA_DIR: data, YAN_PI_DIR: pi }, async () => {
    const load = async name => {
      const out = join(root, `${name}.mjs`)
      await buildTest(`src/main/${name}.ts`, out, { electron: true })
      return import(pathToFileURL(out).href)
    }
    const { patchSettings, getSettings, updateSettings } = await load('settings')
    await patchSettings({ theme: 'dark' })
    const disk = await interruptWrite(join(data, 'desktop.json'),
      () => patchSettings({ theme: 'light' }).catch(error => ({ ok: false, error: error.message })),
      () => updateSettings(() => ({ closeAction: 'quit' })).then(() => ({ ok: true })))
    const current = await getSettings()
    ok([current, disk].every(s => s.theme === 'dark' && s.closeAction === 'quit'), '设置写到一半磁盘满，缓存和磁盘都只接受后排的成功补丁')

    const { setApiKey, authFileInfo } = await load('credentials')
    const file = join(pi, 'auth.json')
    assert.equal((await authFileInfo()).path, file)
    assert.ok((await setApiKey('first', 'original')).ok)
    const auth = await interruptWrite(file, () => setApiKey('first', 'incomplete'), () => setApiKey('second', 'saved'))
    ok(auth.first.key === 'original' && auth.second.key === 'saved', '凭据写到一半磁盘满，原条目完整，另一写者能接手且不残留锁')
  })
})
