import { pick } from '../shared/ui-lang'
import { constants as fsConstants } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { YAN_DIR } from './paths'
import { codexSlots, existingCodexKey, promoteCodexKey, type CodexSelection } from './codex-bindings'
import { CODEX as PROVIDER, codexNumber } from '../shared/codex-provider'
import { rotateCredential, saveRotatedCredential, updateAuthFile } from './credentials'
import { readCredentialFile, writeCredentialFile } from './credential-vault'
import { NODE_USER_AGENT } from './net-identity'
import { isCodexCredential, refreshCodexCredential, type CodexOAuthCredential } from './codex-token'
import { chatGptIdentity, type ChatGptIdentity, type CodexAccountView } from '../shared/account-quota'

const STORE_FILE = join(YAN_DIR, 'codex-accounts.json')
const EXPIRY_MARGIN_MS = 60_000

interface StoredAccount {
  key: string
  // 非 active 账号轮换升级 key 时先随账号表落盘，断电后重启凭此补完 codex-bindings 迁移
  previousKey?: string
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

function upsert(store: Store, credential: CodexOAuthCredential, saved?: StoredAccount): { key?: string; previousKey?: string; changed: boolean } {
  const id = identityOf(credential)
  if (!id.key) return { changed: false }
  const existing = store.accounts.find((a) => a.key === id.key || sameAccount(a, credential))
  const savedAt = saved?.savedAt ?? Date.now()
  if (!existing) {
    const key = !id.userId && saved?.key.startsWith(`chatgpt:${id.accountId}:`) ? saved.key : id.key
    const previousKey = saved?.previousKey && saved.previousKey !== key
      ? saved.previousKey
      : saved?.key && saved.key !== key ? saved.key : undefined
    store.accounts.push({ key, ...(previousKey ? { previousKey } : {}), email: id.email ?? saved?.email, plan: id.plan ?? saved?.plan, credential, savedAt })
    return { key, changed: true }
  }
  let changed = false
  let previousKey: string | undefined
  if ((existing.credential.access !== credential.access || existing.credential.refresh !== credential.refresh) &&
      (Number(credential.expires) > Number(existing.credential.expires) ||
       (Number(credential.expires) === Number(existing.credential.expires) && savedAt >= existing.savedAt))) {
    const nextKey = id.userId ? id.key : existing.key
    if (nextKey !== existing.key) previousKey = existing.key
    Object.assign(existing, { key: nextKey, email: id.email ?? saved?.email ?? existing.email, plan: id.plan ?? saved?.plan ?? existing.plan, credential, savedAt })
    changed = true
  }
  return { key: existing.key, previousKey, changed }
}

async function tryPromoteCodexKey(previous: string, next: string): Promise<boolean> {
  try {
    await promoteCodexKey(previous, next)
    return true
  } catch {
    return false
  }
}

async function reconcilePendingPromotions(store: Store, background = false): Promise<void> {
  let dirty = false
  for (const account of store.accounts) {
    if (!account.previousKey) continue
    // 绑定文件损坏或暂不可写时保留 previousKey 留待下次重试，不阻塞无关账号操作
    if (!(await tryPromoteCodexKey(account.previousKey, account.key))) continue
    delete account.previousKey
    dirty = true
  }
  if (dirty) await writeStore(store, background)
}

async function promoteUpserted(store: Store, saved: { key?: string; previousKey?: string; changed: boolean } | undefined): Promise<void> {
  if (!saved?.previousKey || !saved.key) return
  if (await tryPromoteCodexKey(saved.previousKey, saved.key)) return
  const account = store.accounts.find((a) => a.key === saved.key)
  if (account) account.previousKey ??= saved.previousKey
}

function withPool<T>(run: (store: Store, active: StoredAccount | undefined, auth: Record<string, unknown>, onAfterAuthWrite: (fn: () => Promise<void>) => void) => Promise<T>): Promise<T> {
  return serial(() => updateAuthFile(async (auth) => {
    const store = await readStore()
    await reconcilePendingPromotions(store, true)
    const current = auth[PROVIDER]
    const saved = isCodexCredential(current) ? upsert(store, current) : undefined
    const active = store.accounts.find((a) => a.key === saved?.key)
    // auth.json 已有新凭证时先迁 codex-bindings 再改账号表，中途断电或绑定损坏时保留 previousKey 以便恢复
    await promoteUpserted(store, saved)
    if (saved?.changed) await writeStore(store, true)
    const afterWrites: Array<() => Promise<void>> = []
    const result = await run(store, active, auth, (fn) => { afterWrites.push(fn) })
    const afterWrite = afterWrites.length
      ? async () => { for (const fn of afterWrites) await fn() }
      : undefined
    return { write: auth[PROVIDER] !== current, result, afterWrite }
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

export function codexInstances(selection?: CodexSelection, options?: { includeAliases?: boolean }): Promise<Map<string, string>> {
  return withPool(async (store) => codexSlots(store.accounts.map((a) => a.key), selection, options))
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
        await reconcilePendingPromotions(store)
        const current = auth[PROVIDER]
        let saved: { key?: string; previousKey?: string; changed: boolean } | undefined
        if (isCodexCredential(current)) {
          saved = upsert(store, current)
          await promoteUpserted(store, saved)
          const active = store.accounts.find((a) => a.key === saved?.key)
          if (active) {
            active.credential = current
            await writeStore(store)
          }
        }
        const target = store.accounts.find((a) => a.key === key || (saved?.previousKey === key && a.key === saved.key))
        if (!target) throw new Error(pick('没有找到这个账号，可能已被移除', 'Account not found; it may have been removed'))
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
        await reconcilePendingPromotions(store)
        const current = auth[PROVIDER]
        const saved = isCodexCredential(current) ? upsert(store, current) : undefined
        await promoteUpserted(store, saved)
        const target = store.accounts.find((a) => a.key === key || (saved?.previousKey === key && a.key === saved.key))
        if (!target) throw new Error(pick('没有找到这个账号，可能已被移除', 'Account not found; it may have been removed'))
        wasActive = isCodexCredential(current) && (identityOf(current).key === target.key || sameAccount(target, current))
        store.accounts = store.accounts.filter((a) => a !== target)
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
async function fresh(
  account: StoredAccount,
  active: StoredAccount | undefined,
  store: Store,
  auth: Record<string, unknown>,
  onAfterAuthWrite?: (fn: () => Promise<void>) => void
): Promise<CodexOAuthCredential> {
  const current = account === active ? auth[PROVIDER] : account.credential
  if (!isCodexCredential(current)) throw new Error('Account unavailable')
  if (!isExpired(current)) return current
  const { net } = await import('electron')
  let next: CodexOAuthCredential
  refreshing = { store, active, auth }
  try {
    next = await rotateCredential(current, isExpired, ({ refresh, accountId }) => refreshCodexCredential(refresh, accountId, (input, init) =>
      net.fetch(input, { ...init, headers: { ...(init.headers as Record<string, string>), 'User-Agent': NODE_USER_AGENT } })))
  } finally {
    refreshing = undefined
  }
  if (next.accountId !== current.accountId || (identityOf(current).userId && identityOf(next).userId !== identityOf(current).userId)) {
    throw new Error('ChatGPT identity changed')
  }
  const previous = account.key
  const nextKey = identityOf(next).key ?? previous
  if (account === active) {
    auth[PROVIDER] = next
    // auth.json 落盘后再在同把锁内迁 codex-bindings 并更新账号表，避免 auth 未写成功时提前改坏绑定
    if (nextKey !== previous && onAfterAuthWrite) {
      onAfterAuthWrite(async () => {
        const promoted = await tryPromoteCodexKey(previous, nextKey)
        account.key = nextKey
        if (!promoted) account.previousKey ??= previous
        account.credential = next
        account.savedAt = Date.now()
        await writeStore(store, true)
      })
    }
  } else {
    account.credential = next
    account.key = nextKey
    if (nextKey !== previous) account.previousKey ??= previous
    account.savedAt = Date.now()
    await saveRotatedCredential(() => writeStore(store))
    if (nextKey !== previous && await tryPromoteCodexKey(previous, nextKey)) {
      delete account.previousKey
      await writeStore(store, true).catch(() => undefined)
    }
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
  return withPool(async (store, active, auth, onAfterAuthWrite) => {
    const keys = store.accounts.map((a) => a.key)
    let key: string | undefined
    if (codexNumber(provider)) {
      await codexSlots(keys)
      key = await existingCodexKey(provider, keys)
    }
    const account = provider === PROVIDER ? active : store.accounts.find((a) => a.key === key)
    if (!account) return undefined
    const { access, accountId } = await fresh(account, active, store, auth, onAfterAuthWrite)
    return { access, accountId }
  })
}

export async function codexAccountTargets(): Promise<CodexAccountTarget[]> {
  const accounts = await listCodexAccounts()
  return Promise.all(accounts.map((view) => withPool(async (store, active, auth, onAfterAuthWrite): Promise<CodexAccountTarget> => {
    const account = store.accounts.find((a) => a.key === view.key)
    const base = { ...view, active: !!account && account === active }
    if (!account) return { ...base, problem: 'expired' }
    if (account === active) {
      const current = auth[PROVIDER]
      return isCodexCredential(current) && !isExpired(current) ? { ...base, credential: current }
        : { ...base, problem: 'expired', refreshable: isCodexCredential(current) && !!current.refresh }
    }
    try {
      const credential = await fresh(account, active, store, auth, onAfterAuthWrite)
      return { ...base, key: account.key, credential }
    } catch {
      return { ...base, problem: 'expired' }
    }
  })))
}
