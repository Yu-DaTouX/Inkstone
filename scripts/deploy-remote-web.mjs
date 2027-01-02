#!/usr/bin/env node
// 把网页版部署到自建中继的 /r/。每次发版上传安装包之后运行：npm run deploy:web
//
// 服务器信息只放本机 .local-docs/web-deploy.json（不进仓库）：
//   { "host": "user@server", "key": "~/.ssh/xxx", "dir": "/var/www/inkstone-remote", "url": "https://server/r/" }
//
// 手机上已打开的旧页面还会按需加载旧的资源文件，所以先传新资源，最后才换入口；
// 旧资源留 30 天。换下来的入口文件存在服务器的 ~/inkstone-web-previous/<时间>/，要退回时复制回网页目录。
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(repo)

const { host, key, dir, url } = JSON.parse(readFileSync('.local-docs/web-deploy.json', 'utf8'))
if (!/^[\w.-]+@[\w.-]+$/.test(host ?? '')) throw new Error('web-deploy.json 的 host 要写成 user@server')
if (!/^\/[\w./-]+\/[\w.-]+$/.test(dir ?? '') || dir.includes('..')) throw new Error('web-deploy.json 的 dir 要写网页目录的完整路径')
if (!/^https:\/\/.+\/$/.test(url ?? '')) throw new Error('web-deploy.json 的 url 要以 https:// 开头、以 / 结尾')

const dirty = spawnSync('git', ['status', '--porcelain', '--', 'src', 'package-lock.json', 'vite.remote-web.config.ts'], { encoding: 'utf8' })
if (dirty.status !== 0 || dirty.stdout.trim()) throw new Error('网页版源码有未提交的改动，先提交再部署：\n' + (dirty.stdout || dirty.stderr))

const ssh = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=15',
  ...(key ? ['-i', key.replace(/^~(?=[\\/])/, homedir())] : []), host]
const finished = (child, name) => new Promise((done, fail) => {
  child.on('error', fail)
  child.on('close', (code) => code === 0 ? done() : fail(new Error(`${name} 失败（${code}）`)))
})

const install = `set -euo pipefail
shopt -s nullglob
new="$HOME/inkstone-web-staging"
old="$HOME/inkstone-web-previous/$(date -u +%Y%m%dT%H%M%SZ)"
dir='${dir}'
test -s "$new/index.html" && test -d "$new/assets" && test -d "$dir"
chmod -R u=rwX,go=rX "$new"
mkdir -p "$old" "$dir/assets"
for file in "$dir"/*; do if [ -f "$file" ]; then cp -p "$file" "$old/"; fi; done
find "$new/assets" -type f -exec touch {} +
cp -rp "$new/assets/." "$dir/assets/"
for file in "$new"/*; do
  name=$(basename "$file")
  if [ -f "$file" ] && [ "$name" != index.html ]; then cp "$file" "$dir/.$name.new"; mv -f "$dir/.$name.new" "$dir/$name"; fi
done
cp "$new/index.html" "$dir/.index.html.new"
mv -f "$dir/.index.html.new" "$dir/index.html"
find "$dir/assets" -type f -mtime +30 -delete
rm -rf "$new"
echo "换下的入口：$old"
`

// 不写进 out/remote-web：正在运行的砚从那里提供网页
const out = mkdtempSync(join(tmpdir(), 'inkstone-web-'))
try {
  await build({ configFile: 'vite.remote-web.config.ts', logLevel: 'warn', build: { outDir: out } })

  const upload = spawn('ssh', [...ssh, 'rm -rf ~/inkstone-web-staging && mkdir ~/inkstone-web-staging && tar -xf - -C ~/inkstone-web-staging'], { stdio: ['pipe', 'inherit', 'inherit'] })
  const pack = spawn('tar', ['-cf', '-', '.'], { cwd: out, stdio: ['ignore', 'pipe', 'inherit'] })
  pack.stdout.pipe(upload.stdin)
  upload.stdin.on('error', () => {})
  await Promise.all([finished(pack, '打包'), finished(upload, '上传')])

  const apply = spawn('ssh', [...ssh, 'bash -s'], { stdio: ['pipe', 'inherit', 'inherit'] })
  apply.stdin.end(install)
  await finished(apply, '替换')

  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())
    .map((item) => join(item.parentPath, item.name).slice(out.length + 1).replaceAll('\\', '/'))
  const entry = files.filter((name) => !name.startsWith('assets/') || /^assets\/index-.*\.(js|css)$/.test(name))
  for (const name of entry) {
    const res = await fetch(new URL(name, url), { cache: 'no-store', signal: AbortSignal.timeout(20_000) })
    if (!res.ok || hash(Buffer.from(await res.arrayBuffer())) !== hash(readFileSync(join(out, name)))) throw new Error(`线上的 ${name} 和本次构建不一致（HTTP ${res.status}）`)
  }
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
  console.log(`网页版已部署（${commit}，${files.length} 个文件），线上 ${entry.length} 个入口文件核对一致`)
} finally {
  rmSync(out, { recursive: true, force: true })
}
