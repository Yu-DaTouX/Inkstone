import { createHash, randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { CODEX, codexNumber } from '../shared/codex-provider'
import { atomicWriteFile } from './atomic-write'
import { updateAuthFile } from './credentials'
import { YAN_DIR } from './paths'

// All mutations share the auth lock. Slot order is append-only, including removed accounts.
interface Index {
  slots: { digest: string; id: string }[]
  sessions: Record<string, string>
}
const file = join(YAN_DIR, 'codex-bindings.json')
const marker = file + '.initialized'
let initialized = false
const digest = (key: string): string => createHash('sha256').update(key).digest('hex')

async function readIndex(): Promise<Index> {
  const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (text === null) {
    if (initialized || await hasMarker()) throw new Error('Missing ChatGPT account bindings')
    return { slots: [], sessions: {} }
  }
  const data = JSON.parse(text) as Index
  if (!Array.isArray(data?.slots) || data.slots.some((slot, i) => codexNumber(slot?.id) !== i + 1 || !/^[a-f0-9]{64}$/.test(slot.digest)) ||
    !data.sessions || typeof data.sessions !== 'object' || Array.isArray(data.sessions) ||
    Object.values(data.sessions).some((id) => !data.slots.some((slot) => slot.id === id))) throw new Error('Invalid ChatGPT account bindings')
  if (!initialized) await markInitialized()
  return data
}

// A missing index must not silently recreate bindings against today's primary account.
async function hasMarker(): Promise<boolean> {
  return stat(marker).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false
    throw error
  })
}

async function markInitialized(): Promise<void> {
  if (!await hasMarker()) await atomicWriteFile(marker, '1\n', { mode: 0o600, durable: true, strictReplace: true })
  initialized = true
}

export async function promoteCodexKey(previous: string, next: string): Promise<void> {
  if (previous === next) return
  const data = await readIndex()
  const from = digest(previous)
  const to = digest(next)
  let dirty = false
  // 目标槽位已存在时也把旧槽位 digest 同步迁到新 key（同一账号的多槽位别名），保持只追加顺序且旧会话不失联
  for (const slot of data.slots) {
    if (slot.digest !== from) continue
    slot.digest = to
    dirty = true
  }
  if (dirty) {
    await atomicWriteFile(file, JSON.stringify(data) + '\n', { mode: 0o600, durable: true, strictReplace: true })
  }
}

export async function existingCodexKey(provider: string, keys: readonly string[]): Promise<string | undefined> {
  const slot = (await readIndex()).slots.find(entry => entry.id === provider)
  return slot && keys.find(key => digest(key) === slot.digest)
}

export async function boundCodex(sessionId: string): Promise<string | undefined> {
  const { sessions } = await readIndex()
  return Object.hasOwn(sessions, sessionId) ? sessions[sessionId] : undefined
}

// Copy only a local binding, including a removed account's tombstone, before publishing the new file.
export async function copyCodexBinding(source: string, destination: string): Promise<void> {
  const provider = await boundCodex(source)
  if (!provider) return
  await updateAuthFile(async () => {
    const data = await readIndex()
    if (data.sessions[source] !== provider || destination === '__proto__' || Object.hasOwn(data.sessions, destination)) {
      throw new Error('ChatGPT account selection changed')
    }
    data.sessions[destination] = provider
    await atomicWriteFile(file, JSON.stringify(data) + '\n', { mode: 0o600, durable: true, strictReplace: true })
    return { write: false, result: undefined }
  })
}

export interface CodexSelection { sessionId: string; provider?: string; onlyIfUnbound?: boolean }

export async function codexSlots(keys: readonly string[], selection?: CodexSelection, options?: { includeAliases?: boolean }): Promise<Map<string, string>> {
  const data = await readIndex()
  let dirty = false
  const providers = new Map<string, string>()
  const hashToKey = new Map<string, string>()
  for (const key of keys) {
    const hash = digest(key)
    hashToKey.set(hash, key)
    let slot = data.slots.find((entry) => entry.digest === hash)
    if (!slot) {
      slot = { digest: hash, id: `${CODEX}-${data.slots.length + 1}-${randomBytes(12).toString('hex')}` }
      data.slots.push(slot)
      dirty = true
    }
    providers.set(slot.id, key)
  }
  if (options?.includeAliases) {
    for (const entry of data.slots) {
      const key = hashToKey.get(entry.digest)
      if (key && !providers.has(entry.id)) providers.set(entry.id, key)
    }
  }
  if (selection) {
    const { sessionId, provider } = selection
    const validProvider = !provider || providers.has(provider) ||
      data.slots.some((entry) => entry.id === provider && keys.some((key) => digest(key) === entry.digest))
    if (!sessionId || sessionId === '__proto__' || !validProvider) throw new Error('ChatGPT account unavailable')
    if (selection.onlyIfUnbound && Object.hasOwn(data.sessions, sessionId) && data.sessions[sessionId] !== provider) {
      throw new Error('ChatGPT account selection changed')
    }
    if (provider) data.sessions[sessionId] = provider
    else delete data.sessions[sessionId]
    dirty = true
  }
  if (dirty) await atomicWriteFile(file, JSON.stringify(data) + '\n', { mode: 0o600, durable: true, strictReplace: true })
  if (dirty && !initialized) await markInitialized()
  return providers
}
