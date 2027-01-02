import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js'
import type { RelayPrimitives } from './relay-crypto'
import { pick } from './ui-lang'

export interface RelayKem {
  publicKey: Uint8Array
  cipherText: Uint8Array
  sharedSecret: Uint8Array
}

export function downgradeMessage(): string {
  return pick('这台电脑的混合加密握手缺失或不匹配。请更新电脑端并检查中继，已拒绝降级。', 'Hybrid encryption is missing or inconsistent. Update the desktop and check the relay. Downgrade refused.')
}

// FIPS 203 ML-KEM-1024 的封装公钥和密文都是 1568 字节，线上只接受无填充的规范 base64url。
function decode(p: RelayPrimitives, raw: unknown): Uint8Array {
  if (typeof raw !== 'string' || raw.length !== 2091) throw new Error('Invalid ML-KEM-1024 frame length')
  const bytes = p.fromB64u(raw)
  if (bytes.length !== 1568 || p.toB64u(bytes) !== raw) throw new Error('Invalid ML-KEM-1024 encoding')
  return bytes
}

export function encapsulateRelay(p: RelayPrimitives, raw: unknown): RelayKem {
  const publicKey = decode(p, raw)
  return { publicKey, ...ml_kem1024.encapsulate(publicKey) }
}

export function offerRelay(p: RelayPrimitives) {
  const { publicKey, secretKey } = ml_kem1024.keygen()
  return {
    offer: p.toB64u(publicKey),
    clear: () => secretKey.fill(0),
    receive(raw: unknown): RelayKem {
      const cipherText = decode(p, raw)
      return { publicKey, cipherText, sharedSecret: ml_kem1024.decapsulate(cipherText, secretKey) }
    }
  }
}
