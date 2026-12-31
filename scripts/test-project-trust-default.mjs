import './lib/test-isolate.mjs'
import { importTestOutput } from './lib/test-bundle.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'yan-project-trust-'))
const agentDir = join(root, 'agent')
mkdirSync(agentDir)
process.env.YAN_PI_DIR = agentDir

const outfile = join(root, 'project-trust.mjs')
const mod = await importTestOutput({ entryPoints: ['src/main/project-trust.ts'], outfile, logLevel: 'error', external: ['electron'] })

const dir = agentDir
const project = join(root, 'project')
mkdirSync(project)
const settings = (value) => writeFileSync(join(dir, 'settings.json'), JSON.stringify(value === undefined ? {} : { defaultProjectTrust: value }))
const table = (value) => writeFileSync(join(dir, 'trust.json'), JSON.stringify(value))

try {
  table({})
  settings('always')
  assert.equal((await mod.trustStatus(project)).trusted, true)
  settings('ask')
  assert.equal((await mod.trustStatus(project)).trusted, false)
  settings('never')
  assert.equal((await mod.trustStatus(project)).trusted, false)
  settings(undefined)
  assert.equal((await mod.trustStatus(project)).trusted, false)

  settings('always')
  table({ [project]: false })
  const denied = await mod.trustStatus(project)
  assert.equal(denied.trusted, false)
  assert.equal(denied.entry, project)

  settings('never')
  table({ [root]: true })
  const inherited = await mod.trustStatus(project)
  assert.equal(inherited.trusted, true)
  assert.equal(inherited.entry, root)
  const realClone = join(root, 'real', 'clone')
  mkdirSync(realClone, { recursive: true })
  const linked = join(root, 'linked')
  symlinkSync(join(root, 'real'), linked, process.platform === 'win32' ? 'junction' : 'dir')
  settings(undefined)
  // 克隆后 revokeTrust 按真实路径记下不信任
  table({ [realpathSync(realClone)]: false })
  const viaLink = await mod.trustStatus(join(linked, 'clone'))
  assert.equal(viaLink.trusted, false, '经符号链接打开的克隆目录仍是不信任')
  assert.notEqual(viaLink.entry, null, '经符号链接打开时也能找到按真实路径记下的条目，自动信任不会覆盖它')
  table({ [realpathSync(linked)]: true, [linked]: true, [realpathSync(realClone)]: false })
  assert.equal((await mod.trustStatus(join(linked, 'clone'))).trusted, false, '链接路径上层的信任盖不过克隆目录自己的不信任')

  const alias = join(linked, 'clone')
  let trusted = false
  const { default: io } = await import('node:fs/promises')
  const { syncBuiltinESMExports } = await import('node:module')
  const original = io.realpath
  let injected = false
  io.realpath = async (file, ...args) => {
    if (!injected && file === alias) {
      injected = true
      throw Object.assign(new Error('synthetic EPERM'), { code: 'EPERM' })
    }
    return original(file, ...args)
  }
  syncBuiltinESMExports()
  try {
    trusted = (await mod.trustStatus(alias)).trusted
  } finally {
    io.realpath = original
    syncBuiltinESMExports()
  }
  assert.equal(injected, true)
  settings('always')
  assert.equal((await mod.trustStatus(join(linked, 'missing'))).trusted, false)
  assert.equal(trusted, false, '解析实际目录失败时不可用上层授权覆盖明确拒绝')
  table({ [realpathSync(realClone)]: true })
  assert.equal((await mod.trustStatus(join(linked, 'clone'))).trusted, true, '按真实路径信任过的目录经链接打开也算信任')
  console.log('project trust default: ok')
} finally {
  rmSync(root, { recursive: true, force: true })
}
