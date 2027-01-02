import { pick } from '../shared/ui-lang'
import { constants } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { net } from 'electron'
import { YAN_DIR } from './paths'
import { electronUserAgentHeader, NODE_USER_AGENT } from './net-identity'
import { refreshClaudeTokens } from './claude-token'
import { readAuth, readAuthEntry, rotateCredential, saveRotatedCredential, updateAuthFile } from './credentials'
import { readCredentialFile, writeCredentialFile } from './credential-vault'
import { decodeJwtClaims } from '../shared/account-quota'
import { OAUTH_ACCOUNT_PROVIDERS, supportsOAuthAccounts, type OAuthAccountPools, type OAuthAccountProvider, type OAuthAccountView } from '../shared/oauth-accounts'

const STORE_FILE = join(YAN_DIR, 'oauth-accounts.json')

type Credential = { type: 'oauth'; access: string; refresh: string; expires: number; [key: string]: unknown }
export interface OAuthAccountTarget extends OAuthAccountView {
  credential: Credential
}
type Result = { ok: boolean; error?: string }
type StoredAccount = { key: string; identity: string; email?: string; label?: string; credential: Credential }
type Store = { version: 1; providers: Partial<Record<OAuthAccountProvider, StoredAccount[]>> }

let chain: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn)
  chain = next.catch(() => undefined)
  return next
}

function isCredential(value: unknown): value is Credential {
  const c = value as Partial<Credential> | null
  return !!c && c.type === 'oauth' && typeof c.access === 'string' && !!c.access && typeof c.refresh === 'string' && typeof c.expires === 'number'
}

function sameCredential(a: Credential, b: Credential): boolean {
  return (a.enterpriseUrl ?? 'github.com') === (b.enterpriseUrl ?? 'github.com') &&
    (a.access === b.access || (!!a.refresh && a.refresh === b.refresh))
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

async function readStore(): Promise<Store> {
  const text = await readCredentialFile(STORE_FILE)
  if (text === null) return { version: 1, providers: {} }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  const store = raw as Store | null
  if (!store || store.version !== 1 || !store.providers || typeof store.providers !== 'object' || Array.isArray(store.providers) ||
      Object.entries(store.providers).some(([provider, accounts]) => !supportsOAuthAccounts(provider) || !Array.isArray(accounts) ||
        accounts.some((a) => !a || typeof a.key !== 'string' || typeof a.identity !== 'string' || !isCredential(a.credential)))) {
    await copyFile(STORE_FILE, `${STORE_FILE}.corrupt.bak`, constants.COPYFILE_EXCL).catch(() => undefined)
    throw new Error(pick(`账号列表格式无效；为保护已保存的账号，已拒绝写入：${STORE_FILE}`, `Invalid account list format; write refused to protect saved accounts: ${STORE_FILE}`))
  }
  return store
}

async function writeStore(store: Store, background = false): Promise<void> {
  await writeCredentialFile(STORE_FILE, JSON.stringify(store, null, 2) + '\n', { background })
}

async function profile(url: string, access: string, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const response = await net.fetch(url, { headers: { Authorization: `Bearer ${access}`, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json() as Record<string, unknown>
}

async function identity(provider: OAuthAccountProvider, credential: Credential): Promise<{ identity: string; email?: string; label?: string }> {
  const claims = decodeJwtClaims(credential.access)
  const subject = string(claims.sub)
  const email = string(claims.email)
  const domain = string(credential.enterpriseUrl) ?? 'github.com'
  if (subject) return { identity: `${provider}:${domain}:${subject}`, email }
  try {
    if (provider === 'anthropic') {
      const data = await profile('https://api.anthropic.com/api/oauth/profile', credential.access, { 'anthropic-beta': 'oauth-2025-04-20', ...electronUserAgentHeader() })
      const account = data.account as Record<string, unknown> | undefined
      const organization = data.organization as Record<string, unknown> | undefined
      if (string(account?.uuid)) return { identity: `anthropic:${string(organization?.uuid) ?? ''}:${account!.uuid}`, email: string(account?.email_address) }
    }
    if (provider === 'github-copilot' && domain === 'github.com' && credential.refresh) {
      const data = await profile('https://api.github.com/user', credential.refresh)
      const userId = string(data.id) ?? (typeof data.id === 'number' && Number.isFinite(data.id) ? String(data.id) : undefined)
      if (userId) return { identity: `github-copilot:${domain}:${userId}`, email: string(data.email), label: string(data.login) }
    }
  } catch {
  }
  const fingerprint = createHash('sha256').update(credential.refresh || credential.access).digest('hex')
  return { identity: `${provider}:${domain}:credential:${fingerprint}`, email }
}

const isProvisional = (account: StoredAccount): boolean => account.identity.includes(':credential:')

async function upsert(store: Store, provider: OAuthAccountProvider, credential: Credential): Promise<StoredAccount> {
  const accounts = store.providers[provider] ??= []
  let account = accounts.find((a) => sameCredential(a.credential, credential))
  if (account && isProvisional(account)) {
    // 上次查身份失败留下的指纹记录：这次查到了就并回原记录
    const info = await identity(provider, credential)
    if (!info.identity.includes(':credential:')) {
      const original = accounts.find((a) => a !== account && a.identity === info.identity)
      if (original) {
        accounts.splice(accounts.indexOf(account), 1)
        original.email = info.email ?? original.email
        account = original
      } else {
        account.identity = info.identity
        account.email = info.email ?? account.email
        if (info.label) account.label ??= info.label
      }
    }
  } else if (!account) {
    const info = await identity(provider, credential)
    account = accounts.find((a) => a.identity === info.identity)
    if (!account) {
      account = { key: `oauth:${provider}:${randomUUID()}`, ...info, credential }
      accounts.push(account)
    } else {
      account.email = info.email ?? account.email
    }
  }
  account.credential = credential
  return account
}

function view(account: StoredAccount, activeKey?: string): OAuthAccountView {
  return { key: account.key, email: account.email, label: account.label, active: account.key === activeKey }
}

export function captureActiveOAuthAccount(provider: string): Promise<{ key: string; credential: Credential } | undefined> {
  return serial(async () => {
    if (!supportsOAuthAccounts(provider)) return undefined
    const current = await readAuthEntry(provider)
    if (!isCredential(current)) return undefined
    const store = await readStore()
    const account = await upsert(store, provider, current)
    await writeStore(store)
    return { key: account.key, credential: current }
  })
}

export function findActiveOAuthAccountKey(provider: string): Promise<string | undefined> {
  return serial(async () => {
    if (!supportsOAuthAccounts(provider)) return undefined
    const current = await readAuthEntry(provider)
    if (!isCredential(current)) return undefined
    const accounts = (await readStore()).providers[provider]
    const matched = accounts?.find((a) => sameCredential(a.credential, current))
    if (matched) return matched.key
    const subject = string(decodeJwtClaims(current.access).sub)
    if (!subject) {
      const info = await identity(provider, current)
      return accounts?.find((a) => a.identity === info.identity)?.key
    }
    const identityKey = `${provider}:${string(current.enterpriseUrl) ?? 'github.com'}:${subject}`
    return accounts?.find((a) => a.identity === identityKey)?.key
  })
}

export function listOAuthAccounts(): Promise<OAuthAccountPools> {
  return serial(async () => {
    const store = await readStore()
    const auth = await readAuth()
    const result: OAuthAccountPools = {}
    await Promise.all(OAUTH_ACCOUNT_PROVIDERS.map(async (provider) => {
      const current = auth[provider]
      const active = isCredential(current) ? await upsert(store, provider, current) : undefined
      const accounts = store.providers[provider]
      if (accounts?.length) result[provider] = accounts.map((a) => view(a, active?.key))
    }))
    await writeStore(store, true)
    return result
  })
}

async function mutate(provider: string, work: (store: Store, provider: OAuthAccountProvider) => Promise<void>): Promise<Result> {
  try {
    if (!supportsOAuthAccounts(provider)) throw new Error(pick('这个服务不支持订阅账号管理', 'This provider does not support subscription account management'))
    await serial(async () => work(await readStore(), provider))
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function switchOAuthAccount(provider: string, key: string): Promise<Result> {
  return mutate(provider, async (store, id) => {
    const target = store.providers[id]?.find((a) => a.key === key)
    if (!target) throw new Error(accountGone())
    await updateAuthFile(async (auth) => {
      const current = auth[id]
      if (isCredential(current)) await upsert(store, id, current)
      await writeStore(store)
      auth[id] = target.credential
      return { write: true, result: undefined }
    })
  })
}

/** 登录要几分钟，期间旧账号的令牌可能已被会话刷新：换上新登录前在锁内先存好它的最新令牌 */
export function installOAuthLogin(provider: string, credential: Record<string, unknown>): Promise<Result> {
  return mutate(provider, async (store, id) => {
    await updateAuthFile(async (auth) => {
      const current = auth[id]
      if (isCredential(current)) {
        await upsert(store, id, current)
        await writeStore(store)
      }
      auth[id] = credential
      return { write: true, result: undefined }
    })
  })
}

export async function removeOAuthAccount(provider: string, key: string): Promise<Result & { wasActive: boolean }> {
  let wasActive = false
  const result = await mutate(provider, async (store, id) => {
    await updateAuthFile(async (auth) => {
      const current = auth[id]
      const active = isCredential(current) ? await upsert(store, id, current) : undefined
      if (!store.providers[id]?.some((a) => a.key === key)) throw new Error(accountGone())
      wasActive = active?.key === key
      store.providers[id] = store.providers[id]!.filter((a) => a.key !== key)
      await writeStore(store)
      if (wasActive) delete auth[id]
      return { write: wasActive, result: undefined }
    })
  })
  return { ...result, wasActive }
}

export function renameOAuthAccount(provider: string, key: string, label: string): Promise<Result> {
  return mutate(provider, async (store, id) => {
    const account = store.providers[id]?.find((a) => a.key === key)
    if (!account) throw new Error(accountGone())
    const name = String(label ?? '').trim().slice(0, 40)
    if (!name) throw new Error(pick('备注不能为空', 'Note cannot be empty'))
    account.label = name
    await writeStore(store)
  })
}

export function clearOAuthAccounts(provider: string): Promise<Result> {
  return mutate(provider, async (store, id) => {
    await updateAuthFile(async (auth) => {
      delete store.providers[id]
      await writeStore(store)
      const hadCredential = id in auth
      delete auth[id]
      return { write: hadCredential, result: undefined }
    })
  })
}

export function oauthAccountTargets(provider: OAuthAccountProvider): Promise<OAuthAccountTarget[]> {
  return serial(async () => {
    const store = await readStore()
    const current = await readAuthEntry(provider)
    const active = isCredential(current) ? await upsert(store, provider, current) : undefined
    if (active) await writeStore(store, true)
    return (store.providers[provider] ?? []).map((a) => ({ ...view(a, active?.key), credential: a.credential }))
  })
}

const CLAUDE_REFRESH_MARGIN_MS = 60_000

/** 取一个 Claude 账号（不传 key 就是当前账号），访问令牌快过期时先刷新并存回；不切换当前账号 */
export function freshClaudeAccount(key?: string): Promise<OAuthAccountTarget | undefined> {
  return serial(async () => {
    const provider = 'anthropic'
    const expiring = (credential: Credential): boolean => credential.expires <= Date.now() + CLAUDE_REFRESH_MARGIN_MS
    const refreshed = (credential: Credential): Promise<Credential> => rotateCredential(credential, expiring, async (latest) => ({
      ...latest,
      ...await refreshClaudeTokens(latest.refresh, (url, init) => net.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), 'User-Agent': NODE_USER_AGENT } }))
    }))
    const store = await readStore()
    const current = await readAuthEntry(provider)
    const active = isCredential(current) ? await upsert(store, provider, current) : undefined
    const account = key === undefined ? active : store.providers[provider]?.find((a) => a.key === key)
    if (!account) return undefined
    if (expiring(account.credential)) {
      if (account === active) {
        // pi 也会刷新当前账号：拿同一把锁，在锁内重读，已被刷新或换号就不再动
        account.credential = await updateAuthFile(async (auth) => {
          const latest = auth[provider]
          if (!isCredential(latest) || !sameCredential(latest, account.credential) || !expiring(latest)) {
            return { write: false, result: isCredential(latest) && sameCredential(latest, account.credential) ? latest : account.credential }
          }
          const next = await refreshed(latest)
          auth[provider] = next
          return { write: true, result: next }
        }, { retryRotationWrite: true })
      } else account.credential = await refreshed(account.credential)
    }
    await saveRotatedCredential(() => writeStore(store, true))
    return { ...view(account, active?.key), credential: account.credential }
  })
}

function accountGone(): string {
  return pick('找不到这个账号，可能已被删除', 'Account not found; it may have been deleted')
}
