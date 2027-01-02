import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, randomBytes, type JsonWebKey, type KeyObject } from 'node:crypto'
import { decodeBase64Url as fromB64u, encodeBase64Url as toB64u } from '../../shared/base64url'
import type { RelayKem } from '../../shared/relay-kem'
import { RELAY_KEY_BYTES, RELAY_PROTOCOL_VERSION, RelayChannel, checkRelayPublicKey, pairingReplacedProof, relayClientKeys, relayFrameCodec, relayServerKeys, type RelayPrimitives } from '../../shared/relay-crypto'

export { RELAY_PROTOCOL_VERSION, fromB64u, toB64u }

export interface KeyPair {
  secret: Uint8Array
  raw: Uint8Array
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: false })

// X25519 原始密钥和 DER 之间只差固定前缀（RFC 8410）
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

function privateKeyOf(secret: Uint8Array): KeyObject {
  if (secret.length !== RELAY_KEY_BYTES) throw new Error('invalid X25519 private key')
  return createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, secret]), format: 'der', type: 'pkcs8' })
}

function publicKeyOf(raw: Uint8Array): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, checkRelayPublicKey(raw)]), format: 'der', type: 'spki' })
}

export const nodeRelayPrimitives: RelayPrimitives = {
  publicKey: (secret) => new Uint8Array(createPublicKey(privateKeyOf(secret)).export({ format: 'der', type: 'spki' }).subarray(SPKI_PREFIX.length)),
  ecdh: (secret, publicRaw) => new Uint8Array(diffieHellman({ privateKey: privateKeyOf(secret), publicKey: publicKeyOf(publicRaw) })),
  sha256: (bytes) => new Uint8Array(createHash('sha256').update(bytes).digest()),
  hkdf: (ikm, salt, info, length) => new Uint8Array(hkdfSync('sha256', ikm, salt, info, length)),
  encrypt(key, iv, plain) {
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  },
  decrypt(key, iv, sealed) {
    if (sealed.length < 16) throw new Error('加密帧太短')
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(sealed.subarray(sealed.length - 16))
    const body = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()])
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  },
  utf8: (text) => encoder.encode(text),
  text: (bytes) => decoder.decode(bytes),
  toB64u,
  fromB64u
}

const codec = relayFrameCodec(nodeRelayPrimitives)

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return nodeRelayPrimitives.sha256(bytes)
}

export function randomB64u(size: number): string {
  return toB64u(randomBytes(size))
}

function fromSecret(secret: Uint8Array): KeyPair {
  return { secret, raw: nodeRelayPrimitives.publicKey(secret) }
}

export async function generateKeyPair(): Promise<KeyPair> {
  return fromSecret(new Uint8Array(randomBytes(RELAY_KEY_BYTES)))
}

export async function exportKeyPair(pair: KeyPair): Promise<JsonWebKey> {
  return { kty: 'OKP', crv: 'X25519', d: toB64u(pair.secret), x: toB64u(pair.raw), ext: true }
}

export function isCurrentKeyPair(jwk: { kty?: unknown; crv?: unknown; d?: unknown } | undefined): boolean {
  return !!jwk && jwk.kty === 'OKP' && jwk.crv === 'X25519' && typeof jwk.d === 'string'
}

export async function importKeyPair(jwk: JsonWebKey): Promise<KeyPair> {
  if (!isCurrentKeyPair(jwk)) throw new Error('密钥格式不对')
  const pair = fromSecret(fromB64u(jwk.d!))
  if (jwk.x && jwk.x !== toB64u(pair.raw)) throw new Error('密钥格式不对')
  return pair
}

export class SecureChannel {
  constructor(private readonly channel: RelayChannel) {}

  seal(obj: unknown): Promise<string> {
    try {
      return Promise.resolve(this.channel.seal(obj))
    } catch (error) {
      return Promise.reject(error)
    }
  }

  sealBytes(plain: Uint8Array): Promise<string> {
    try {
      return Promise.resolve(this.channel.sealBytes(plain))
    } catch (error) {
      return Promise.reject(error)
    }
  }

  open(frame: string): Promise<unknown> {
    try {
      return Promise.resolve(this.channel.open(frame))
    } catch (error) {
      return Promise.reject(error)
    }
  }

  openBytes(frame: string): Promise<Uint8Array> {
    try {
      return Promise.resolve(this.channel.openBytes(frame))
    } catch (error) {
      return Promise.reject(error)
    }
  }
}

export function nodePairingReplacedProof(hostKey: KeyPair, clientStaticRaw: Uint8Array): string {
  return pairingReplacedProof(nodeRelayPrimitives, {
    staticSecret: hostKey.secret,
    peerPublicRaw: clientStaticRaw,
    hostPublicRaw: hostKey.raw,
    clientPublicRaw: clientStaticRaw
  })
}

export async function clientSession(input: { clientStatic: KeyPair; clientEph: KeyPair; serverStaticRaw: Uint8Array; serverEphRaw: Uint8Array }): Promise<SecureChannel> {
  const keys = relayClientKeys(nodeRelayPrimitives, { clientSecret: input.clientStatic.secret, ephSecret: input.clientEph.secret, hostRaw: input.serverStaticRaw, hostEphRaw: input.serverEphRaw })
  return new SecureChannel(new RelayChannel(keys, codec))
}

export async function serverSession(input: { serverStatic: KeyPair; serverEph: KeyPair; clientStaticRaw: Uint8Array; clientEphRaw: Uint8Array; kem?: RelayKem }): Promise<SecureChannel> {
  const keys = relayServerKeys(nodeRelayPrimitives, { hostSecret: input.serverStatic.secret, ephSecret: input.serverEph.secret, clientRaw: input.clientStaticRaw, clientEphRaw: input.clientEphRaw, kem: input.kem })
  return new SecureChannel(new RelayChannel(keys, codec))
}
