import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeUsageWindows } from '../shared/account-quota'
import type { QuotaWindow } from '../shared/ipc'
import { subscriptionAccountName, type Subscription } from '../shared/subscription-schedule'
import { pick } from '../shared/ui-lang'
import { providerUsesOAuth } from './auth-blip'
import { claudeUsage } from './claude-usage'
import { CODEX } from '../shared/codex-provider'
import { codexAccess, codexAccountTargets, codexInstances, listCodexAccounts } from './codex-accounts'
import { freshClaudeAccount, listOAuthAccounts } from './oauth-accounts'
import { PI_AGENT_DIR } from './paths'
import { completePluginText, ModelCallError } from './plugin-completion'
import { fetchCodexUsage, providerQuota } from './quota'
import { parseModelsJson } from './quota-credentials'

type Credential = { type: 'oauth'; access: string; accountId?: string; [key: string]: unknown }

async function accounts(provider: Subscription): Promise<Array<{ key: string; label?: string }>> {
  return provider === 'openai-codex' ? listCodexAccounts() : (await listOAuthAccounts()).anthropic ?? []
}

async function resolve(provider: Subscription, key: string): Promise<{ active: boolean; credential?: Credential } | undefined> {
  if (provider === 'anthropic') return freshClaudeAccount(key)
  const target = (await codexAccountTargets()).find((account) => account.key === key)
  return target && { active: target.active, credential: target.credential && { ...target.credential } }
}

export async function subscriptionSignedIn(provider: Subscription, key?: string): Promise<boolean> {
  return key === undefined ? providerUsesOAuth(provider) : (await accounts(provider)).some((account) => account.key === key)
}

export async function subscriptionWindows(provider: Subscription, key?: string): Promise<QuotaWindow[] | undefined> {
  if (key === undefined) {
    // 长时间没用 Claude 时令牌会过期，额度接口不会自己刷新
    if (provider === 'anthropic') await freshClaudeAccount().catch(() => undefined)
    return (await providerQuota(provider)).windows
  }
  const account = await resolve(provider, key)
  if (!account) return undefined
  if (account.active) return (await providerQuota(provider)).windows
  if (!account.credential) return undefined
  const { access, accountId } = account.credential
  return provider === 'anthropic' ? claudeUsageWindows(await claudeUsage(access)) : (await fetchCodexUsage(access, accountId ?? '')).windows
}

/** 通知里的账号名；跟随当前账号时不带 */
export async function subscriptionAccountLabel(provider: Subscription, key?: string): Promise<string | undefined> {
  if (key === undefined) return undefined
  const list = await accounts(provider)
  const index = list.findIndex((account) => account.key === key)
  return index < 0 ? undefined : pick(subscriptionAccountName(list[index], index, false), subscriptionAccountName(list[index], index, true))
}

export async function sendSubscriptionPing(provider: Subscription, model: string, signal: AbortSignal, key?: string): Promise<void> {
  let legacy: Credential | undefined
  if (provider === CODEX && key !== undefined) {
    const slot = [...await codexInstances()].find(([, id]) => id === key)?.[0]
    if (!slot || !model.startsWith(`${CODEX}/`)) throw new Error('account unavailable')
    try {
      await completePluginText(slot + model.slice(CODEX.length), 'Reply only with OK.', 'ping', signal)
      return
    } catch (error) {
      // Only the pre-prompt handshake can select the old, isolated ping path.
      if (!(error instanceof ModelCallError) || error.kind !== 'legacy-codex' || signal.aborted) throw error
      const grant = await codexAccess(slot)
      if (!grant) throw new Error('account unavailable')
      legacy = { type: 'oauth', ...grant }
    }
  }
  const ping = (agentDir?: string): Promise<string> => completePluginText(model, 'Reply only with OK.', 'ping', signal, agentDir)
  const account = legacy ? { active: false, credential: legacy } : key === undefined ? undefined : await resolve(provider, key)
  if (key === undefined || account?.active) {
    await ping()
    return
  }
  if (!account?.credential) throw new Error('account unavailable')
  const dir = await mkdtemp(join(tmpdir(), 'inkstone-ping-'))
  try {
    // 只交出访问令牌：刷新令牌用一次就作废，子进程若自行轮换，备用账号会掉线
    const credential = { ...account.credential, refresh: '', expires: Date.now() + 60 * 60_000 }
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ [provider]: credential }), { mode: 0o600 })
    if (!legacy) await copyModels(provider, dir)
    await ping(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

// 模型目录照搬；models.json 里可能有别家的密钥，只带这一家的配置
async function copyModels(provider: Subscription, dir: string): Promise<void> {
  await copyFile(join(PI_AGENT_DIR, 'models-store.json'), join(dir, 'models-store.json')).catch(() => undefined)
  const raw = await readFile(join(PI_AGENT_DIR, 'models.json'), 'utf8').catch(() => '')
  if (!raw) return
  const own = (parseModelsJson(raw) as { providers?: Record<string, unknown> } | null)?.providers?.[provider]
  if (own) await writeFile(join(dir, 'models.json'), JSON.stringify({ providers: { [provider]: own } }), { mode: 0o600 })
}
