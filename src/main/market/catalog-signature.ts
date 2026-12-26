import { createHash } from 'node:crypto'
import { signatureMatches } from '../update-signature'
import { UPDATE_PUBLIC_KEYS } from '../update-public-keys'

// 目录签名覆盖的内容：schema 版本、updatedAt、目录 JSON 原文的 SHA-256。
export function catalogSignatureMessage(updatedAt: string, sha256: string): string {
  return `Inkstone catalog signature v1\nupdatedAt: ${updatedAt}\nsha256: ${sha256}\n`
}

export function sha256Hex(bytes: Uint8Array | Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export interface CatalogSignatureCheck {
  bytes: Uint8Array | Buffer
  updatedAt: string
  signature: string
  publicKeys?: readonly string[]
}

export function verifyCatalogSignature(input: CatalogSignatureCheck): { ok: boolean; reason?: string } {
  const keys = input.publicKeys ?? UPDATE_PUBLIC_KEYS
  if (keys.length === 0) return { ok: false, reason: 'no public keys configured' }
  const sig = input.signature.trim()
  if (!sig) return { ok: false, reason: 'empty signature' }
  const digest = sha256Hex(input.bytes)
  const message = catalogSignatureMessage(input.updatedAt, digest)
  return signatureMatches(message, sig, keys)
    ? { ok: true }
    : { ok: false, reason: 'signature mismatch' }
}
