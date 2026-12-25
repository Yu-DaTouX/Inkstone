import './lib/test-isolate.mjs'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSuite } from './lib/test-suite.mjs'
import { verifyRelease } from './verify-release.mjs'

const hash = (buf, algo, enc) => createHash(algo).update(buf).digest(enc)

await runSuite(import.meta.url, async (ok) => {
  const dir = mkdtempSync(join(tmpdir(), 'inkstone-verify-rel-'))
  try {
    const version = '0.20.7'
    const setupName = `Inkstone-${version}-win-1-setup.exe`
    const sigName = `${setupName}.sig`
    const setupBuf = Buffer.from('fake-installer-binary-content-for-verify-test')
    const sigBuf = Buffer.from('v1:fake-ed25519-signature==\n')
    const latestBuf = Buffer.from(
      `version: ${version}\nfiles:\n  - url: ${setupName}\n    sha512: ${hash(setupBuf, 'sha512', 'base64')}\n    size: ${setupBuf.byteLength}\npath: ${setupName}\n`
    )
    writeFileSync(join(dir, setupName), setupBuf)
    writeFileSync(join(dir, sigName), sigBuf)
    writeFileSync(join(dir, 'latest.yml'), latestBuf)

    const sumsLines = [
      `${hash(setupBuf, 'sha256', 'hex')}  ${setupName}`,
      `${hash(sigBuf, 'sha256', 'hex')}  ${sigName}`,
      `${hash(latestBuf, 'sha256', 'hex')}  latest.yml`
    ].join('\n') + '\n'
    writeFileSync(join(dir, 'SHA256SUMS.txt'), sumsLines)

    // 1. 本地目录全量核验通过
    const localReport = await verifyRelease({ dir, version })
    ok(localReport.ok && localReport.verified.length === 3, '本地完整发布目录（含 .sig）核验通过')

    // 2. 经 HTTP 模拟线上 Release 核验通过
    const files = {
      [setupName]: setupBuf,
      [sigName]: sigBuf,
      'latest.yml': latestBuf,
      'SHA256SUMS.txt': Buffer.from(sumsLines)
    }
    const server = createServer((req, res) => {
      const name = decodeURIComponent((req.url ?? '/').slice(1))
      const data = files[name]
      if (!data) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      res.writeHead(200, { 'content-length': data.byteLength })
      res.end(data)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const addr = server.address()
      const baseUrl = `http://127.0.0.1:${addr.port}`
      const httpReport = await verifyRelease({ baseUrl, version })
      ok(httpReport.ok && httpReport.signature === sigName, '线上 HTTP Release 核验字节数、SHA-256 与 SHA-512 全部通过')
    } finally {
      server.close()
    }

    // 3. 漏把 .sig 写进 SHA256SUMS.txt 时拦截报错
    writeFileSync(
      join(dir, 'SHA256SUMS.txt'),
      `${hash(setupBuf, 'sha256', 'hex')}  ${setupName}\n${hash(latestBuf, 'sha256', 'hex')}  latest.yml\n`
    )
    let missingSigErr = ''
    try {
      await verifyRelease({ dir, version })
    } catch (err) {
      missingSigErr = String(err?.message ?? err)
    }
    ok(missingSigErr.includes(sigName), `漏补 .sig 进 SHA256SUMS.txt 会明确报错: ${missingSigErr}`)

    // 4. 篡改安装包字节时拦截报错
    writeFileSync(join(dir, 'SHA256SUMS.txt'), sumsLines)
    writeFileSync(join(dir, setupName), Buffer.from('tampered-binary'))
    let tamperErr = ''
    try {
      await verifyRelease({ dir, version })
    } catch (err) {
      tamperErr = String(err?.message ?? err)
    }
    ok(tamperErr.includes('SHA-256 不一致'), `产物被篡改或截断时立刻失败: ${tamperErr}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
