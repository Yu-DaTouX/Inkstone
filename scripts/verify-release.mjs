import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/**
 * 独立发版产物与线上链接核验工具：
 *   node scripts/verify-release.mjs --dir release/public [--version X.Y.Z]
 *   node scripts/verify-release.mjs --base-url https://github.com/Yu-DaTouX/Inkstone/releases/download/vX.Y.Z --version X.Y.Z
 *
 * 校验项：
 * 1. latest.yml 存在、版本号匹配、包含安装包 url/sha512/size
 * 2. 安装包对应的 .sig 签名文件存在且非空（缺了已装的砚会拒绝更新）
 * 3. SHA256SUMS.txt 覆盖 latest.yml、安装包及 .sig 文件本身
 * 4. 所有产物可读/HTTP 200，且字节数、SHA-256、安装包的 SHA-512 逐字节一致
 */

export function parseSha256Sums(content) {
  const entries = []
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line)
    if (!match) throw new Error(`SHA256SUMS.txt 格式无效：${line}`)
    entries.push({ sha256: match[1].toLowerCase(), name: match[2].trim() })
  }
  return entries
}

export function parseLatestYml(content) {
  const version = /^version:\s*(.+)$/m.exec(content)?.[1]?.trim()
  const url = /^\s*-\s*url:\s*(.+)$/m.exec(content)?.[1]?.trim() ?? /^path:\s*(.+)$/m.exec(content)?.[1]?.trim()
  const sha512 = /^\s*sha512:\s*(.+)$/m.exec(content)?.[1]?.trim()
  const sizeStr = /^\s*size:\s*(\d+)$/m.exec(content)?.[1]?.trim()
  const size = sizeStr ? Number(sizeStr) : NaN
  if (!version || !url || !sha512 || !Number.isFinite(size) || size <= 0) {
    throw new Error('latest.yml 缺少 version / url / sha512 / size 字段')
  }
  return { version, url, sha512, size }
}

function digest(buf, algo, enc) {
  return createHash(algo).update(buf).digest(enc)
}

export async function verifyRelease(options) {
  const expectedVersion = options.version?.trim()
  const readAsset = async (name) => {
    if (options.dir) {
      const full = join(options.dir, name)
      if (!existsSync(full)) throw new Error(`缺少文件：${name}`)
      return readFileSync(full)
    }
    const base = options.baseUrl.replace(/\/+$/, '')
    const url = `${base}/${encodeURIComponent(name)}`
    const res = await fetch(url, { redirect: 'follow' })
    if (!res.ok) throw new Error(`下载 ${name} 失败：HTTP ${res.status} (${url})`)
    return Buffer.from(await res.arrayBuffer())
  }

  const latestBuf = await readAsset('latest.yml')
  const latest = parseLatestYml(latestBuf.toString('utf8'))
  if (expectedVersion && latest.version !== expectedVersion) {
    throw new Error(`latest.yml 版本为 ${latest.version}，期望 ${expectedVersion}`)
  }

  const sigName = `${latest.url}.sig`
  const sigBuf = await readAsset(sigName)
  if (!sigBuf.toString('utf8').trim()) {
    throw new Error(`签名文件为空：${sigName}`)
  }

  const sumsBuf = await readAsset('SHA256SUMS.txt')
  const sums = parseSha256Sums(sumsBuf.toString('utf8'))
  const listedNames = new Set(sums.map((item) => item.name))
  for (const required of ['latest.yml', latest.url, sigName]) {
    if (!listedNames.has(required)) {
      throw new Error(`SHA256SUMS.txt 缺少必含条目：${required}`)
    }
  }

  const verified = []
  for (const entry of sums) {
    const buf = entry.name === 'latest.yml' ? latestBuf : entry.name === sigName ? sigBuf : await readAsset(entry.name)
    const actualSha256 = digest(buf, 'sha256', 'hex')
    if (actualSha256 !== entry.sha256) {
      throw new Error(`${entry.name} 的 SHA-256 不一致：期望 ${entry.sha256}，实际 ${actualSha256}`)
    }
    if (entry.name === latest.url) {
      if (buf.byteLength !== latest.size) {
        throw new Error(`${entry.name} 字节数与 latest.yml 不一致：期望 ${latest.size}，实际 ${buf.byteLength}`)
      }
      const actualSha512 = digest(buf, 'sha512', 'base64')
      if (actualSha512 !== latest.sha512) {
        throw new Error(`${entry.name} 的 SHA-512 与 latest.yml 不一致`)
      }
    }
    verified.push({ name: entry.name, bytes: buf.byteLength, sha256: actualSha256 })
  }

  return { ok: true, version: latest.version, installer: latest.url, signature: sigName, verified }
}

function parseCli(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir') opts.dir = argv[++i]
    else if (argv[i] === '--base-url') opts.baseUrl = argv[++i]
    else if (argv[i] === '--version') opts.version = argv[++i]
  }
  return opts
}

if (basename(process.argv[1] ?? '') === 'verify-release.mjs') {
  const opts = parseCli(process.argv.slice(2))
  if (!opts.dir && !opts.baseUrl) {
    console.error('Usage: node scripts/verify-release.mjs --dir <path> | --base-url <url> [--version X.Y.Z]')
    process.exit(1)
  }
  verifyRelease(opts)
    .then((report) => {
      console.log(JSON.stringify(report, null, 2))
    })
    .catch((err) => {
      console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`)
      process.exit(1)
    })
}
