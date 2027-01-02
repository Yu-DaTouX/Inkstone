import { x25519 } from '@noble/curves/ed25519.js'
import { gcm } from '@noble/ciphers/aes.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { randomBytes } from '@noble/hashes/utils.js'
import type { RelayPrimitives } from '@shared/relay-crypto'
import {
  RelayTunnel as BaseRelayTunnel,
  bytesToUtf8,
  fromB64u,
  hostFingerprintWith,
  newClientKeyWith,
  parsePairingPayloadWith,
  toB64u,
  utf8ToBytes,
  type RelayConfig,
  type RelayPairing,
  type RelayTunnelEnv
} from '@shared/remote-tunnel-client'
import { openTunnelSocket } from './desktop'

export {
  RelayError,
  TunnelResponse,
  bytesToUtf8,
  directTunnelUrl,
  fromB64,
  fromB64u,
  relayConfigCurrent,
  toB64,
  toB64u,
  utf8ToBytes,
  type RelayConfig,
  type RelayPairing,
  type RelayTcpHandlers
} from '@shared/remote-tunnel-client'

export const webRelayPrimitives: RelayPrimitives = {
  publicKey: (secret) => x25519.getPublicKey(secret),
  ecdh: (secret, publicRaw) => x25519.getSharedSecret(secret, publicRaw),
  sha256: (bytes) => sha256(bytes),
  hkdf: (ikm, salt, info, length) => hkdf(sha256, ikm, salt, info, length),
  encrypt: (key, iv, plain) => gcm(key, iv).encrypt(plain),
  decrypt: (key, iv, sealed) => gcm(key, iv).decrypt(sealed),
  utf8: utf8ToBytes,
  text: bytesToUtf8,
  toB64u,
  fromB64u
}

const webEnv: RelayTunnelEnv = {
  primitives: webRelayPrimitives,
  hybridPins: {
    has: host => typeof window !== 'undefined' && window.localStorage?.getItem('inkstone.hybrid.' + host) === '1',
    add: host => { if (typeof window !== 'undefined') window.localStorage?.setItem('inkstone.hybrid.' + host, '1') }
  },
  randomBytes,
  openSocket: openTunnelSocket,
  trace: event => console.debug('[remote]', event),
  secureOnly: () => typeof location !== 'undefined' && location.protocol === 'https:'
}

export function newClientKey(): string {
  return newClientKeyWith(randomBytes)
}

export function hostFingerprint(hostKey: string): string {
  return hostFingerprintWith(webRelayPrimitives, hostKey)
}

/**
 * Parses pairing links in any supported form:
 * - https://.../r/#p=<b64u>
 * - http://100.x.x.x:37892/#p=<b64u>
 * - yan://relay#p=<b64u>
 * - #p=<b64u>
 */
export function parsePairingPayload(input: string): RelayPairing | null {
  return parsePairingPayloadWith(webRelayPrimitives, input)
}

/** 同一份配置在页面里只开一条隧道 */
export class RelayTunnel extends BaseRelayTunnel {
  private static readonly shared = new Map<string, RelayTunnel>()

  static for(config: RelayConfig, deviceName = 'Web'): RelayTunnel {
    const key = JSON.stringify([config.join, config.backups, config.direct, config.hostKey, config.clientKey])
    let tunnel = this.shared.get(key)
    if (!tunnel) {
      tunnel = new RelayTunnel(config, deviceName, webEnv)
      this.shared.set(key, tunnel)
    }
    return tunnel
  }

  static closeAll(): void {
    for (const tunnel of [...this.shared.values()]) tunnel.close()
    this.shared.clear()
  }

  override close(): void {
    super.close()
    for (const [key, value] of RelayTunnel.shared) if (value === this) RelayTunnel.shared.delete(key)
  }
}
