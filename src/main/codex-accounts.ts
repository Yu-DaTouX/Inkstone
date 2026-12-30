import { pick } from '../shared/ui-lang'
import { constants as fsConstants } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { YAN_DIR } from './paths'
import { codexSlots, existingCodexKey, promoteCodexKey, type CodexSelection } from './codex-bindings'
import { CODEX as PROVIDER, codexNumber } from '../shared/codex-provider'
import { saveRotatedCredential, updateAuthFile } from './credentials'
import { readCredentialFile, writeCredentialFile } from './credential-vault'
import { NODE_USER_AGENT } from './net-identity'
import { isCodexCredential, refreshCodexCredential, type CodexOAuthCredential } from './codex-token'
import { chatGptIdentity, type ChatGptIdentity, type CodexAccountView } from '../shared/account-quota'

const STORE_FILE = join(YAN_DIR, 'codex-accounts.json')
const EXPIRY_MARGIN_MS = 60_000

interface StoredAccount {
  key: string
  email?: string
  plan?: string
  credential: CodexOAuthCredential
  savedAt: number
}

interface Store {
  version: 1
  accounts: StoredAccount[]
}

export interface CodexAccountTarget {
  key: string
  email?: string
  plan?: string
  active: boolean
  credential?: CodexOAuthCredential
  problem?: 'expired' | string
  refreshable?: boolean
}

function identityOf(credential: CodexOAuthCredential): ChatGptIdentity {
  return chatGptIdentity(credential.access, undefined, credential.accountId)
}

function sameAccount(account: StoredAccount, credential: CodexOAuthCredential): boolean {
  const a = identityOf(account.credential)
  const b = identityOf(credential)
  if (!a.accountId || a.accountId !== b.accountId) return false
  if (a.userId && b.userId) return a.userId === b.userId
  const email = a.email ?? account.email
  return !!email && !!b.email && email.toLowerCase() === b.email.toLowerCase()
}

const isExpired = (c: CodexOAuthCredential): boolean => !(Number(c.expires) > Date.now() + EXPIRY_MARGIN_MS)

let chain: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn)
  chain = next.catch(() => undefined)
  return next
}

async function backupCorruptStore(): Promise<void> {
  await copyFile(STORE_FILE, `${STORE_FILE}.corrupt.bak`, fsConstants.COPYFILE_EXCL).catch(() => undefined)
}

async function readStore(): Promise<Store> {
  const text = await readCredentialFile(STORE_FILE)
  if (text === null) return { version: 1, accounts: [] }
  let raw: Partial<Store>
  try {
    raw = JSON.parse(text) as Partial<Store>
  } catch (error) {
    await backupCorruptStore()
    throw new Error(pick(`账号凭证文件格式无效；为保护已有账号，已拒绝写入：${STORE_FILE}`, `The account credentials file is invalid; write refused to protect existing accounts: ${STORE_FILE}`))
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.accounts)) {
    await backupCorruptStore()
    throw new Error(pick(`账号凭证文件格式无效；为保护已有账号，已拒绝写入：${STORE_FILE}`, `The account credentials file is invalid; write refused to protect existing accounts: ${STORE_FILE}`))
  }
  const store: Store = { version: 1, accounts: [] }
  for (const account of raw.accounts) {
    if (!account || typeof account.key !== 'string' || !isCodexCredential(account.credential)) continue
    if (!upsert(store, account.credential, account).key) store.accounts.push(account)
  }
  return store
}

async function writeStore(store: Store, background = false): Promise<void> {
  await writeCredentialFile(STORE_FILE, JSON.stringify(store, null, 2) + '\n', { background })
}

function upsert(store: Store, credential: CodexOAuthCredential, saved?: StoredAccount): { key?: string; changed: boolean } {
  const id = identityOf(credential)
  if (!id.key) return { changed: false }
  const existing = store.accounts.find((a) => a.key === id.key || sameAccount(a, credential))
  const savedAt = saved?.savedAt ?? Date.now()
  if (!existing) {
    const key = !id.userId && saved?.key.startsWith(`chatgpt:${id.accountId}:`) ? saved.key : id.key
    store.accounts.push({ key, email: id.email ?? saved?.email, plan: id.plan ?? saved?.plan, credential, savedAt })
    return { key, changed: true }
  }
  let changed = false
  if ((existing.credential.access !== credential.access || existing.credential.refresh !== credential.refresh) &&
      (Number(credential.expires) > Number(existing.credential.expires) ||
       (Number(credential.expires) === Number(existing.credential.expires) && savedAt >= existing.savedAt))) {
    Object.assign(existing, { key: id.userId ? id.key : existing.key, email: id.email ?? saved?.email ?? existing.email, plan: id.plan ?? saved?.plan ?? existing.plan, credential, savedAt })
    changed = true
  }
  return { key: existing.key, changed }
}

function withPool<T>(run: (store: Store, active: StoredAccount | undefined, auth: Record<string, unknown>) => Promise<T>): Promise<T> {
  return serial(() => updateAuthFile(async (auth) => {
    const store = await readStore()
    const current = auth[PROVIDER]
    const saved = isCodexCredential(current) ? upsert(store, current) : undefined
    const active = store.accounts.find((a) => a.key === saved?.key)
    if (saved?.changed) await writeStore(store, true)
    const result = await run(store, active, auth)
    return { write: auth[PROVIDER] !== current, result }
  }, { retryRotationWrite: true }))
}

export function captureActiveCodexAccount(): Promise<string | undefined> {
  return withPool(async (_, active) => active?.key)
}

export function findActiveCodexAccountKey(): Promise<string | undefined> {
  return captureActiveCodexAccount()
}

export function listCodexAccounts(labels: Record<string, string> = {}): Promise<CodexAccountView[]> {
  return withPool(async (store, active) => store.accounts.map((a) => ({
    key: a.key, email: a.email, plan: a.plan, label: labels[a.key], active: a === active
  })))
}

export function codexInstances(selection?: CodexSelection): Promise<Map<string, string>> {
  return withPool(async (store) => codexSlots(store.accounts.map((a) => a.key), selection))
}

export async function installCodexLogin(credential: CodexOAuthCredential, signal: AbortSignal): Promise<void> {
  await withPool(async (store, active, auth) => {
    if (signal.aborted) throw new Error('Cancelled')
    const current = auth[PROVIDER]
    if (active && isCodexCredential(current)) {
      active.credential = current
      await writeStore(store)
    }
    auth[PROVIDER] = credential
  })
}

export function switchCodexAccount(key: string): Promise<{ ok: boolean; error?: string }> {
  return serial(async () => {
    try {
      await updateAuthFile(async (auth) => {
        const store = await readStore()
        if (!store.accounts.some((a) => a.key === key)) throw new Error(pick('没有找到这个账号，可能已被移除', 'Account not found; it may have been removed'))
        const current = auth[PROVIDER]
        if (isCodexCredential(current)) {
          const saved = upsert(store, current)
          const active = store.accounts.find((a) => a.key === saved.key)
          if (active) {
            active.credential = current
            await writeStore(store)
          }
        }
        const target = store.accounts.find((a) => a.key === key)!
        auth[PROVIDER] = target.credential
        return { write: true, result: undefined }
      })
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    return { ok: true }
  })
}

export function removeCodexAccount(key: string): Promise<{ ok: boolean; wasActive: boolean; error?: string }> {
  return serial(async () => {
    let wasActive = false
    try {
      await updateAuthFile(async (auth) => {
        const store = await readStore()
        const current = auth[PROVIDER]
        if (isCodexCredential(current)) upsert(store, current)
        const target = store.accounts.find((a) => a.key === key)
        if (!target) throw new Error(pick('没有找到这个账号，可能已被移除', 'Account not found; it may have been removed'))
        wasActive = isCodexCredential(current) && (identityOf(current).key === key || sameAccount(target, current))
        store.accounts = store.accounts.filter((a) => a.key !== key)
        await writeStore(store)
        if (wasActive) delete auth[PROVIDER]
        return { write: wasActive, result: undefined }
      })
      return { ok: true, wasActive }
    } catch (e) {
      return { ok: false, wasActive, error: e instanceof Error ? e.message : String(e) }
    }
  })
}

export function clearCodexAccounts(): Promise<{ ok: boolean; error?: string }> {
  return serial(async () => {
    try {
      await readStore()
      await updateAuthFile(async (auth) => {
        await writeStore({ version: 1, accounts: [] })
        const hadCredential = PROVIDER in auth
        delete auth[PROVIDER]
        return { write: hadCredential, result: undefined }
      })
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })
}

// Only while the refresh owns the cross-process lock. Never rotate or grant an expired snapshot.
let refreshing: { store: Store; active?: StoredAccount; auth: Record<string, unknown> } | undefined

// The pool copy of the active slot is a rollback snapshot, never a refresh source.
async function fresh(account: StoredAccount, active: StoredAccount | undefined, store: Store, auth: Record<string, unknown>): Promise<CodexOAuthCredential> {
  const current = account === active ? auth[PROVIDER] : account.credential
  if (!isCodexCredential(current)) throw new Error('Account unavailable')
  if (!isExpired(current)) return current
  const { net } = await import('electron')
  let next: CodexOAuthCredential
  refreshing = { store, active, auth }
  try {
    next = await refreshCodexCredential(current.refresh, current.accountId, (input, init) =>
      net.fetch(input, { ...init, headers: { ...(init.headers as Record<string, string>), 'User-Agent': NODE_USER_AGENT } }))
  } finally {
    refreshing = undefined
  }
  if (next.accountId !== current.accountId || (identityOf(current).userId && identityOf(next).userId !== identityOf(current).userId)) {
    throw new Error('ChatGPT identity changed')
  }
  if (account === active) auth[PROVIDER] = next
  else {
    const previous = account.key
    account.credential = next
    account.key = identityOf(next).key ?? previous
    account.savedAt = Date.now()
    await saveRotatedCredential(() => writeStore(store))
    await promoteCodexKey(previous, account.key)
  }
  return next
}

export async function codexAccess(provider: string): Promise<{ access: string; accountId: string } | undefined> {
  const snapshot = refreshing
  if (snapshot && codexNumber(provider)) {
    const key = await existingCodexKey(provider, snapshot.store.accounts.map(a => a.key))
    const account = snapshot.store.accounts.find(a => a.key === key)
    const current = account === snapshot.active ? snapshot.auth[PROVIDER] : account?.credential
    if (snapshot === refreshing && account && isCodexCredential(current) && !isExpired(current)) {
      return { access: current.access, accountId: current.accountId }
    }
  }
  return withPool(async (store, active, auth) => {
    const key = codexNumber(provider) ? (await codexSlots(store.accounts.map((a) => a.key))).get(provider) : undefined
    const account = provider === PROVIDER ? active : store.accounts.find((a) => a.key === key)
    if (!account) return undefined
    const { access, accountId } = await fresh(account, active, store, auth)
    return { access, accountId }
  })
}

export async function codexAccountTargets(): Promise<CodexAccountTarget[]> {
  const accounts = await listCodexAccounts()
  return Promise.all(accounts.map((view) => withPool(async (store, active, auth): Promise<CodexAccountTarget> => {
    const account = store.accounts.find((a) => a.key === view.key)
    const base = { ...view, active: !!account && account === active }
    if (!account) return { ...base, problem: 'expired' }
    if (account === active) {
      const current = auth[PROVIDER]
      return isCodexCredential(current) && !isExpired(current) ? { ...base, credential: current }
        : { ...base, problem: 'expired', refreshable: isCodexCredential(current) && !!current.refresh }
    }
    try {
      const credential = await fresh(account, active, store, auth)
      return { ...base, key: account.key, credential }
    } catch {
      return { ...base, problem: 'expired' }
    }
  })))
}
