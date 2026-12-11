import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'

// 签名覆盖的内容：版本号、发布页上的安装包文件名、安装包本身的 SHA-512。
// scripts/update-signing.mjs 用同样的格式签名，两边改动必须保持一致。
export function updateSignatureMessage(version: string, file: string, sha512: string): string {
  return `Inkstone update signature v1\nversion: ${version}\nfile: ${file}\nsha512: ${sha512}\n`
}

export function fileSha512(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    createReadStream(path)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('base64')))
  })
}

export function signatureMatches(message: string, signature: string, publicKeys: readonly string[]): boolean {
  const raw = Buffer.from(signature.trim(), 'base64')
  if (raw.length !== 64) return false
  return publicKeys.some((key) => {
    try {
      const publicKey = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' })
      return publicKey.asymmetricKeyType === 'ed25519' && verify(null, Buffer.from(message, 'utf8'), publicKey, raw)
    } catch {
      return false
    }
  })
}

export interface UpdateFileCheck {
  file: string
  version: string
  name: string
  signature: string
  publicKeys: readonly string[]
}

// 返回 null 表示通过；否则返回拒绝安装的原因
export async function updateFileProblem(input: UpdateFileCheck): Promise<string | null> {
  if (input.publicKeys.length === 0) return 'this build has no update signing key'
  if (!input.name || /[\\/]/.test(input.name)) return `unexpected installer name: ${input.name}`
  if (!input.signature.trim()) return 'the release has no signature file'
  const sha512 = await fileSha512(input.file)
  return signatureMatches(updateSignatureMessage(input.version, input.name, sha512), input.signature, input.publicKeys)
    ? null
    : 'the signature does not match this installer'
}
