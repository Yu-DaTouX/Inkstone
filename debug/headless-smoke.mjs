// 无头模式冒烟：假模型 + 隔离沙箱跑一轮 --yan-run，打印 result.json。
// 用法：node debug/headless-smoke.mjs [任务文本，默认 WRITES] [--build]
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildApp } from './lib/app.mjs'
import { cleanEnv, newRunDir, root } from './lib/env.mjs'
import { startFakeModel } from './lib/fake-model.mjs'
import { createSandbox, sandboxEnv } from './lib/sandbox.mjs'

const require = createRequire(import.meta.url)
const args = process.argv.slice(2)
if (args.includes('--build')) buildApp()
const prompt = args.filter((arg) => !arg.startsWith('--')).join(' ') || 'WRITES'

const fake = await startFakeModel()
const runDir = newRunDir('headless')
const box = createSandbox(runDir, { fakePort: fake.port })
const spec = join(runDir, 'task.json')
writeFileSync(spec, JSON.stringify({ prompt, cwd: box.project, model: 'fake/fake-model', timeoutSec: 180, outDir: 'out' }, null, 2))

const env = cleanEnv({ ...sandboxEnv(box, { fake: true }), YAN_TELEMETRY: '0' })
const started = Date.now()
const child = spawn(require('electron'), [root, `--yan-run=${spec}`], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
child.stdout.on('data', (chunk) => process.stdout.write(`[app] ${chunk}`))
child.stderr.on('data', (chunk) => process.stderr.write(`[app] ${chunk}`))
const code = await new Promise((done) => child.once('exit', (exitCode) => done(exitCode)))
fake.server.close()

let result = null
try { result = JSON.parse(readFileSync(join(runDir, 'out', 'result.json'), 'utf8')) } catch {}
console.log(JSON.stringify({ exitCode: code, seconds: Math.round((Date.now() - started) / 100) / 10, runDir, result }, null, 2))
process.exit(code === 0 && result?.status === 'completed' ? 0 : 1)
