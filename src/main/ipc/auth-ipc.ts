import { pick } from '../../shared/ui-lang'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { BrowserWindow, dialog, type OpenDialogOptions } from 'electron'
import type { IpcRegistrar } from './registrar'
import { getSettings, updateSettings } from '../settings'
import { resolvePi } from '../protocol'
import type { CustomProviderInput, LocalLauncherInput, LocalModelInput } from '../../shared/custom-provider'
import { discoverCustomProviderModels, listCustomProviders, removeCustomProvider, saveCustomProvider, testCustomProviderBillable, testCustomProviderEndpoint } from '../custom-providers'
import { authFileInfo, clearAuth, listAuthProviders } from '../credentials'
import { credentialBackupProgress, portableCredentialLock, portablePasswordState, removeCredentialBackups, sweepCredentialFiles } from '../credential-vault'
import { checkProviderKey, type ProviderEndpoint } from '../api-key-check'
import { setPortablePasswordLater } from '../portable-unlock-window'
import { addApiKey, captureActiveApiKey, clearApiKeys, listApiKeyPools, removeApiKey, renameApiKey, switchApiKey } from '../api-key-pool'
import { detectToolchain } from '../toolchain'
import { syncCustomProviderModelsNow } from '../provider-model-sync-host'
import { detectLocalModelServers } from '../local-models'
import { addLocalModel, detectLocalLauncher, listLocalLaunchers, removeLocalModel, renameLocalModel, saveLocalLauncher } from '../local-model-launch'
import { cancelCodexLogin, startCodexLogin } from '../oauth'
import { answerOAuthPrompt, cancelOAuthLogin, startOAuthLogin } from '../oauth-providers'
import type { OAuthLoginEvent } from '../../shared/ipc'
import { accountQuotaReport, consumeResetCredit, invalidateAccountQuotaReport } from '../account-quota'
import { captureActiveCodexAccount, clearCodexAccounts, codexInstances, listCodexAccounts, removeCodexAccount, switchCodexAccount } from '../codex-accounts'
import { captureActiveOAuthAccount, clearOAuthAccounts, listOAuthAccounts, removeOAuthAccount, renameOAuthAccount, switchOAuthAccount } from '../oauth-accounts'
import { supportsOAuthAccounts } from '../../shared/oauth-accounts'
import { isRestoredReadonly, restoredReadonlyMessage } from '../restored-readonly'

export interface AuthIpcDeps {
  restartAgent(reason: string, provider?: string): Promise<void>
  providerEndpoint(provider: string): Promise<ProviderEndpoint | null>
  sendOAuthEvent(event: OAuthLoginEvent): void
  codexSessions?(): { provider: string; id: string }[]
}

export function registerAuthIpc(ipc: IpcRegistrar, deps: AuthIpcDeps): void {
  const { handle } = ipc
  const { restartAgent, sendOAuthEvent } = deps
  const pruneBadges = async (known?: Map<string, string>): Promise<void> => {
    try {
      if (isRestoredReadonly()) return
      const badges = (await getSettings()).codexBadges
      if (!badges) return
      const slots = known ?? await codexInstances()
      const stale = new Set(Object.keys(badges).filter(id => !slots.has(id)))
      if (!stale.size) return
      await updateSettings(({ codexBadges }) => {
        const kept = Object.entries(codexBadges ?? {}).filter(([id]) => !stale.has(id))
        return { codexBadges: kept.length ? Object.fromEntries(kept) : undefined }
      })
    } catch (error) {
      console.error('[auth] 清理 ChatGPT 账号角标失败', error instanceof Error ? error.name : 'Error')
    }
  }
  handle('yan:authProviders', async (deep?: boolean) => {
    const s = await getSettings()
    const probe = resolvePi({ override: s.piBin })
    return listAuthProviders({ cmd: probe.cmd, args: probe.args }, !!deep)
  })
  const saveKey = async (provider: string, key: string, label?: string): Promise<{ ok: boolean; error?: string }> => {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    const saved = await captureActiveOAuthAccount(provider)
    const r = await addApiKey(provider, key, label, saved?.credential)
    if (r.ok) {
      invalidateAccountQuotaReport()
      void restartAgent('API key 已更新').catch((error) => console.error('[auth] 凭证更新后刷新失败', error))
    }
    return r
  }
  handle('yan:clearAuth', async (provider: string) => {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    const r = provider === 'openai-codex' ? await clearCodexAccounts()
      : supportsOAuthAccounts(provider) ? await clearOAuthAccounts(provider) : await clearAuth(provider)
    if (r.ok) {
      invalidateAccountQuotaReport()
      const keys = provider !== 'openai-codex' ? await clearApiKeys(String(provider ?? '')) : { ok: true }
      void restartAgent('凭证已清除').catch((error) => console.error('[auth] 凭证清除后刷新失败', error))
      if (provider === 'openai-codex') await pruneBadges(new Map())
      if (!keys.ok) return keys
    }
    return r
  })
  handle('yan:apiKeys', async () => listApiKeyPools())
  handle('yan:addApiKey', async (provider: unknown, key: unknown, label?: unknown) =>
    saveKey(String(provider ?? ''), String(key ?? ''), typeof label === 'string' ? label : undefined)
  )
  handle('yan:checkApiKey', async (provider: unknown, key: unknown) =>
    checkProviderKey({ key: String(key ?? ''), endpoint: () => deps.providerEndpoint(String(provider ?? '')) })
  )
  handle('yan:switchApiKey', async (provider: unknown, id: unknown) => {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    const saved = await captureActiveOAuthAccount(String(provider ?? ''))
    const r = await switchApiKey(String(provider ?? ''), String(id ?? ''), saved?.credential)
    if (r.ok) {
      invalidateAccountQuotaReport()
      void restartAgent('API key 已切换').catch((error) => console.error('[auth] 凭证更新后刷新失败', error))
    }
    return r
  })
  handle('yan:renameApiKey', async (provider: unknown, id: unknown, label: unknown) =>
    isRestoredReadonly() ? { ok: false, error: restoredReadonlyMessage() } : renameApiKey(String(provider ?? ''), String(id ?? ''), String(label ?? ''))
  )
  handle('yan:removeApiKey', async (provider: unknown, id: unknown) => {
    if (isRestoredReadonly()) return { ok: false, wasActive: false, error: restoredReadonlyMessage() }
    const r = await removeApiKey(String(provider ?? ''), String(id ?? ''))
    if (r.ok) {
      invalidateAccountQuotaReport()
      if (r.wasActive) void restartAgent('API key 已移除').catch((error) => console.error('[auth] 移除 key 后刷新失败', error))
    }
    return r
  })
  handle('yan:authFileInfo', async () => authFileInfo())
  handle('yan:credentialBackups', async () => credentialBackupProgress())
  handle('yan:removeCredentialBackups', async () => {
    if (isRestoredReadonly()) return { ok: false, removed: 0, failed: 0, skipped: 0, error: restoredReadonlyMessage() }
    try {
      const { removed, failed, skipped } = await removeCredentialBackups((file) => rm(file))
      return { ok: failed.length === 0, removed: removed.length, failed: failed.length, skipped: skipped.length }
    } catch (error) {
      return { ok: false, removed: 0, failed: 0, skipped: 0, error: error instanceof Error ? error.message : String(error) }
    }
  })
  handle('yan:portablePasswordState', async () => portablePasswordState())
  // 跨窗口串行处理设锁和迁移，重试时复用已提交的锁，绝不换密钥。
  let settingPortablePassword = false
  handle('yan:setPortablePassword', async () => {
    const lock = portableCredentialLock
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    const unavailable = { ok: false, error: pick('当前不能设置便携版密码', 'A portable password cannot be set right now') }
    if (!lock || settingPortablePassword) return unavailable
    settingPortablePassword = true
    try {
      const state = await portablePasswordState(lock)
      if (state === 'skipped') {
        if (!lock.isSkipped()) return unavailable
        if (!(await setPortablePasswordLater(lock, BrowserWindow.getFocusedWindow()))) return { ok: false }
      } else if (state === 'set') {
        // 后台扫描可能在用户点「重试」前已完成。
        return { ok: true }
      } else if (state !== 'pending') return unavailable
      await sweepCredentialFiles(undefined, { countStart: false })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      settingPortablePassword = false
    }
  })
  handle('yan:toolchainStatus', async () => detectToolchain())
  handle('yan:customProviders', async () => listCustomProviders())
  handle('yan:saveCustomProvider', async (input: CustomProviderInput) => {
    if (isRestoredReadonly()) return { ok: false, errors: [restoredReadonlyMessage()] }
    const r = await saveCustomProvider(input)
    if (r.ok) void restartAgent('自定义服务已更新').catch((error) => console.error('[auth] 凭证更新后刷新失败', error))
    return r
  })
  handle('yan:discoverCustomModels', async (input: Partial<CustomProviderInput>) => discoverCustomProviderModels(input))
  handle('yan:syncCustomProviderModels', async (id: unknown) => {
    if (isRestoredReadonly()) return { ok: false, added: [], message: restoredReadonlyMessage() }
    const r = await syncCustomProviderModelsNow(String(id ?? ''))
    if (r.ok && r.added.length) void restartAgent('自定义服务模型已同步').catch((error) => console.error('[auth] 同步模型后刷新失败', error))
    return r
  })
  handle('yan:detectLocalModels', async () => detectLocalModelServers())
  handle('yan:localLaunchers', async () => listLocalLaunchers())
  handle('yan:saveLocalLauncher', async (provider: string, input: LocalLauncherInput) => {
    if (isRestoredReadonly()) throw new Error(restoredReadonlyMessage())
    const value = (input && typeof input === 'object' ? input : {}) as Partial<LocalLauncherInput>
    if (typeof value.modelId === 'string' && value.modelId.trim()) {
      return saveLocalLauncher(String(provider ?? ''), {
        modelId: value.modelId,
        modelCommand: String(value.modelCommand ?? value.command ?? '')
      })
    }
    return saveLocalLauncher(String(provider ?? ''), {
      ...(value.command !== undefined ? { command: String(value.command) } : {}),
      ...(value.stopCommand !== undefined ? { stopCommand: String(value.stopCommand) } : {}),
      ...(value.idleUnload !== undefined ? { idleUnload: value.idleUnload !== false } : {})
    })
  })
  handle('yan:renameLocalModel', async (provider: string, modelId: string, name: string) => {
    if (isRestoredReadonly()) throw new Error(restoredReadonlyMessage())
    const next = await renameLocalModel(String(provider ?? ''), String(modelId ?? ''), String(name ?? ''))
    void restartAgent('local model renamed').catch((error) => console.error('[auth] refresh after model rename failed', error))
    return next
  })
  handle('yan:addLocalModel', async (provider: string, input: LocalModelInput) => {
    if (isRestoredReadonly()) throw new Error(restoredReadonlyMessage())
    const value = (input && typeof input === 'object' ? input : {}) as Partial<LocalModelInput>
    const result = await addLocalModel(String(provider ?? ''), {
      id: String(value.id ?? ''),
      ...(typeof value.name === 'string' ? { name: value.name } : {}),
      ...(typeof value.contextWindow === 'number' ? { contextWindow: value.contextWindow } : {}),
      ...(typeof value.maxTokens === 'number' ? { maxTokens: value.maxTokens } : {}),
      ...(value.reasoning === true ? { reasoning: true } : {}),
      ...(Array.isArray(value.input) ? { input: value.input } : {}),
      ...(typeof value.command === 'string' ? { command: value.command } : {})
    })
    void restartAgent('local model added').catch((error) => console.error('[auth] refresh after model add failed', error))
    return result
  })
  handle('yan:removeLocalModel', async (provider: string, modelId: string) => {
    if (isRestoredReadonly()) throw new Error(restoredReadonlyMessage())
    const next = await removeLocalModel(String(provider ?? ''), String(modelId ?? ''))
    void restartAgent('local model removed').catch((error) => console.error('[auth] refresh after model remove failed', error))
    return next
  })
  handle('yan:pickLocalLauncher', async (current?: string) => {
    const bare = String(current ?? '').trim().replace(/^"(.*)"$/, '$1')
    const near = bare && existsSync(bare) ? bare : undefined
    const options: OpenDialogOptions = {
      title: pick('选择本地模型的启动脚本或程序', 'Choose the start script or program for the local model'),
      properties: ['openFile'],
      filters: [
        { name: pick('启动脚本或程序', 'Start scripts or programs'), extensions: ['bat', 'cmd', 'ps1', 'exe'] },
        { name: pick('所有文件', 'All files'), extensions: ['*'] }
      ],
      ...(near ? { defaultPath: near } : {})
    }
    const parent = BrowserWindow.getFocusedWindow()
    const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
    return picked.canceled ? null : picked.filePaths[0] ?? null
  })
  handle('yan:detectLocalLauncher', async (provider: string, modelId?: string) => detectLocalLauncher(String(provider ?? ''), typeof modelId === 'string' ? modelId : undefined))
  handle('yan:removeCustomProvider', async (id: string) => {
    if (isRestoredReadonly()) return { ok: false, errors: [restoredReadonlyMessage()] }
    const r = await removeCustomProvider(id)
    if (r.ok) void restartAgent('自定义服务已移除').catch((error) => console.error('[auth] 凭证更新后刷新失败', error))
    return r
  })
  handle('yan:testCustomProvider', async (id: string, mode: 'endpoint' | 'billable', modelId?: string) => {
    if (mode === 'endpoint') return await testCustomProviderEndpoint(id)
    if (mode !== 'billable') {
      return { ok: false, mode: 'endpoint' as const, ms: 0, message: pick('测试模式无效', 'Invalid test mode') }
    }
    if (isRestoredReadonly()) return { ok: false, mode: 'billable' as const, ms: 0, message: restoredReadonlyMessage() }
    const current = await getSettings()
    const probe = resolvePi(current.piBin ? { override: current.piBin } : {})
    return await testCustomProviderBillable({ id, modelId: modelId ?? '', piBin: probe.args.at(-1) ?? '' })
  })

  handle('yan:codexLogin', async () => {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    try {
      await captureActiveCodexAccount()
    } catch (error) {
      return { ok: false, error: pick(`无法安全保存当前 ChatGPT 账号，已取消登录：${error instanceof Error ? error.message : String(error)}`, `Could not safely save the current ChatGPT account; sign-in canceled: ${error instanceof Error ? error.message : String(error)}`) }
    }
    const r = await startCodexLogin()
    if (r.ok) {
      invalidateAccountQuotaReport()
      void restartAgent('ChatGPT 登录').catch((error) => console.error('[auth] 凭证更新后刷新失败', error))
      try {
        await captureActiveCodexAccount()
      } catch (error) {
        return { ok: false, error: pick(`ChatGPT 已登录，但保存账号列表失败：${error instanceof Error ? error.message : String(error)}`, `Signed in to ChatGPT, but saving the account list failed: ${error instanceof Error ? error.message : String(error)}`) }
      }
    }
    return r
  })
  handle('yan:codexLoginCancel', async () => {
    cancelCodexLogin()
  })

  handle('yan:oauthLogin', async (provider: string) => {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (!supportsOAuthAccounts(provider)) return { ok: false, error: pick('这个服务不支持应用内登录', 'This service does not support in-app sign-in') }
    try {
      const savedKey = await captureActiveApiKey(provider)
      if (!savedKey.ok) return savedKey
      await captureActiveOAuthAccount(provider)
    } catch (error) {
      return { ok: false, error: pick(`无法安全保存当前凭证，已取消登录：${error instanceof Error ? error.message : String(error)}`, `Could not safely save the current credentials; sign-in canceled: ${error instanceof Error ? error.message : String(error)}`) }
    }
    const s = await getSettings()
    const probe = resolvePi({ override: s.piBin })
    const r = await startOAuthLogin({ provider, piEntry: probe.args.at(-1) ?? '', send: sendOAuthEvent })
    if (r.ok) {
      invalidateAccountQuotaReport()
      void restartAgent('订阅登录').catch((error) => console.error('[auth] 凭证更新后刷新失败', error))
      try {
        await captureActiveOAuthAccount(provider)
      } catch (error) {
        return { ok: false, error: pick(`已登录，但保存账号列表失败：${error instanceof Error ? error.message : String(error)}`, `Signed in, but saving the account list failed: ${error instanceof Error ? error.message : String(error)}`) }
      }
    }
    return r
  })
  handle('yan:oauthLoginAnswer', async (provider: string, promptId: number, value: string) =>
    answerOAuthPrompt(String(provider ?? ''), Number(promptId), String(value ?? ''))
  )
  handle('yan:oauthLoginCancel', async (provider: string) => {
    cancelOAuthLogin(String(provider ?? '') || undefined)
  })

  handle('yan:oauthAccounts', async () => listOAuthAccounts())
  handle('yan:oauthAccountSwitch', async (provider: string, key: string) => {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    if (!supportsOAuthAccounts(provider)) return { ok: false, error: pick('这个服务不支持订阅账号管理', 'This service does not support subscription account management') }
    const saved = await captureActiveApiKey(provider)
    if (!saved.ok) return saved
    const r = await switchOAuthAccount(provider, key)
    if (r.ok) {
      invalidateAccountQuotaReport()
      void restartAgent('订阅账号已切换', provider).catch((error) => console.error('[auth] 换号后刷新失败', error))
    }
    return r
  })
  handle('yan:oauthAccountRemove', async (provider: string, key: string) => {
    if (isRestoredReadonly()) return { ok: false, wasActive: false, error: restoredReadonlyMessage() }
    const r = await removeOAuthAccount(provider, key)
    if (r.ok) {
      invalidateAccountQuotaReport()
      if (r.wasActive) void restartAgent('订阅账号已移除').catch((error) => console.error('[auth] 移除账号后刷新失败', error))
    }
    return r
  })
  handle('yan:oauthAccountRename', async (provider: string, key: string, label: string) =>
    isRestoredReadonly() ? { ok: false, error: restoredReadonlyMessage() } : renameOAuthAccount(provider, key, label)
  )

  handle('yan:accountQuota', async () => {
    const report = await accountQuotaReport()
    const sessions = deps.codexSessions?.() ?? []
    if (!sessions.length && !report.cards.some(card => card.provider === 'openai-codex')) return report
    const slots = await codexInstances().catch(() => new Map<string, string>())
    const owners = sessions.some(s => !slots.has(s.provider))
      ? await codexInstances(undefined, { includeAliases: true }).catch(() => slots)
      : slots
    return { ...report, cards: report.cards.map(card => {
      const sessionIds = sessions.filter(s => owners.get(s.provider) === card.key).map(s => s.id)
      const instance = slots.size > 1 ? [...slots].find(([, key]) => key === card.key)?.[0] : undefined
      return { ...card, ...(instance && { instance }), ...(sessionIds.length && { sessionIds }) }
    }) }
  })
  handle('yan:accountResetCredit', async (provider: unknown, key: unknown, creditId: unknown) =>
    isRestoredReadonly() ? { ok: false, error: restoredReadonlyMessage() } : consumeResetCredit(String(provider ?? ''), String(key ?? ''), String(creditId ?? ''))
  )
  handle('yan:codexAccounts', async () => {
    const accounts = await listCodexAccounts()
    const slots = accounts.length >= 2 ? await codexInstances() : undefined
    await pruneBadges(slots)
    if (!slots) return accounts
    return accounts.map(account => ({ ...account, instance: [...slots].find(([, key]) => key === account.key)?.[0] }))
  })
  handle('yan:codexAccountSwitch', async (key: unknown) => {
    if (isRestoredReadonly()) return { ok: false, error: restoredReadonlyMessage() }
    const r = await switchCodexAccount(String(key ?? ''))
    if (r.ok) {
      invalidateAccountQuotaReport()
      void restartAgent('ChatGPT 账号已切换').catch((error) => console.error('[auth] 换号后刷新失败', error))
    }
    return r
  })
  handle('yan:codexAccountRemove', async (key: unknown) => {
    if (isRestoredReadonly()) return { ok: false, wasActive: false, error: restoredReadonlyMessage() }
    const r = await removeCodexAccount(String(key ?? ''))
    if (r.ok) {
      invalidateAccountQuotaReport()
      if (r.wasActive) void restartAgent('ChatGPT 账号已移除').catch((error) => console.error('[auth] 移除账号后刷新失败', error))
      await pruneBadges()
    }
    return r
  })
}
