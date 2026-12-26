import './lib/test-isolate.mjs'
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import shellFallback, { needsPipefail, registerPowerShellEnvFix } from '../resources/pi-extensions/shell-fallback.js'

function fakePi(active) {
  const handlers = {}
  let applied = null
  return {
    on: (event, fn) => { handlers[event] = fn },
    getActiveTools: () => active,
    setActiveTools: (names) => { applied = names },
    fire: (event) => handlers[event]?.(),
    get applied() { return applied },
    hasHandler: (event) => !!handlers[event]
  }
}

delete process.env.YAN_SHELL
const idle = fakePi(['read', 'bash', 'edit', 'write'])
shellFallback(idle)
assert.equal(idle.hasHandler('before_agent_start'), false, '有 bash 时不注册任何钩子')

process.env.YAN_SHELL = 'powershell'
const pi = fakePi(['read', 'bash', 'edit', 'write'])
shellFallback(pi)
pi.fire('before_agent_start')
assert.deepEqual(pi.applied, ['read', 'edit', 'write', 'powershell'])

const done = fakePi(['read', 'edit', 'write', 'powershell'])
shellFallback(done)
done.fire('before_agent_start')
assert.equal(done.applied, null)

const objects = fakePi([{ name: 'read' }, { name: 'bash' }])
shellFallback(objects)
objects.fire('before_agent_start')
assert.deepEqual(objects.applied, ['read', 'powershell'])

const registered = []
const spawned = []
const core = {
  createPowerShellToolDefinition: (cwd, options) => ({
    name: 'powershell',
    execute: async () => { spawned.push({ cwd, ...options?.spawnHook?.({ command: 'x', cwd, env: { PATH: 'a' } }) }); return 'ok' }
  })
}
registerPowerShellEnvFix({ registerTool: (tool) => registered.push(tool) }, core, { fixEnv: (env) => ({ ...env, FIXED: '1' }) })
assert.equal(registered.length, 1)
assert.equal(registered[0].name, 'powershell')
await registered[0].execute('id', {}, undefined, undefined, { cwd: 'C:/work' })
assert.equal(spawned[0].cwd, 'C:/work')
assert.equal(spawned[0].env.FIXED, '1')

assert.equal(needsPipefail('/usr/bin/grep foo a.txt | tail -n 5'), false, '带路径的 grep 不应误加 pipefail')

delete process.env.YAN_SHELL
if (process.platform === 'win32') {
  const dir = mkdtempSync(join(tmpdir(), 'yan-shell-fallback-pwsh-'))
  const previousPath = process.env.PATH
  try {
    process.env.PATH = dir
    writeFileSync(join(dir, 'pwsh.exe'), '')
    const guarded = fakePi([])
    guarded.on = (event, fn) => { guarded[event] = fn }
    await shellFallback(guarded)
    const legacy = { toolName: 'bash', input: { command: 'powershell -NoProfile -File a.ps1' } }
    assert.equal(guarded.tool_call(legacy), undefined, '不再硬禁 PowerShell 5.1')
    const cmdlet = { toolName: 'bash', input: { command: 'Get-ChildItem src' } }
    assert.equal(guarded.tool_call(cmdlet), undefined, '不再事前拦截 bash 里的 PowerShell 命令（交由 bash 报错）')
    const conflict = { toolName: 'bash', input: { command: 'pwsh -Command "Write-Output $env:PATH"' } }
    assert.equal(guarded.tool_call(conflict)?.block, true, '继续拦截 PowerShell 双引号变量冲突')
    const msys = { toolName: 'bash', input: { command: 'cmd /c dir' } }
    assert.equal(guarded.tool_call(msys)?.block, true, '继续拦截 MSYS 开关路径转换')
  } finally {
    process.env.PATH = previousPath
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('shell-fallback: ok')
