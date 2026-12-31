// 这台电脑当控制端时登记的被控电脑：配对、交 SSH 公钥、经中继的 SSH 隧道入口都在主进程里，和任何窗口开没开无关。
// 记录（设备令牌、隧道客户端钥匙）只存在本机用户数据目录，不交给渲染进程；主窗口只看到不含令牌的概况。

import { randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { hostname } from 'node:os'
import { dirname } from 'node:path'
import { inspectLinuxHost, type LinuxHostInfo } from './linux-host'
import { nodeRelayPrimitives } from './relay-bridge/crypto'
import { openNodeTunnelSocket } from './remote-control-socket'
import { createRemoteControlSsh, type RemoteControlSsh, type RemoteControlSshDeps } from './remote-control-ssh'
import { readRemoteSshTargets, remoteSshHostId, removeRemoteSshTarget, setRemoteSshTunnelPort, writeRemoteSshConfig } from './remote-control-ssh-targets'
import { REMOTE_IDEMPOTENCY_HEADER, type RemoteDesktopCall, REMOTE_CALL_PREFIX, REMOTE_PROTOCOL_VERSION, REMOTE_VERSION_HEADER, type RemoteInfo, type RemotePairResponse } from '../shared/remote-protocol'
import { RELAY_TCP_MAX_STREAMS } from '../shared/relay-stream'
import {
  REMOTE_CONTROL_TUNNEL_PATH,
  remoteControlSocketUrlAllowed,
  type RemoteComputerConnection,
  type RemoteComputerPairResult,
  type RemoteComputerView,
  type RemoteSshClientInstallResult,
  type RemoteSshOpenResult,
  type RemoteSshTarget
} from '../shared/remote-control'
import { newClientKeyWith, parsePairingPayloadWith, RelayError, RelayTunnel, type RelayTunnelEnv } from '../shared/remote-tunnel-client'
import { pick } from '../shared/ui-lang'

const FILE_VERSION = 1
const MAX_COMPUTERS = 32
const RETRY_MS = 5 * 60_000

/** 直连隧道地址里的主机名；中继地址不算（经中继的 SSH 走加密隧道，不直连对方地址） */
export function directTunnelHost(raw: unknown): string | null {
  if (!remoteControlSocketUrlAllowed(raw)) return null
  const url = new URL(raw as string)
  if (url.pathname !== REMOTE_CONTROL_TUNNEL_PATH) return null
  return url.hostname.replace(/^\[|\]$/g, '') || null
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''
}

const validHost = (host: unknown): host is string => typeof host === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(host)
const localName = (value: unknown): string => cleanText(value, 60).replace(/[\u202a-\u202e\u2066-\u2069]/g, '')

function validConnection(item: unknown): item is RemoteComputerConnection {
  if (!item || typeof item !== 'object') return false
  const c = item as Partial<RemoteComputerConnection>
  const relay = c.relay
  return (
    typeof c.id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(c.id) &&
    typeof c.token === 'string' && c.token.length > 0 && c.token.length <= 512 &&
    typeof c.deviceId === 'string' && c.deviceId.length <= 160 &&
    typeof c.computerName === 'string' && typeof c.deviceName === 'string' &&
    !!relay && typeof relay === 'object' &&
    typeof relay.hostKey === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(relay.hostKey) &&
    typeof relay.clientKey === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(relay.clientKey) &&
    (relay.join === undefined || remoteControlSocketUrlAllowed(relay.join)) &&
    (relay.direct === undefined || (Array.isArray(relay.direct) && relay.direct.every((url) => typeof url === 'string' && url.length <= 2048)))
  )
}

function normalize(item: RemoteComputerConnection): RemoteComputerConnection {
  return {
    id: item.id,
    baseUrl: cleanText(item.baseUrl, 200) || `relay://${cleanText(item.computerName, 60)}`,
    relay: {
      ...(item.relay.join ? { join: item.relay.join } : {}),
      ...(item.relay.direct?.length ? { direct: item.relay.direct.slice(0, 8) } : {}),
      hostKey: item.relay.hostKey,
      clientKey: item.relay.clientKey
    },
    token: item.token,
    deviceId: item.deviceId,
    computerName: cleanText(item.computerName, 60),
    ...(localName(item.nickname) ? { nickname: localName(item.nickname) } : {}),
    deviceName: cleanText(item.deviceName, 60),
    ...(typeof item.fingerprint === 'string' ? { fingerprint: cleanText(item.fingerprint, 80) } : {}),
    pairedAt: Number.isFinite(item.pairedAt) ? item.pairedAt : Date.now()
  }
}

export function parseRemoteComputers(raw: unknown): RemoteComputerConnection[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { computers?: unknown }).computers) ? (raw as { computers: unknown[] }).computers : []
  const out: RemoteComputerConnection[] = []
  for (const item of list) {
    if (!validConnection(item) || out.some((c) => c.id === item.id)) continue
    out.push(normalize(item))
  }
  return out.slice(0, MAX_COMPUTERS)
}

class RemoteCallError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
  }
}

interface Runtime {
  tunnel: RelayTunnel
  state: RemoteComputerView['state']
  error?: string
  checkedAt?: number
  ssh: RemoteComputerView['ssh']
  desktop?: boolean
  target: RemoteSshTarget | null
  syncing: Promise<RemoteComputerView | null> | null
}

interface Entry {
  server: Server
  port: number
  open: number
  hostId: string
}

export interface RemoteComputersDeps {
  /** computers.json 的位置 */
  file: string
  sshDir: string
  log?: (text: string, level?: 'info' | 'error') => void
  /** 有电脑的状态变了：主窗口刷新设置页 */
  onChange?: () => void
  deviceName?: () => string
  /** 测试用 */
  env?: RelayTunnelEnv
  ssh?: Partial<RemoteControlSshDeps>
  inspectLinux?(host: string): Promise<LinuxHostInfo>
  retryMs?: number
}

export interface RemoteComputers {
  start(): Promise<void>
  list(): Promise<RemoteComputerView[]>
  saveComputer(id: string, nickname: string, linuxHost?: string): Promise<void>
  desktop(id: string, alias: string, request: RemoteDesktopCall): Promise<unknown>
  connections(): Promise<RemoteComputerConnection[]>
  pair(link: string): Promise<RemoteComputerPairResult>
  refresh(id: string): Promise<RemoteComputerView | null>
  remove(id: string): Promise<boolean>
  openSsh(id: string): Promise<RemoteSshOpenResult>
  installSshClient(): Promise<RemoteSshClientInstallResult>
  /** 旧版「控制其他电脑」窗口存在网页本地存储里的配对，第一次启动时搬过来 */
  importLegacy(raw: unknown): Promise<number>
  close(): void
}

export function createRemoteComputers(deps: RemoteComputersDeps): RemoteComputers {
  const env: RelayTunnelEnv = deps.env ?? {
    primitives: nodeRelayPrimitives,
    randomBytes: (length) => new Uint8Array(randomBytes(length)),
    openSocket: (url) => openNodeTunnelSocket(url, { log: (text) => deps.log?.(text, 'error') }),
    trace: event => deps.log?.(`[remote] ${event}`, 'info'),
    secureOnly: () => false
  }
  const deviceName = (): string => cleanText(deps.deviceName?.() ?? hostname(), 60) || 'Inkstone'
  let records: RemoteComputerConnection[] | null = null
  // The same OpenSSH alias can be registered again for a different machine.
  const linux = new Map<string, { id: string; nickname: string }>()
  // Kept in memory only. Never probed on startup: that could raise passphrase or security key prompts.
  const linuxChecks = new Map<string, Pick<RemoteComputerView, 'state' | 'system' | 'error' | 'checking' | 'checkedAt'>>()
  let loading: Promise<RemoteComputerConnection[]> | null = null
  let saving: Promise<void> = Promise.resolve()
  const runtimes = new Map<string, Runtime>()
  const entries = new Map<string, Entry>()
  const directHosts = new Set<string>()
  let timer: ReturnType<typeof setInterval> | null = null
  let closed = false

  const changed = (): void => {
    if (!closed) deps.onChange?.()
  }

  const load = (): Promise<RemoteComputerConnection[]> => {
    if (records) return Promise.resolve(records)
    loading ??= readFile(deps.file, 'utf8')
      .then(async (text) => {
        let raw: unknown
        try {
          raw = JSON.parse(text)
        } catch (error) {
          // 保留损坏的原文件再从空列表开始，否则下次保存会把它覆盖掉
          await copyFile(deps.file, `${deps.file}.corrupt-${Date.now()}`)
          deps.log?.(pick(`配对的电脑文件已损坏，已另存备份：${error instanceof Error ? error.message : String(error)}`, `The paired computers file is corrupted and was backed up: ${error instanceof Error ? error.message : String(error)}`), 'error')
          return [] as RemoteComputerConnection[]
        }
        const linuxEntries = (raw as { linux?: unknown } | null)?.linux
        if (Array.isArray(linuxEntries)) {
          for (const entry of linuxEntries.slice(0, MAX_COMPUTERS)) {
            if (!validHost(entry?.host)) continue
            const id = typeof entry.id === 'string' && /^ssh:[a-f0-9-]{36}$/.test(entry.id) ? entry.id : `ssh:${entry.host}`
            linux.set(entry.host, { id, nickname: localName(entry.nickname) })
          }
        }
        return parseRemoteComputers(raw)
      })
      .catch((error: NodeJS.ErrnoException) => {
        if (error?.code === 'ENOENT') return [] as RemoteComputerConnection[]
        loading = null
        throw error
      })
      .then((list) => (records ??= list))
    return loading
  }

  const save = (edit?: (list: RemoteComputerConnection[], hosts: typeof linux) => () => void): Promise<void> => {
    const pending = saving.then(async () => {
      if (!records) return
      await mkdir(dirname(deps.file), { recursive: true })
      const temporary = `${deps.file}.${process.pid}.tmp`
      const list = edit ? records.slice() : records
      const hosts = edit ? new Map(linux) : linux
      const publish = edit?.(list, hosts)
      await writeFile(temporary, JSON.stringify({ v: FILE_VERSION, computers: list, linux: Array.from(hosts, ([host, record]) => ({ host, ...record })) }, null, 2), { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, deps.file)
      publish?.()
    })
    saving = pending.catch((error: unknown) => {
      deps.log?.(pick(`保存配对的电脑失败：${error instanceof Error ? error.message : String(error)}`, `Failed to save paired computers: ${error instanceof Error ? error.message : String(error)}`), 'error')
    })
    return pending
  }

  const runtime = (record: RemoteComputerConnection): Runtime => {
    let rt = runtimes.get(record.id)
    if (!rt) {
      rt = { tunnel: new RelayTunnel(record.relay, record.deviceName || deviceName(), env), state: 'unknown', ssh: null, target: null, syncing: null }
      runtimes.set(record.id, rt)
    }
    return rt
  }

  const view = (record: RemoteComputerConnection): RemoteComputerView => {
    const rt = runtimes.get(record.id)
    return {
      id: record.id,
      computerName: record.computerName,
      ...(record.nickname ? { nickname: record.nickname } : {}),
      ...(rt?.desktop ? { desktop: true } : {}),
      deviceName: record.deviceName,
      ...(record.fingerprint ? { fingerprint: record.fingerprint } : {}),
      pairedAt: record.pairedAt,
      state: rt?.state ?? 'unknown',
      via: rt?.tunnel.via ?? null,
      ssh: rt?.ssh ?? null,
      ...(rt?.error ? { error: rt.error } : {}),
      ...(rt?.checkedAt ? { checkedAt: rt.checkedAt } : {})
    }
  }

  const linuxHostOf = (id: string): string | undefined => [...linux].find(([, record]) => record.id === id)?.[0]

  const linuxView = (id: string, host: string, nickname: string): RemoteComputerView => ({
    id, linuxHost: host, nickname, computerName: host, deviceName: '', pairedAt: 0, state: 'unknown', via: null, ssh: null, ...linuxChecks.get(id)
  })

  const checkLinux = async (id: string): Promise<RemoteComputerView | null> => {
    const host = linuxHostOf(id)
    if (!host) return null
    if (!linuxChecks.get(id)?.checking) {
      linuxChecks.set(id, { state: 'unknown', checking: true })
      changed()
      let result: Pick<RemoteComputerView, 'state' | 'system' | 'error'>
      try {
        const info = await (deps.inspectLinux ?? inspectLinuxHost)(host)
        result = {
          state: 'online',
          system: `${cleanText(info.user, 40)} · ${cleanText(info.system, 60)}`,
          ...(info.bash ? {} : { error: pick('没有装 Bash，暂时不能运行命令', 'Bash is not installed, so commands cannot run') })
        }
      } catch (error) {
        result = { state: 'offline', error: error instanceof Error ? error.message : String(error) }
      }
      if (linuxHostOf(id) !== host) return null
      linuxChecks.set(id, { ...result, checkedAt: Date.now() })
      changed()
    }
    return linuxView(id, host, linux.get(host)?.nickname ?? '')
  }

  const call = async <T>(tunnel: RelayTunnel, path: string, body: unknown, token?: string, operationId?: string): Promise<T> => {
    let res
    try {
      res = await tunnel.request('POST', path, {
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          [REMOTE_VERSION_HEADER]: String(REMOTE_PROTOCOL_VERSION),
          ...(operationId ? { [REMOTE_IDEMPOTENCY_HEADER]: operationId } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify(body),
        timeoutMs: operationId ? 55_000 : 20_000
      })
    } catch (error) {
      if (error instanceof RelayError && error.denied) throw new RemoteCallError(error.message, 401, 'relay_denied')
      throw new RemoteCallError(error instanceof Error ? error.message : pick('连不上电脑', 'Cannot reach the computer'), 0)
    }
    let json: Record<string, unknown> = {}
    try {
      json = JSON.parse(res.text) as Record<string, unknown>
    } catch {}
    if (res.status === 404 && path.startsWith(REMOTE_CALL_PREFIX)) {
      throw new RemoteCallError(pick('对方电脑上的砚版本较旧，请先更新', 'Inkstone on that computer is outdated; update it first'), 404, 'version_mismatch')
    }
    if (res.status < 200 || res.status >= 300 || json.ok === false) {
      throw new RemoteCallError(cleanText(json.error, 200) || pick(`请求失败（${res.status}）`, `Request failed (${res.status})`), res.status, typeof json.code === 'string' ? json.code : undefined)
    }
    return json as T
  }

  const remoteCall = async <T>(record: RemoteComputerConnection, action: string, args: unknown): Promise<T> => {
    const res = await call<{ data: T }>(runtime(record).tunnel, `${REMOTE_CALL_PREFIX}${action}`, args, record.token)
    return res.data
  }

  // 经中继连着的电脑：本机 127.0.0.1 上一个入口，ssh 连进来的每条连接经加密隧道送到被控端的 sshd
  const openEntry = async (alias: string, hostId: string): Promise<number | null> => {
    const existing = entries.get(alias)
    if (existing) {
      existing.hostId = hostId
      return existing.port
    }
    const entry: Entry = { server: createServer(), port: 0, open: 0, hostId }
    entry.server.on('connection', (socket) => {
      const record = records?.find((item) => remoteSshHostId(item.relay.hostKey) === entry.hostId)
      if (closed || !record || entry.open >= RELAY_TCP_MAX_STREAMS) return void socket.destroy()
      entry.open += 1
      let done = false
      const queued: Buffer[] = []
      let ready = false
      const stream = runtime(record).tunnel.openTcp({
        onOpen: () => {
          ready = true
          for (const chunk of queued.splice(0)) stream.write(new Uint8Array(chunk))
        },
        onData: (bytes) => {
          if (!done) socket.write(bytes)
        },
        onEnd: () => finish()
      })
      const finish = (): void => {
        if (done) return
        done = true
        entry.open -= 1
        stream.end()
        socket.destroy()
      }
      socket.on('data', (chunk: Buffer) => {
        if (ready) stream.write(new Uint8Array(chunk))
        else queued.push(chunk)
      })
      socket.on('end', () => finish())
      socket.on('close', () => finish())
      socket.on('error', () => finish())
    })
    const port = await new Promise<number | null>((resolve) => {
      entry.server.once('error', () => resolve(null))
      entry.server.listen(0, '127.0.0.1', () => {
        const address = entry.server.address()
        resolve(address && typeof address === 'object' ? address.port : null)
      })
    })
    if (!port) {
      entry.server.close()
      return null
    }
    entry.port = port
    entries.set(alias, entry)
    return port
  }

  const closeEntry = (alias: string): void => {
    entries.get(alias)?.server.close()
    entries.delete(alias)
    setRemoteSshTunnelPort(alias, null)
  }

  let ssh: RemoteControlSsh | null = null
  const sshOf = (): RemoteControlSsh => {
    ssh ??= createRemoteControlSsh({
      dir: deps.sshDir,
      allowedHost: (host) => directHosts.has(host),
      // prepare 时还不知道是哪台：按刚登记的别名找它的主机身份
      openTunnel: async (alias) => {
        const target = (await readRemoteSshTargets(deps.sshDir)).find((item) => item.alias === alias)
        return target ? openEntry(alias, target.hostId) : null
      },
      ...deps.ssh
    })
    return ssh
  }

  const sync = (id: string): Promise<RemoteComputerView | null> => {
    const record = records?.find((item) => item.id === id)
    if (!record) return Promise.resolve(null)
    const rt = runtime(record)
    rt.syncing ??= (async (): Promise<RemoteComputerView | null> => {
      try {
        // 先交公钥再问 info：被控端打开 SSH 开关后，info 才会带上账号和端口
        await remoteCall(record, 'device.sshKey', { publicKey: await sshOf().publicKey() })
        const info = await remoteCall<RemoteInfo>(record, 'info', {})
        const name = cleanText(info.computer?.name, 60)
        if (name && name !== record.computerName) {
          record.computerName = name
          void save().catch(() => undefined)
        }
        rt.state = 'online'
        rt.error = undefined
        rt.desktop = info.device?.desktop === true && !!info.ssh
        if (info.ssh) {
          const host = rt.tunnel.via === 'direct' ? directTunnelHost(rt.tunnel.directUrl) : null
          if (host) directHosts.add(host)
          const target: RemoteSshTarget = { host: host ?? '', user: info.ssh.user, port: info.ssh.port, hostKeys: info.ssh.hostKeys ?? [], computer: record.computerName, hostKey: record.relay.hostKey }
          const prepared = await sshOf().prepare(target)
          if (prepared.ok && prepared.alias) {
            const saved = (await readRemoteSshTargets(deps.sshDir)).find((item) => item.alias === prepared.alias)
            rt.target = target
            rt.ssh = { alias: prepared.alias, user: info.ssh.user, via: host ? 'direct' : 'tunnel', pinned: !!saved?.pinned }
            if (host) closeEntry(prepared.alias)
          } else {
            rt.ssh = null
            rt.error = prepared.error
          }
        } else {
          rt.ssh = null
          rt.target = null
        }
      } catch (error) {
        const failure = error instanceof RemoteCallError ? error : new RemoteCallError(error instanceof Error ? error.message : String(error), 0)
        rt.state = failure.status === 401 || failure.code === 'relay_denied' ? 'revoked' : 'offline'
        rt.error = failure.message
        if (rt.state === 'revoked') rt.tunnel.close()
      } finally {
        rt.checkedAt = Date.now()
        rt.syncing = null
      }
      changed()
      return view(record)
    })()
    return rt.syncing
  }

  const syncAll = async (onlyStale: boolean): Promise<void> => {
    const list = await load()
    await Promise.all(list.map((record) => {
      const rt = runtimes.get(record.id)
      if (onlyStale && rt?.state === 'revoked') return null
      return sync(record.id)
    }))
  }

  /** 上次登记过的中继电脑：启动时先把入口开好、写进 ssh 配置，agent 不用等第一次连上 */
  const reopenEntries = async (): Promise<void> => {
    const list = await load()
    const targets = await readRemoteSshTargets(deps.sshDir)
    let opened = false
    for (const target of targets) {
      if (target.via !== 'tunnel' || !list.some((record) => remoteSshHostId(record.relay.hostKey) === target.hostId)) continue
      const port = await openEntry(target.alias, target.hostId)
      if (port) {
        setRemoteSshTunnelPort(target.alias, port)
        opened = true
      }
    }
    if (opened) await writeRemoteSshConfig(deps.sshDir)
  }

  const findRecord = async (id: string): Promise<RemoteComputerConnection | null> => (await load()).find((item) => item.id === id) ?? null

  const add = async (incoming: RemoteComputerConnection): Promise<RemoteComputerConnection> => {
    const list = await load()
    // 同一台电脑（同一个主机身份）重新配对：换掉旧记录，旧隧道也关掉
    for (const old of list.filter((item) => item.relay.hostKey === incoming.relay.hostKey || item.id === incoming.id)) {
      if (old.relay.hostKey === incoming.relay.hostKey && old.nickname) incoming.nickname = old.nickname
      runtimes.get(old.id)?.tunnel.close()
      runtimes.delete(old.id)
    }
    records = [incoming, ...list.filter((item) => item.relay.hostKey !== incoming.relay.hostKey && item.id !== incoming.id)].slice(0, MAX_COMPUTERS)
    await save()
    return incoming
  }

  return {
    async start() {
      await reopenEntries().catch((error: unknown) => deps.log?.(pick(`打开 SSH 隧道入口失败：${error instanceof Error ? error.message : String(error)}`, `Failed to open SSH tunnel entrances: ${error instanceof Error ? error.message : String(error)}`), 'error'))
      void syncAll(false)
      timer = setInterval(() => void syncAll(true), deps.retryMs ?? RETRY_MS)
      timer.unref?.()
    },

    async list() {
      const paired = (await load()).map(view)
      for (const [host, { id, nickname }] of linux) {
        paired.push(linuxView(id, host, nickname))
      }
      return paired
    },

    async saveComputer(id, nickname, linuxHost) {
      await load()
      const name = localName(nickname)
      const added = linuxHost !== undefined && !id ? `ssh:${randomUUID()}` : ''
      await save((list, hosts) => {
        if (linuxHost !== undefined) {
          if (!validHost(linuxHost)) throw new Error(pick('OpenSSH Host 别名格式无效', 'Invalid OpenSSH Host alias'))
          const previous = hosts.get(linuxHost)
          const conflict = id
            ? id !== previous?.id
            : hosts.size >= MAX_COMPUTERS || [...hosts.keys()].some(h => h.toLowerCase() === linuxHost.toLowerCase())
          if (conflict) {
            throw new Error(pick('请使用未重复的 OpenSSH Host 别名（字母、数字、点、短横线、下划线）', 'Use a unique OpenSSH Host alias (letters, numbers, dots, hyphens or underscores)'))
          }
          const next = { id: id || added, nickname: name }
          hosts.set(linuxHost, next)
          return () => {
            if (linux.get(linuxHost) === previous) linux.set(linuxHost, next)
          }
        }
        const index = list.findIndex(item => item.id === id)
        const record = list[index]
        if (!record) throw new Error(pick('没有这台电脑', 'Unknown computer'))
        list[index] = { ...record, nickname: name }
        return () => { record.nickname = name }
      })
      changed()
      if (added) void checkLinux(added)
    },

    async desktop(id, alias, request) {
      const record = await findRecord(id)
      const rt = runtimes.get(id)
      if (!record || !rt?.desktop || rt.state !== 'online' || rt.ssh?.alias !== alias) {
        throw new Error(pick('电脑未连接或未授权桌面操作', 'Computer offline or desktop control not granted'))
      }
      const result = await call<{ data: unknown }>(rt.tunnel, `${REMOTE_CALL_PREFIX}desktop.call`, request, record.token, randomUUID())
      return result.data
    },

    async connections() {
      return (await load()).map((item) => ({ ...item, relay: { ...item.relay } }))
    },

    async pair(link) {
      const pairing = parsePairingPayloadWith(env.primitives, String(link ?? '').trim().slice(0, 8192))
      if (!pairing) return { ok: false, error: pick('配对链接无效：请复制对方电脑「设置 → 手机与远程」里的完整链接', 'Invalid pairing link. Copy the full link from Settings → Phone & remote on the other computer') }
      const name = deviceName()
      const relay = {
        ...(pairing.join ? { join: pairing.join } : {}),
        ...(pairing.direct?.length ? { direct: pairing.direct } : {}),
        hostKey: pairing.hostKey,
        clientKey: newClientKeyWith(env.randomBytes)
      }
      const tunnel = new RelayTunnel(relay, name, env)
      try {
        await tunnel.connect(pairing.relayCode)
      } catch (error) {
        tunnel.close()
        return { ok: false, error: error instanceof Error ? error.message : pick('无法建立加密连接', 'Cannot establish encrypted tunnel') }
      }
      let result: RemotePairResponse
      try {
        result = await call<RemotePairResponse>(tunnel, '/remote/v1/pair', { code: pairing.code, deviceName: name })
      } catch (error) {
        tunnel.close()
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      const record = await add(normalize({
        id: `${pairing.hostKey.slice(0, 12)}-${result.deviceId}`.replace(/[^A-Za-z0-9_-]/g, '_'),
        baseUrl: `relay://${pairing.computerName}`,
        relay,
        token: result.token,
        deviceId: result.deviceId,
        computerName: result.computer?.name ?? pairing.computerName,
        deviceName: result.device?.name ?? name,
        fingerprint: pairing.fingerprint,
        pairedAt: Date.now()
      }))
      // 配对用过的这条隧道直接留给这台电脑，后面交公钥不用再握一次手
      runtimes.set(record.id, { tunnel, state: 'online', ssh: null, target: null, syncing: null, checkedAt: Date.now() })
      changed()
      const computer = (await sync(record.id)) ?? view(record)
      return { ok: true, computer }
    },

    async refresh(id) {
      if (id.startsWith('ssh:')) {
        await load()
        return checkLinux(id)
      }
      const record = await findRecord(id)
      if (!record) return null
      const rt = runtime(record)
      // 被吊销或断开过的：换一条新连接再试
      if (rt.state !== 'online') rt.tunnel.reset()
      return sync(id)
    },

    async remove(id) {
      if (id.startsWith('ssh:')) {
        await load()
        const found = [...linux].find(([, record]) => record.id === id)
        if (!found || !linux.delete(found[0])) return false
        linuxChecks.delete(id)
        await save()
        changed()
        return true
      }
      const record = await findRecord(id)
      if (!record) return false
      // 先请对方吊销这台设备；对方不在线也照样在本机删掉
      await remoteCall(record, 'device.revoke', {}).catch(() => undefined)
      runtimes.get(id)?.tunnel.close()
      runtimes.delete(id)
      records = (records ?? []).filter((item) => item.id !== id)
      await save()
      if (!records.some((item) => item.relay.hostKey === record.relay.hostKey)) {
        const alias = await removeRemoteSshTarget(deps.sshDir, record.relay.hostKey).catch(() => null)
        if (alias) closeEntry(alias)
      }
      changed()
      return true
    },

    async openSsh(id) {
      if (id.startsWith('ssh:')) {
        await load()
        const host = linuxHostOf(id)
        return host ? sshOf().openHost(host) : { ok: false, error: pick('没有这台电脑', 'Unknown computer') }
      }
      const record = await findRecord(id)
      if (!record) return { ok: false, error: pick('没有这台电脑', 'Unknown computer') }
      let rt = runtime(record)
      if (!rt.target) {
        await sync(id)
        rt = runtime(record)
      }
      if (!rt.target) return { ok: false, error: rt.error || pick('对方还没给这台电脑打开 SSH 完全控制', 'SSH full control is not turned on for this computer on the other side') }
      return sshOf().open(rt.target)
    },

    // 装客户端要等管理员确认和下载，同一时间只跑一个
    installSshClient: (() => {
      let installing: Promise<RemoteSshClientInstallResult> | null = null
      return async (): Promise<RemoteSshClientInstallResult> => {
        installing ??= sshOf().installClient()
          .catch((error: unknown) => ({ ok: false, reason: 'install-failed' as const, error: error instanceof Error ? error.message : String(error) }))
          .finally(() => { installing = null })
        return installing
      }
    })(),

    async importLegacy(raw) {
      const incoming = parseRemoteComputers(raw)
      if (!incoming.length) return 0
      const list = await load()
      const fresh = incoming.filter((item) => !list.some((old) => old.id === item.id || old.relay.hostKey === item.relay.hostKey))
      if (!fresh.length) return 0
      records = [...list, ...fresh].slice(0, MAX_COMPUTERS)
      await save()
      for (const item of fresh) void sync(item.id)
      changed()
      return fresh.length
    },

    close() {
      closed = true
      if (timer) clearInterval(timer)
      timer = null
      for (const rt of runtimes.values()) rt.tunnel.close()
      runtimes.clear()
      for (const alias of [...entries.keys()]) closeEntry(alias)
      if (entries.size === 0) void writeRemoteSshConfig(deps.sshDir).catch(() => undefined)
    }
  }
}
