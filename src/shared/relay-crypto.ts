import type { RelayKem } from './relay-kem'
import { pick } from './ui-lang'
// v2：密钥交换从 P-256 换成 X25519。v1 的配对全部作废，需要重新配对
export const RELAY_PROTOCOL_VERSION = 2
export const RELAY_KEY_BYTES = 32
// 版本不一致时电脑先用明文回这条消息再断开，新版手机据此提示更新并重新配对
export const RELAY_UPGRADE_MESSAGE = 'upgrade'
export const RELAY_UPGRADE_CLOSE_CODE = 4426

export function relayUpgradeText(): string {
  return pick('电脑和这台设备上的砚版本不一致：请把两边都更新到最新版，再在电脑上重新生成二维码配对', 'Inkstone versions do not match: update both devices, then pair again with a new QR code from the computer')
}

export interface RelayPrimitives {
  publicKey(secret: Uint8Array): Uint8Array
  ecdh(secret: Uint8Array, publicRaw: Uint8Array): Uint8Array
  sha256(bytes: Uint8Array): Uint8Array
  hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array
  encrypt(key: Uint8Array, iv: Uint8Array, plain: Uint8Array): Uint8Array
  decrypt(key: Uint8Array, iv: Uint8Array, sealed: Uint8Array): Uint8Array
  utf8(text: string): Uint8Array
  text(bytes: Uint8Array): string
  toB64u(bytes: Uint8Array): string
  fromB64u(text: string): Uint8Array
}

export interface RelayKeys {
  send: Uint8Array
  recv: Uint8Array
}

export interface RelayFrameCodec {
  seal(key: Uint8Array, counter: number, text: string): string
  open(key: Uint8Array, frame: string, expected: number): string
  sealBytes?(key: Uint8Array, counter: number, plain: Uint8Array): string
  openBytes?(key: Uint8Array, frame: string, expected: number): Uint8Array
}

const LABEL = 'reef-v2'
const INFO = 'reef-v2 keys'
const REPLACED_LABEL = 'reef-v2:replaced\0'

export function concatRelayBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

export function checkRelayPublicKey(raw: Uint8Array): Uint8Array {
  if (!(raw instanceof Uint8Array) || raw.length !== RELAY_KEY_BYTES) throw new Error(pick('公钥格式不对（可能是旧版本的配对，请重新配对）', 'Invalid public key (this may be an old pairing; pair again)'))
  return raw
}

// X25519 对低阶点会算出全零，拒掉，免得对方用特殊公钥让密钥变成已知值
function checkShared(shared: Uint8Array): Uint8Array {
  let acc = 0
  for (const byte of shared) acc |= byte
  if (shared.length !== RELAY_KEY_BYTES || acc === 0) throw new Error(pick('密钥交换失败', 'Key exchange failed'))
  return shared
}

function schedule(p: RelayPrimitives, dh: Uint8Array[], hostRaw: Uint8Array, clientRaw: Uint8Array, clientEphRaw: Uint8Array, hostEphRaw: Uint8Array, kem?: RelayKem): { c2s: Uint8Array; s2c: Uint8Array } {
  dh.forEach(checkShared)
  const label = kem ? 'reef-v2+ml-kem-1024' : LABEL
  const salt = p.sha256(concatRelayBytes(p.utf8(label), hostRaw, clientRaw, clientEphRaw, hostEphRaw,
    ...(kem ? [kem.publicKey, kem.cipherText] : [])))
  const ikm = kem ? concatRelayBytes(...dh, kem.sharedSecret) : concatRelayBytes(...dh)
  const okm = p.hkdf(ikm, salt, p.utf8(kem ? label + ' keys' : INFO), 64)
  ikm.fill(0)
  return { c2s: okm.slice(0, 32), s2c: okm.slice(32, 64) }
}

export function relayClientKeys(p: RelayPrimitives, input: { clientSecret: Uint8Array; ephSecret: Uint8Array; hostRaw: Uint8Array; hostEphRaw: Uint8Array; kem?: RelayKem }): RelayKeys {
  const hostRaw = checkRelayPublicKey(input.hostRaw)
  const hostEphRaw = checkRelayPublicKey(input.hostEphRaw)
  const keys = schedule(p, [
    p.ecdh(input.ephSecret, hostEphRaw),
    p.ecdh(input.ephSecret, hostRaw),
    p.ecdh(input.clientSecret, hostEphRaw)
  ], hostRaw, p.publicKey(input.clientSecret), p.publicKey(input.ephSecret), hostEphRaw, input.kem)
  return { send: keys.c2s, recv: keys.s2c }
}

export function relayServerKeys(p: RelayPrimitives, input: { hostSecret: Uint8Array; ephSecret: Uint8Array; clientRaw: Uint8Array; clientEphRaw: Uint8Array; kem?: RelayKem }): RelayKeys {
  const clientRaw = checkRelayPublicKey(input.clientRaw)
  const clientEphRaw = checkRelayPublicKey(input.clientEphRaw)
  const keys = schedule(p, [
    p.ecdh(input.ephSecret, clientEphRaw),
    p.ecdh(input.hostSecret, clientEphRaw),
    p.ecdh(input.ephSecret, clientRaw)
  ], p.publicKey(input.hostSecret), clientRaw, clientEphRaw, p.publicKey(input.ephSecret), input.kem)
  return { send: keys.s2c, recv: keys.c2s }
}

function counterBytes(n: number): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(n))
  return out
}

export function pairingReplacedProof(
  p: RelayPrimitives,
  input: { staticSecret: Uint8Array; peerPublicRaw: Uint8Array; hostPublicRaw: Uint8Array; clientPublicRaw: Uint8Array }
): string {
  const shared = checkShared(p.ecdh(input.staticSecret, checkRelayPublicKey(input.peerPublicRaw)))
  const host = checkRelayPublicKey(input.hostPublicRaw)
  const client = checkRelayPublicKey(input.clientPublicRaw)
  return p.toB64u(p.sha256(concatRelayBytes(p.utf8(REPLACED_LABEL), shared, host, client)))
}

export function verifyPairingReplacedProof(
  p: RelayPrimitives,
  proof: unknown,
  input: { clientSecret: Uint8Array; hostPublicRaw: Uint8Array }
): boolean {
  if (typeof proof !== 'string' || !proof) return false
  try {
    const expected = pairingReplacedProof(p, {
      staticSecret: input.clientSecret,
      peerPublicRaw: input.hostPublicRaw,
      hostPublicRaw: input.hostPublicRaw,
      clientPublicRaw: p.publicKey(input.clientSecret)
    })
    if (expected.length !== proof.length) return false
    let diff = 0
    for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ proof.charCodeAt(i)
    return diff === 0
  } catch {
    return false
  }
}

export function relayFrameCodec(p: RelayPrimitives): RelayFrameCodec {
  const sealBytes = (key: Uint8Array, counter: number, plain: Uint8Array): string => {
    const ctr = counterBytes(counter)
    return `x.${p.toB64u(concatRelayBytes(ctr, p.encrypt(key, concatRelayBytes(new Uint8Array(4), ctr), plain)))}`
  }
  const openBytes = (key: Uint8Array, frame: string, expected: number): Uint8Array => {
    if (typeof frame !== 'string' || !frame.startsWith('x.')) throw new Error(pick('不是加密帧', 'Not an encrypted frame'))
    const bytes = p.fromB64u(frame.slice(2))
    if (bytes.length < 8 + 16) throw new Error(pick('加密帧太短', 'Encrypted frame too short'))
    const ctr = bytes.slice(0, 8)
    if (Number(new DataView(ctr.buffer).getBigUint64(0)) !== expected) throw new Error(pick('加密帧计数不对（重放或乱序）', 'Encrypted frame count mismatch (replayed or out of order)'))
    return p.decrypt(key, concatRelayBytes(new Uint8Array(4), ctr), bytes.slice(8))
  }
  return {
    seal: (key, counter, text) => sealBytes(key, counter, p.utf8(text)),
    open: (key, frame, expected) => p.text(openBytes(key, frame, expected)),
    sealBytes,
    openBytes
  }
}

export class RelayChannel {
  private sendCount = 0
  private recvCount = 0

  constructor(private readonly keys: RelayKeys, private readonly codec: RelayFrameCodec) {}

  seal(obj: unknown): string {
    return this.codec.seal(this.keys.send, this.sendCount++, JSON.stringify(obj))
  }

  sealBytes(plain: Uint8Array): string {
    if (!this.codec.sealBytes) throw new Error('Binary seal not supported by codec')
    return this.codec.sealBytes(this.keys.send, this.sendCount++, plain)
  }

  open(frame: string): Record<string, unknown> {
    const text = this.codec.open(this.keys.recv, frame, this.recvCount)
    this.recvCount++
    return JSON.parse(text) as Record<string, unknown>
  }

  openBytes(frame: string): Uint8Array {
    if (!this.codec.openBytes) throw new Error('Binary open not supported by codec')
    const bytes = this.codec.openBytes(this.keys.recv, frame, this.recvCount)
    this.recvCount++
    return bytes
  }
}
