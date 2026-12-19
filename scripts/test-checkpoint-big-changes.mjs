import './lib/test-isolate.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from '../node_modules/esbuild/lib/main.js'

// 撤回在大改动下的表现：删光项目（连 .git）、整个文件夹被删、大量改名、超过上限的大文件
const data = await mkdtemp(join(tmpdir(), 'yan-cp-big-data-'))
process.env.YAN_DATA_DIR = data
await build({ entryPoints: ['src/main/checkpoints.ts'], outfile: 'out/test/checkpoints-big.mjs', bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' })
const cp = await import(pathToFileURL(resolve('out/test/checkpoints-big.mjs')).href)

let failed = 0
const ok = (cond, name, extra = '') => {
  if (!cond) failed += 1
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? `  ${extra}` : ''}`)
}
const FILES = 400

async function walk(dir, base = dir, acc = new Map()) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    const rel = path.slice(base.length + 1).replace(/\\/g, '/')
    if (rel === '.git' || rel.startsWith('.git/')) continue
    if (entry.isDirectory()) await walk(path, base, acc)
    else acc.set(rel, createHash('sha1').update(await readFile(path)).digest('hex'))
  }
  return acc
}
const differs = (a, b) => [...a.keys(), ...b.keys()].filter((key) => a.get(key) !== b.get(key))

const made = []
async function project() {
  const dir = await mkdtemp(join(tmpdir(), 'yan-cp-big-proj-'))
  made.push(dir)
  for (let i = 0; i < FILES; i += 1) {
    await mkdir(join(dir, 'src', `m${i % 20}`), { recursive: true })
    await writeFile(join(dir, 'src', `m${i % 20}`, `f${i}.ts`), `export const v${i} = ${i}\n`)
  }
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir })
  return dir
}

{
  const dir = await project()
  const before = await walk(dir)
  const record = await cp.captureCheckpoint(dir, 's', '删库', 60_000)
  for (const name of await readdir(dir)) await rm(join(dir, name), { recursive: true, force: true })
  const preview = await cp.previewCheckpoint(dir, record.id)
  ok(preview.ok && preview.total === FILES, '删光项目：预览列出全部文件', String(preview.total))
  ok(preview.gitDirLost === true, '删光项目：提示 .git 找不回')
  const done = await cp.restoreCheckpoint(dir, record.id, 's')
  ok(done.ok && differs(before, await walk(dir)).length === 0, '删光项目：文件全部恢复')
}

{
  const dir = await project()
  const before = await walk(dir)
  const record = await cp.captureCheckpoint(dir, 's', '删文件夹', 60_000)
  await rm(dir, { recursive: true, force: true })
  ok((await cp.listCheckpoints(dir, 's')).length === 1, '文件夹被删：撤回入口还在')
  const preview = await cp.previewCheckpoint(dir, record.id)
  ok(preview.ok && preview.folderMissing === true && preview.total === FILES, '文件夹被删：预览说明要重建', JSON.stringify({ ok: preview.ok, total: preview.total }))
  const done = await cp.restoreCheckpoint(dir, record.id, 's')
  ok(done.ok && differs(before, await walk(dir)).length === 0, '文件夹被删：重建并恢复全部文件')
  const undo = await cp.restoreCheckpoint(dir, done.undoId, 's')
  ok(undo.ok && (await walk(dir)).size === 0, '文件夹被删：撤销回到空文件夹')
}

{
  const dir = await project()
  const before = await walk(dir)
  const record = await cp.captureCheckpoint(dir, 's', '改名', 60_000)
  await mkdir(join(dir, 'moved'))
  for (let i = 0; i < FILES; i += 1) await rename(join(dir, 'src', `m${i % 20}`, `f${i}.ts`), join(dir, 'moved', `g${i}.js`))
  const done = await cp.restoreCheckpoint(dir, record.id, 's')
  ok(done.ok && done.restored === FILES * 2 && differs(before, await walk(dir)).length === 0, '大量改名：改回原名原位置', String(done.restored))
}

{
  const dir = await project()
  await writeFile(join(dir, 'data.db'), Buffer.alloc(21 * 1024 * 1024, 1))
  const record = await cp.captureCheckpoint(dir, 's', '大文件', 60_000)
  await rm(join(dir, 'data.db'))
  const preview = await cp.previewCheckpoint(dir, record.id)
  ok(preview.ok && JSON.stringify(preview.unsavedLost) === '["data.db"]', '超过上限的大文件被删：预览说明找不回', JSON.stringify(preview.unsavedLost))
}

for (const dir of [data, ...made]) await rm(dir, { recursive: true, force: true })
if (failed) {
  console.error(`撤回大改动：${failed} 项失败`)
  process.exit(1)
}
console.log('撤回大改动：全部通过')
