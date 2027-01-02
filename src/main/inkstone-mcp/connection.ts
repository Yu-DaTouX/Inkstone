// 砚的 MCP 怎么连到砚：和手机一样用配对链接换一份设备令牌，走同一条端到端加密隧道。
// 这里是独立进程（由 Claude Code、Codex、Cursor 等 MCP 客户端拉起），不能依赖 electron 或主进程状态。

import { randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { hybridPins } from '../relay-bridge/hybrid-pins'
import { nodeRelayPrimitives } from '../relay-bridge/crypto'
import { openNodeTunnelSocket } from '../remote-control-socket'
import { remoteControlSocketUrlAllowed } from '../../shared/remote-control'
import {
  REMOTE_CALL_PREFIX,
  REMOTE_IDEMPOTENCY_HEADER,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_VERSION_HEADER,
  type RemoteAction,
  type RemoteActionArgs,
  type RemotePairResponse
} from '../../shared/remote-protocol'
import { newClientKeyWith, parsePairingPayloadWith, relayConfigCurrent, RelayError, RelayTunnel, type RelayConfig, type RelayTunnelEnv, type TunnelResponse } from '../../shared/remote-tunnel-client'
import { pick } from '../../shared/ui-lang'

export interface SavedConnection {
  v: 1
  relay: RelayConfig
  token: string
  computerName: string
  deviceName: string
  fingerprint?: string
  pairedAt: number
}

export class InkstoneError extends Error {
  constructor(message: string, readonly code: string, readonly status = 0) {
    super(message)
    this.name = 'InkstoneError'
  }
}

/** 每个名字一份配对：几个 Agent 各配各的，在砚里分得清、能单独撤销。不带名字时用默认那份 */
export function connectionFile(name?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (name !== undefined) return join(connectionDir(env), `${name}.json`)
  return env.INKSTONE_MCP_CONNECTION?.trim() || join(connectionDir(env), 'connection.json')
}

function connectionDir(env: NodeJS.ProcessEnv): string {
  return env.INKSTONE_MCP_HOME?.trim() || join(homedir(), '.inkstone-mcp')
}

export function validName(name: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,39}$/i.test(name) && name.toLowerCase() !== 'connection' && !/^(?:aux|con|prn|nul|com\d|lpt\d)$/i.test(name)
}

function validConnection(raw: unknown): raw is SavedConnection {
  if (!raw || typeof raw !== 'object') return false
  const c = raw as Partial<SavedConnection>
  const relay = c.relay
  return c.v === 1 && typeof c.token === 'string' && c.token.length > 0 && c.token.length <= 512 && !/\s/.test(c.token) &&
    typeof c.computerName === 'string' && typeof c.deviceName === 'string' &&
    !!relay && typeof relay === 'object' && typeof relay.hostKey === 'string' && typeof relay.clientKey === 'string' && relayConfigCurrent(relay) &&
    (relay.join === undefined || remoteControlSocketUrlAllowed(relay.join)) &&
    (relay.backups === undefined || (Array.isArray(relay.backups) && relay.backups.length <= 3 && relay.backups.every(remoteControlSocketUrlAllowed))) &&
    (relay.direct === undefined || (Array.isArray(relay.direct) && relay.direct.every(remoteControlSocketUrlAllowed)))
}

export async function loadConnection(file: string): Promise<SavedConnection> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    throw new InkstoneError(pick(
      '还没有和砚配对。在砚的「设置 → 手机与远程」生成配对码并复制链接，再运行 inkstone-mcp.mjs pair。',
      'Not paired with Inkstone yet. In Inkstone, Settings → Phone & remote, generate a pairing code and copy the link, then run inkstone-mcp.mjs pair.'
    ), 'not_paired')
  }
  let raw: unknown
  try { raw = JSON.parse(text) } catch { raw = null }
  if (!validConnection(raw)) throw new InkstoneError(pick('配对文件损坏，请重新配对。', 'The pairing file is damaged. Pair again.'), 'not_paired')
  return raw
}

// 文件里有设备令牌和隧道私钥：先写好再换上去，并且只让本人读（Windows 靠用户目录自己的权限）
export async function saveConnection(file: string, connection: SavedConnection): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(connection, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await chmod(temporary, 0o600).catch(() => undefined)
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

export function nodeTunnelEnv(log?: (text: string) => void): RelayTunnelEnv {
  return {
    primitives: nodeRelayPrimitives,
    randomBytes: (length) => new Uint8Array(randomBytes(length)),
    openSocket: (url) => openNodeTunnelSocket(url, { log }),
    secureOnly: () => false
  }
}

function headers(token: string | undefined, key?: string): Record<string, string> {
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    [REMOTE_VERSION_HEADER]: String(REMOTE_PROTOCOL_VERSION),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(key ? { [REMOTE_IDEMPOTENCY_HEADER]: key } : {})
  }
}

function parseResponse(res: TunnelResponse): Record<string, unknown> {
  let json: Record<string, unknown> = {}
  try { json = JSON.parse(res.text) as Record<string, unknown> } catch {}
  if (res.status >= 200 && res.status < 300 && json.ok !== false) return json
  const code = typeof json.code === 'string' ? json.code : res.status === 401 ? 'unauthorized' : 'request_failed'
  throw new InkstoneError(typeof json.error === 'string' && json.error ? json.error : pick(`砚拒绝了请求（${res.status}）`, `Inkstone refused the request (${res.status})`), code, res.status)
}

export async function pairWithLink(link: string, options: { name?: string; file?: string; env?: RelayTunnelEnv } = {}): Promise<SavedConnection> {
  const env = options.env ?? { ...nodeTunnelEnv(), ...(options.file ? { hybridPins: hybridPins(dirname(options.file)) } : {}) }
  const pairing = parsePairingPayloadWith(env.primitives, link)
  if (!pairing) {
    throw new InkstoneError(pick('这不是砚的配对链接。请在砚里点「复制链接」，把带 #p= 的整段贴过来。', 'This is not an Inkstone pairing link. Use the copy link button in Inkstone and paste the whole text including #p=.'), 'invalid_link')
  }
  const direct = pairing.direct?.filter(remoteControlSocketUrlAllowed)
  const relay: RelayConfig = {
    ...(pairing.join ? { join: pairing.join } : {}),
    ...(pairing.backups?.length ? { backups: pairing.backups.filter(remoteControlSocketUrlAllowed) } : {}),
    ...(direct?.length ? { direct } : {}),
    hostKey: pairing.hostKey,
    clientKey: newClientKeyWith(env.randomBytes)
  }
  const deviceName = (`${options.name ?? 'MCP'} · ${hostname()}`).slice(0, 60)
  const tunnel = new RelayTunnel(relay, deviceName, env)
  try {
    await tunnel.connect(pairing.relayCode)
    // agent：告诉砚这台「设备」是程序，砚据此在自己那边拒绝它批准危险操作
    const paired = parseResponse(await tunnel.request('POST', '/remote/v1/pair', {
      headers: headers(undefined), body: JSON.stringify({ code: pairing.code, deviceName, agent: true })
    })) as unknown as RemotePairResponse
    return {
      v: 1, relay: { ...relay, ...(tunnel.hybridNegotiated ? { hybrid: true } : {}) }, token: paired.token, deviceName,
      computerName: paired.computer?.name ?? pairing.computerName,
      ...(pairing.fingerprint ? { fingerprint: pairing.fingerprint } : {}),
      pairedAt: Date.now()
    }
  } catch (error) {
    if (error instanceof RelayError) throw new InkstoneError(error.message, error.denied ? 'denied' : 'offline')
    throw error
  } finally {
    tunnel.close()
  }
}

export interface InkstoneClient {
  call<T, A extends RemoteAction = RemoteAction>(action: A, args: RemoteActionArgs[A], options?: { key?: string; timeoutMs?: number }): Promise<T>
  file(sessionId: string, fileId: string): Promise<{ bytes: Uint8Array; mediaType: string; filename: string }>
  close(): void
}

export function operationKey(): string {
  return `mcp-${randomUUID()}`
}

function dispositionName(value: string | undefined): string {
  const match = /filename\*=UTF-8''([^;]+)/i.exec(value ?? '')
  if (!match) return ''
  try { return decodeURIComponent(match[1]) } catch { return '' }
}

export function createClient(file: string, env: RelayTunnelEnv = { ...nodeTunnelEnv(), hybridPins: hybridPins(dirname(file)) }): InkstoneClient {
  let current: { connection: SavedConnection; tunnel: RelayTunnel } | null = null

  // 只串行读取配对，不串行请求；旧文件的迟到读不能换回旧隧道。
  let opening = Promise.resolve()
  let epoch = 0
  const open = () => {
    const version = epoch
    const next = opening.then(async () => {
      const connection = await loadConnection(file)
      if (epoch !== version) throw new InkstoneError(pick('连接已关闭', 'Connection closed'), 'offline')
      const previous = current?.connection
      const relay = connection.relay
      if (current && previous && previous.token === connection.token && previous.deviceName === connection.deviceName &&
          previous.relay.hostKey === relay.hostKey && previous.relay.clientKey === relay.clientKey &&
          previous.relay.join === relay.join && JSON.stringify(previous.relay.backups) === JSON.stringify(relay.backups) &&
          JSON.stringify(previous.relay.direct) === JSON.stringify(relay.direct)) return current
      current?.tunnel.close()
      current = { connection, tunnel: new RelayTunnel(relay, connection.deviceName, env) }
      return current
    })
    opening = next.then(() => undefined, () => undefined)
    return next
  }

  const request = async (method: 'GET' | 'POST', path: string, init: { body?: string; key?: string; timeoutMs?: number }): Promise<TunnelResponse> => {
    const { connection, tunnel } = await open()
    const send = () => tunnel.request(method, path, { headers: headers(connection.token, init.key), body: init.body, timeoutMs: init.timeoutMs ?? 30_000 })
    for (let attempt = 0; ; attempt++) {
      try {
        return await send()
      } catch (error) {
        if (error instanceof RelayError) {
          if (error.denied) throw new InkstoneError(error.message, 'unauthorized', 401)
          if (error.timedOut) throw new InkstoneError(error.message, 'timed_out')
        } else if (error instanceof Error && error.message === 'socket closed') {
          // Node 写失败可能比 close 通知先到；旧通道仍标为已连接，不能直接复用。
          if (tunnel.connected) tunnel.reset()
        } else throw error
        // 发送的响应可能在断线前丢失，交给上层查回执，不能在传输层直接重放。
        if (path === `${REMOTE_CALL_PREFIX}session.send`) throw new InkstoneError(error.message, 'offline')
        // 仅重试一次，沿用原幂等键；重连时明确拒绝也必须提示重新配对。
        if (attempt || current?.tunnel !== tunnel) throw new InkstoneError(error.message, 'offline')
      }
    }
  }

  return {
    async call(action, args, options = {}) {
      const key = options.key ?? operationKey()
      const res = await request('POST', `${REMOTE_CALL_PREFIX}${action}`, { body: JSON.stringify(args), key, timeoutMs: options.timeoutMs })
      return parseResponse(res).data as never
    },
    async file(sessionId, fileId) {
      const res = await request('GET', `/remote/v1/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(fileId)}`, { timeoutMs: 60_000 })
      if (res.status !== 200) parseResponse(res)
      return { bytes: res.bytes, mediaType: res.headers['content-type'] ?? 'application/octet-stream', filename: dispositionName(res.headers['content-disposition']) }
    },
    close() {
      epoch++
      current?.tunnel.close()
      current = null
    }
  }
}
