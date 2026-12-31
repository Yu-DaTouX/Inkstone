import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { AuthProviderInfo } from '../../../../../shared/ipc'
import { credentialVaultMessage } from '../../../../../shared/credential-vault'
import { useI18n, useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { refreshModelsAfterRestart } from '../../../state/refresh-models'
import { coalesce } from '../../../lib/coalesce'
import { SettingsConfirm } from '../coss/dialogs'
import { ChevronRight, ExternalLink, Info, RefreshCw, Trash2 } from '../../../ui/icons'
import { providerKeyPage } from '../../../../../shared/provider-key-url'
import { Spinner } from '../../../ui-coss/spinner'
import { canRemoveCredential, credentialFromEnv, entryState, type ServiceState } from './models-model'
import { Badge, Button, Input, SettingsAlert, SettingsCard, SettingsEmpty, SettingsFold, SettingsLine, SettingsPath, SettingsReveal, SettingsSwitch } from '../coss/kit'
import { settingsText } from '../settings-text'
import { PiThinkingLevelsGroup } from '../general/PiNativeSettings'
import { PiModelsJsonEditor } from './PiModelsJsonEditor'
import { AntigravitySettingsRow } from './AntigravitySettingsRow'
import { ApiKeyList } from './ApiKeyList'
import { SubscriptionAccountList } from './SubscriptionAccountList'
import { supportsOAuthAccounts, type OAuthAccountPools, type OAuthAccountView } from '../../../../../shared/oauth-accounts'
import type { CodexAccountView } from '../../../../../shared/account-quota'
import type { ApiKeyPools, ApiKeyView } from '../../../../../shared/api-keys'
import { CustomEndpointSettings } from './CustomEndpointSettings'
import { LocalLaunchSettings } from './LocalLaunchSettings'
import { ImageGenerationSettings } from './ImageGenerationSettings'
import { ModelVisibilityGroup } from './ModelVisibilityGroup'
import { BrandSwitch } from './BrandSwitch'
import { brandName, brandOf, defaultVariant, detectVariant, type ProviderBrand } from './provider-brands'
import { useModelsText } from './models-text'
import { OAuthPanel, PROVIDER_HINT, PROVIDER_NAME, authIdOf, readableAuthError, useProviderAuth } from './provider-auth'
import { LoginMessageBody, LoginStuckHint } from './login-help'

const EMPTY: never[] = []

export function ModelsSettings(): ReactElement {
  const t = useT()
  const text = useModelsText()
  const codexBadges = useStore(s => s.settings?.codexBadges)
  const accountFailover = useStore((s) => s.settings?.accountFailover === true)
  const keyFailover = useStore((s) => s.settings?.apiKeyFailover === true)
  const patchSettings = useStore((s) => s.patchSettings)
  const labels = settingsText(useI18n().lang)
  const authProviders = useStore((s) => s.authProviders)
  const loadAuthProviders = useStore((s) => s.loadAuthProviders)
  const authRevision = useStore((s) => s.authRevision)
  const { lang } = useI18n()

  const [fileInfo, setFileInfo] = useState<{ path: string; exists: boolean; count: number } | null>(null)
  const [checking, setChecking] = useState(false)

  const auth = useProviderAuth({ onWritten: () => refreshAfterWrite() })
  const { busy, setBusy, msg, setMsg, oauth, codexLogging, editing, draft, setDraft, labelDraft, setLabelDraft, saveKey, startLogin, loginInProgress } = auth
  const [pools, setPools] = useState<ApiKeyPools>({})
  const [codexAccounts, setCodexAccounts] = useState<CodexAccountView[]>([])
  const [oauthAccounts, setOAuthAccounts] = useState<OAuthAccountPools>({})
  const [pendingRemove, setPendingRemove] = useState<AuthProviderInfo | null>(null)
  const [showAllKeys, setShowAllKeys] = useState(false)
  const [vaultErrors, setVaultErrors] = useState<Record<string, string>>({})
  const [backupInfo, setBackupInfo] = useState({ count: 0, startsLeft: 0, daysLeft: 0 })
  const backupCount = backupInfo.count
  const [confirmBackups, setConfirmBackups] = useState(false)
  // 同一家合成一行时，用户在分段里选的那项（品牌 id → provider id）
  const [picked, setPicked] = useState<Record<string, string>>({})

  const loadBackups = async (): Promise<void> => {
    const info = await window.yan.credentialBackups().catch(() => null)
    setBackupInfo(info ?? { count: 0, startsLeft: 0, daysLeft: 0 })
  }

  const backupProgressText = (): string => {
    const { startsLeft, daysLeft } = backupInfo
    const vars = { starts: startsLeft, days: daysLeft }
    if (startsLeft > 0 && daysLeft > 0) return t('auth.backupsProgressBoth', vars)
    if (startsLeft > 0) return t('auth.backupsProgressStarts', vars)
    if (daysLeft > 0) return t('auth.backupsProgressDays', vars)
    return t('auth.backupsProgressReady')
  }

  const removeBackups = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.yan.removeCredentialBackups()
      if (result.error) setMsg({ kind: 'fail', text: result.error })
      else if (result.failed) setMsg({ kind: 'fail', text: text('backupsFailed').replace('{n}', String(result.failed)) })
      else setMsg({ kind: result.skipped ? 'info' : 'ok', text: [text('backupsDone').replace('{n}', String(result.removed)), result.skipped ? text('backupsSkipped').replace('{n}', String(result.skipped)) : ''].filter(Boolean).join(' ') })
    } catch (error) {
      setMsg({ kind: 'fail', text: readable(error) })
    } finally {
      setConfirmBackups(false)
      setBusy(false)
      await loadBackups()
    }
  }

  const noteVault = (source: string, error: unknown): boolean => {
    const message = error === undefined ? null : credentialVaultMessage(error)
    setVaultErrors((current) => {
      if ((current[source] ?? null) === message) return current
      const next = { ...current }
      if (message) next[source] = message
      else delete next[source]
      return next
    })
    return !!message
  }

  const loadPools = async (): Promise<void> => {
    try {
      setPools(await window.yan.apiKeys())
      noteVault('pools', undefined)
    } catch (error) {
      noteVault('pools', error)
    }
  }

  const loadAccounts = async (): Promise<void> => {
    const [codex, others] = await Promise.allSettled([window.yan.codexAccounts(), window.yan.oauthAccounts()])
    if (codex.status === 'fulfilled') {
      setCodexAccounts(codex.value)
      noteVault('codex', undefined)
    } else if (!noteVault('codex', codex.reason)) setMsg({ kind: 'fail', text: readable(codex.reason) })
    if (others.status === 'fulfilled') {
      setOAuthAccounts(others.value)
      noteVault('oauth', undefined)
    } else if (!noteVault('oauth', others.reason)) setMsg({ kind: 'fail', text: readable(others.reason) })
  }

  useEffect(() => {
    if (useStore.getState().authProviders.length === 0) void loadAuthProviders()
    void loadPools()
    void loadAccounts()
    void loadBackups()
    void window.yan
      .authFileInfo()
      .then(setFileInfo)
      .catch(() => undefined)
  }, [loadAuthProviders])

  const readable = readableAuthError

  const refreshFileInfo = async (): Promise<void> => {
    const fi = await window.yan.authFileInfo().catch(() => null)
    if (fi) setFileInfo(fi)
  }

  const reloadLists = useRef<() => Promise<void>>(async () => undefined)
  reloadLists.current = async () => {
    await Promise.all([refreshFileInfo(), loadPools(), loadAccounts()])
  }
  // 页面自己的写入和随后到达的 auth-changed 通知合成一次读取
  const refreshLists = useMemo(() => coalesce(() => reloadLists.current()), [])

  const refreshAfterWrite = async (removedCodex = false): Promise<void> => {
    await Promise.all([loadAuthProviders(), refreshLists()])
    if (removedCodex && codexBadges) {
      const { codexBadges: remaining } = await window.yan.getSettings()
      useStore.setState(s => s.settings ? { settings: { ...s.settings, codexBadges: remaining } } : {})
    }
  }

  const seenRevision = useRef(authRevision)
  useEffect(() => {
    if (seenRevision.current === authRevision) return
    seenRevision.current = authRevision
    void refreshLists()
  }, [authRevision, refreshLists])

  const recheck = async (): Promise<void> => {
    setChecking(true)
    setMsg(null)
    try {
      const list = await window.yan.authProviders(true)
      useStore.setState({ authProviders: Array.isArray(list) ? list : [] })
      await refreshFileInfo()
      await loadAccounts()
      await loadPools()
    } catch (error) {
      setMsg({ kind: 'fail', text: readable(error) })
    } finally {
      setChecking(false)
    }
  }

  const keyListDone = async (r: { ok: boolean; error?: string }, switched?: ApiKeyView): Promise<void> => {
    if (!r.ok) {
      setMsg({ kind: 'fail', text: r.error ?? t('auth.saveFailed') })
      void refreshAfterWrite()
      return
    }
    if (switched) {
      setMsg({ kind: 'ok', text: text('keySwitched').replace('{label}', switched.label) })
    } else {
      setMsg(null)
    }
    refreshModelsAfterRestart()
    await refreshAfterWrite()
  }

  const actOnAccount = async (provider: string, account: OAuthAccountView, action: 'switch' | 'remove' | 'rename', label?: string): Promise<void> => {
    setBusy(true)
    setMsg(null)
    try {
      let r: { ok: boolean; error?: string }
      if (action === 'rename') r = await window.yan.oauthAccountRename(provider, account.key, label ?? '')
      else if (action === 'switch') r = provider === 'openai-codex'
        ? await window.yan.codexAccountSwitch(account.key)
        : await window.yan.oauthAccountSwitch(provider, account.key)
      else r = provider === 'openai-codex'
        ? await window.yan.codexAccountRemove(account.key)
        : await window.yan.oauthAccountRemove(provider, account.key)
      if (r.ok) {
        setMsg({ kind: 'ok', text: action === 'switch'
          ? text('keySwitched').replace('{label}', (account.label && !account.label.includes('@') ? account.label : provider))
          : t('auth.cleared') })
        refreshModelsAfterRestart()
        await refreshAfterWrite(provider === 'openai-codex' && action === 'remove')
      } else {
        setMsg({ kind: 'fail', text: r.error ?? t('auth.saveFailed') })
        // 失败多半是页面上的状态已经过时（比如账号在别处被删了），重新读一遍
        void refreshAfterWrite()
      }
    } catch (error) {
      setMsg({ kind: 'fail', text: readable(error) })
    } finally {
      setBusy(false)
    }
  }

  const confirmRemove = async (info: AuthProviderInfo): Promise<void> => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await window.yan.clearAuth(info.authKey || info.id)
      if (r.ok) {
        setMsg({ kind: 'ok', text: t('auth.cleared') })
        refreshModelsAfterRestart()
        await refreshAfterWrite((info.authKey || info.id) === 'openai-codex')
      } else {
        setMsg({ kind: 'fail', text: r.error ?? t('auth.saveFailed') })
        // 失败多半是页面上的状态已经过时（比如账号在别处被删了），重新读一遍
        void refreshAfterWrite()
      }
    } catch (error) {
      setMsg({ kind: 'fail', text: readable(error) })
    } finally {
      setBusy(false)
      setPendingRemove(null)
    }
  }

  const providerName = (p: AuthProviderInfo): string => (PROVIDER_NAME[p.id] ? t(PROVIDER_NAME[p.id]) : p.name)
  const providerHint = (p: AuthProviderInfo): string => (PROVIDER_HINT[p.id] ? t(PROVIDER_HINT[p.id]) : '')
  // 用户只看到两种状态：已连接、未连接（「需重新登录」由额度和错误卡负责）
  const stateLabel = (state: ServiceState): string => (state === 'ready' ? t('auth.ready') : t('picker.needsAuth'))

  const keys = authProviders.filter((p) => p.kind !== 'subscription')
  const subscriptions = authProviders.filter((p) => p.kind === 'subscription')
  const readyKeys = keys.filter((p) => p.status === 'ready')
  const otherKeys = keys.filter((p) => p.status !== 'ready')
  const readyCount = authProviders.filter((p) => p.status === 'ready').length
  // 换号、换 Key 至少要同一服务下存了两个才有意义，之前不显示开关
  const canSwitchAccounts = Math.max(codexAccounts.length, ...Object.values(oauthAccounts).map((list) => list.length)) >= 2
  const canSwitchKeys = Math.max(0, ...Object.values(pools).map((list) => list.length)) >= 2

  const accountsOf = (p: AuthProviderInfo): OAuthAccountView[] => {
    if (p.id === 'openai-codex') return codexAccounts
    const provider = authIdOf(p)
    return supportsOAuthAccounts(provider) ? oauthAccounts[provider] ?? [] : []
  }

  // 同一家只出一行：已连上的那项所在的列表里出现，xAI、OpenRouter 留在订阅登录卡片
  const brandMembers = (brand: ProviderBrand): AuthProviderInfo[] => authProviders.filter((p) => brandOf(p.id) === brand)
  const anchorOf = (brand: ProviderBrand): AuthProviderInfo | undefined => {
    const members = brandMembers(brand)
    return members.find((p) => p.status === 'ready' && p.kind === 'subscription') ?? members.find((p) => p.status === 'ready') ?? members.find((p) => p.kind === 'subscription') ?? members[0]
  }
  const readyIds = new Set(authProviders.filter((p) => p.status === 'ready').map((p) => p.id))
  const targetOf = (brand: ProviderBrand): AuthProviderInfo | undefined => {
    const members = brandMembers(brand)
    let id = picked[brand.id]
    if (!id || !members.some((p) => p.id === id)) {
      const sub = members.find((p) => p.kind === 'subscription')
      // 订阅和 Key 共用一个凭据位：只存了 Key、没有登录过的账号时默认显示 Key
      const keyOnly = sub && accountsOf(sub).length === 0 && (pools[authIdOf(sub)]?.length ?? 0) > 0
      id = sub && !keyOnly ? sub.id : defaultVariant(brand, { lang, ready: readyIds }).id
    }
    return members.find((p) => p.id === id) ?? members[0]
  }
  const switchVariant = (brand: ProviderBrand, id: string): void => {
    setPicked((cur) => ({ ...cur, [brand.id]: id }))
    if (!editing || brandOf(editing) !== brand) return
    const next = authProviders.find((p) => p.id === id)
    if (!next || (next.kind === 'subscription' && next.id !== 'anthropic')) return auth.cancelEdit()
    const keep = { draft, labelDraft }
    auth.beginEdit(id)
    setDraft(keep.draft)
    setLabelDraft(keep.labelDraft)
  }
  const rowName = (p: AuthProviderInfo): string => {
    const brand = brandOf(p.id)
    return brand ? brandName(brand, lang) : providerName(p)
  }
  // 粘贴的 Key 前缀能看出是哪一项时自动切过去；只在 Key 变了时判断，手动切换不被改回
  const detectFor = useRef({ switchVariant, editing })
  detectFor.current = { switchVariant, editing }
  useEffect(() => {
    const { switchVariant: change, editing: current } = detectFor.current
    const brand = current ? brandOf(current) : undefined
    const detected = brand ? detectVariant(brand, draft) : undefined
    if (brand && detected && detected !== current) change(brand, detected)
  }, [draft])
  const rowCount = (list: AuthProviderInfo[]): number => list.filter((p) => !brandOf(p.id) || anchorOf(brandOf(p.id)!) === p).length

  const serviceRow = (anchor: AuthProviderInfo): ReactElement | null => {
    const brand = brandOf(anchor.id)
    if (brand && anchorOf(brand) !== anchor) return null
    const p = (brand && targetOf(brand)) || anchor
    const state = entryState(p)
    const isKey = p.kind !== 'subscription'
    const acceptsKey = isKey || p.id === 'anthropic'
    const accounts = accountsOf(p)
    const editingThis = editing === p.id
    const keyPage = acceptsKey ? providerKeyPage(p.id) : undefined
    const fromEnv = credentialFromEnv(p)
    const activeOauth = oauth?.provider === p.id
    const locked = busy || codexLogging || !!oauth
    const keyPool = acceptsKey ? pools[authIdOf(p)] ?? [] : []
    const envNote = p.envShadowed ? text('envShadowed') : p.envVar && !fromEnv ? `${t('auth.orEnv')} ${p.envVar}` : null
    const body = editingThis || (!isKey && accounts.length > 0) || keyPool.length > 0 || activeOauth || (p.id === 'openai-codex' && codexLogging)
    return (
      <SettingsLine
        key={brand?.id ?? p.id}
        testId={`ms-service-${brand?.id ?? p.id}`}
        label={
          <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
            <span className="truncate" title={rowName(p)}>{rowName(p)}</span>
            {state === 'ready' ? (
              <Badge variant="success" size="sm" title={fromEnv ? `${text('envActive')}${p.envVar ? ` ${p.envVar}` : ''}` : undefined}>
                {stateLabel(state)}
              </Badge>
            ) : null}
            {envNote ? (
              <span className="inline-flex text-muted-foreground" title={envNote} aria-label={envNote} role="img">
                <Info className="size-3" aria-hidden="true" />
              </span>
            ) : null}
          </span>
        }
        description={
          brand ? (
            <BrandSwitch brand={brand} value={p.id} ready={readyIds} lang={lang} name={rowName(p)} disabled={busy || codexLogging || !!oauth} testId={`ms-brand-${brand.id}`} onChange={(id) => switchVariant(brand, id)} />
          ) : (
            providerHint(p) || undefined
          )
        }
        control={
          editingThis ? undefined : (
            <>
              {!isKey && state === 'missing' ? (
                <span className="inline-flex items-center gap-1 text-muted-foreground text-xs" title={t('auth.cmdTip')}>
                  {text('loginInTerminal')}
                  <Info className="size-3" aria-hidden="true" />
                </span>
              ) : null}
              {acceptsKey && state !== 'unknown' ? (
                <Button variant="outline" size="sm" disabled={locked} aria-label={`${text('addKey')} · ${providerName(p)}`} data-testid={`ms-set-${p.id}`} onClick={() => auth.beginEdit(p.id)}>
                  {text('addKey')}
                </Button>
              ) : null}
              {!isKey && (state === 'loginable' || (p.inAppLogin && state === 'ready')) ? (
                loginInProgress(p) ? (
                  <Button variant="outline" size="sm" aria-label={`${t('ui.cancel')} · ${providerName(p)}`} data-testid={`ms-login-cancel-${p.id}`} onClick={() => auth.cancelLogin(p)}>
                    {t('ui.cancel')}
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={locked}
                    aria-label={`${state === 'ready' || accounts.length > 0 ? text('addAccount') : t('auth.loginInApp')} · ${providerName(p)}`}
                    data-testid={`ms-login-${p.id}`}
                    onClick={() => void startLogin(p)}
                  >
                    {state === 'ready' || accounts.length > 0 ? text('addAccount') : t('auth.loginInApp')}
                  </Button>
                )
              ) : null}
              {state === 'ready' && canRemoveCredential(p) ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={locked}
                  aria-label={`${t('auth.signOut')} · ${providerName(p)}`}
                  title={t('auth.signOut')}
                  data-testid={`ms-remove-${p.id}`}
                  onClick={() => setPendingRemove(p)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </Button>
              ) : null}
            </>
          )
        }
        body={
          body ? (
            <>
              {editingThis ? (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (draft.trim()) void saveKey()
                  }}
                >
                  {acceptsKey ? (
                    <Input className="w-40" aria-label={text('keyLabelPlaceholder')} value={labelDraft} onChange={(event) => setLabelDraft(event.target.value)} placeholder={text('keyLabelPlaceholder')} maxLength={40} disabled={busy} />
                  ) : null}
                  <Input
                    className="min-w-48 flex-1"
                    aria-label={providerName(p)}
                    type="password"
                    autoComplete="off"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder={t('auth.pasteKey')}
                    disabled={busy}
                    autoFocus
                  />
                  <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
                    {t('auth.save')}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={busy} data-esc-cancel="" onClick={auth.cancelEdit}>
                    {t('ui.cancel')}
                  </Button>
                  {keyPage ? (
                    <Button type="button" variant="ghost" size="sm" data-testid={`ms-key-page-${p.id}`} onClick={() => void window.yan.browser.openExternal(keyPage)}>
                      {t('auth.getKey', { name: rowName(p) })}
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                    </Button>
                  ) : null}
                </form>
              ) : null}
              {!isKey && accounts.length > 0 ? (
                <SubscriptionAccountList
                  provider={p.id === 'openai-codex' ? 'codex' : p.id}
                  name={providerName(p)}
                  accounts={accounts}
                  badges={codexBadges}
                  onBadge={(id, badge) => patchSettings({ codexBadges: { [id]: badge } })}
                  disabled={locked || !!pendingRemove}
                  onSwitch={(account) => void actOnAccount(p.id, account, 'switch')}
                  onRemove={(account) => void actOnAccount(p.id, account, 'remove')}
                  onRename={p.id === 'openai-codex' ? undefined : (account, label) => void actOnAccount(p.id, account, 'rename', label)}
                />
              ) : null}
              {keyPool.length > 0 ? (
                <ApiKeyList provider={authIdOf(p)} keys={keyPool} disabled={locked || editingThis || !!pendingRemove} onDone={keyListDone} />
              ) : null}
              {activeOauth ? <OAuthPanel provider={p.id} events={oauth?.events ?? EMPTY} t={t} /> : null}
              {p.id === 'openai-codex' && codexLogging ? (
                <div className="flex flex-col gap-2.5 rounded-lg border border-border px-3 py-2.5" data-testid="ms-codex-waiting">
                  <p className="m-0 flex items-center gap-2 text-muted-foreground text-xs">
                    <Spinner className="size-3.5" /> {t('auth.loginWaiting')}
                  </p>
                  <LoginStuckHint />
                </div>
              ) : null}
            </>
          ) : undefined
        }
      />
    )
  }

  const tone = (kind: 'ok' | 'fail' | 'info'): 'success' | 'error' | 'info' => (kind === 'ok' ? 'success' : kind === 'fail' ? 'error' : 'info')

  return (
    <section className="flex min-w-0 flex-col gap-6" aria-label={text('title')}>
      {msg ? (
        <SettingsAlert tone={tone(msg.kind)} testId="ms-message">
          <LoginMessageBody text={msg.text} detail={msg.detail} network={msg.network} />
        </SettingsAlert>
      ) : null}
      {Object.keys(vaultErrors).length ? (
        <SettingsAlert tone="error" testId="ms-vault-error">
          <p className="m-0 font-medium">{text('vaultError')}</p>
          {[...new Set(Object.values(vaultErrors))].map((line) => (
            <p className="m-0" key={line}>{line}</p>
          ))}
        </SettingsAlert>
      ) : null}

      <div className="flex flex-col gap-2 px-1" role="group" aria-label={text('title')} data-testid="ms-services">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-2 text-sm" data-testid="ms-status-count">
            <span className={readyCount > 0 ? 'size-2 rounded-full bg-success' : 'size-2 rounded-full bg-input'} aria-hidden="true" />
            <span className="font-medium tabular-nums" aria-hidden="true">{`${readyCount}/${authProviders.length}`}</span>
            <span className="text-muted-foreground" aria-hidden="true">{text('statusReady')}</span>
            <span className="sr-only">{t('auth.summary', { ready: readyCount, total: authProviders.length })}</span>
          </span>
          <span className="flex-1" />
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={checking}
            aria-label={checking ? t('auth.checking') : t('auth.recheck')}
            title={checking ? t('auth.checking') : t('auth.recheck')}
            data-testid="ms-recheck"
            data-setting-id="models-recheck"
            onClick={() => void recheck()}
          >
            <RefreshCw className={checking ? 'size-3.5 animate-spin motion-reduce:animate-none' : 'size-3.5'} aria-hidden="true" />
          </Button>
        </div>
        {authProviders.length === 0 ? <SettingsEmpty>{text('noAuthInfo')}</SettingsEmpty> : null}
      </div>

      {backupCount > 0 ? (
        <SettingsCard>
          <SettingsLine
            testId="ms-plaintext-backups"
            label={
              <span className="inline-flex items-center gap-1.5">
                {text('backupsFound').replace('{n}', String(backupCount))}
                <span className="inline-flex text-muted-foreground" title={t('auth.backupsRule')} aria-label={t('auth.backupsRule')} role="img">
                  <Info className="size-3" aria-hidden="true" />
                </span>
              </span>
            }
            description={backupProgressText()}
            control={
              <Button variant="destructive-outline" size="sm" disabled={busy} data-testid="ms-backups-delete" onClick={() => setConfirmBackups(true)}>
                {text('backupsDeleteShort')}
              </Button>
            }
          />
        </SettingsCard>
      ) : null}

      <SettingsCard title={t('auth.subs')} settingId="models-subscriptions">
        {subscriptions.length > 0 && canSwitchAccounts ? (
          <SettingsLine
            settingId="models-account-failover"
            label={text('accountFailover')}
            description={text('accountFailoverDesc')}
            control={<SettingsSwitch label={text('accountFailover')} checked={accountFailover} testId="ms-account-failover" onChange={(on) => void patchSettings({ accountFailover: on })} />}
          />
        ) : null}
        {subscriptions.map(serviceRow)}
        <AntigravitySettingsRow />
      </SettingsCard>

      {keys.length > 0 ? (
        <SettingsCard title={t('auth.keys')} settingId="models-api-keys">
          {canSwitchKeys ? (
            <SettingsLine
              settingId="models-key-failover"
              label={text('keyFailover')}
              description={text('keyFailoverDesc')}
              control={<SettingsSwitch label={text('keyFailover')} checked={keyFailover} testId="ms-key-failover" onChange={(on) => void patchSettings({ apiKeyFailover: on })} />}
            />
          ) : null}
          {readyKeys.map(serviceRow)}
          {otherKeys.length > 0 ? (
            <>
              <div className="px-2 py-1.5">
                <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground" aria-expanded={showAllKeys} data-testid="ms-toggle-keys" onClick={() => setShowAllKeys((v) => !v)}>
                  <ChevronRight className={showAllKeys ? 'size-3.5 rotate-90 transition-transform motion-reduce:transition-none' : 'size-3.5 transition-transform motion-reduce:transition-none'} aria-hidden="true" />
                  {showAllKeys ? text('hideAllKeys') : text('showAllKeys').replace('{n}', String(rowCount(otherKeys)))}
                </Button>
              </div>
              <SettingsReveal open={showAllKeys}>
                <div className="divide-y divide-border border-border border-t">{otherKeys.map(serviceRow)}</div>
              </SettingsReveal>
            </>
          ) : null}
        </SettingsCard>
      ) : null}

      <CustomEndpointSettings />

      <LocalLaunchSettings />

      <ImageGenerationSettings />

      <SettingsFold label={labels.advanced} testId="ms-advanced">
        {fileInfo ? (
          <SettingsCard>
            <SettingsLine
              settingId="models-credential-file"
              testId="ms-file-info"
              label={text('credentialFile')}
              description={
                <>
                  {text('credentialFileDesc')}
                  <SettingsPath testId="ms-file-path">{fileInfo.path}</SettingsPath>
                </>
              }
              control={
                <span className="text-muted-foreground text-xs tabular-nums">
                  {fileInfo.exists ? t(fileInfo.count === 1 ? 'auth.entry' : 'auth.entries', { n: fileInfo.count }) : t('auth.noFile')}
                </span>
              }
            />
          </SettingsCard>
        ) : null}

        <ModelVisibilityGroup />

        <PiThinkingLevelsGroup />

        <PiModelsJsonEditor />
      </SettingsFold>

      {confirmBackups ? (
        <SettingsConfirm
          isOpen
          onOpenChange={(open) => {
            if (!open) setConfirmBackups(false)
          }}
          title={text('backupsTitle')}
          description={text('backupsBody').replace('{n}', String(backupCount))}
          tone="danger"
          cancelLabel={t('ui.cancel')}
          confirmLabel={text('backupsDelete')}
          confirmTestId="ms-backups-confirm"
          isConfirmDisabled={busy}
          closeOnConfirm={false}
          onConfirm={() => void removeBackups()}
        />
      ) : null}

      {pendingRemove ? (
        <SettingsConfirm
          isOpen
          onOpenChange={(open) => {
            if (!open) setPendingRemove(null)
          }}
          title={text('removeTitle')}
          description={
            accountsOf(pendingRemove).length > 0
              ? text('removeBodyAccounts').replace('{n}', String(accountsOf(pendingRemove).length)).replace('{keys}', String(pools[authIdOf(pendingRemove)]?.length ?? 0))
              : (pools[authIdOf(pendingRemove)]?.length ?? 0) >= 2
                ? text('removeBodyMany').replace('{n}', String(pools[authIdOf(pendingRemove)]?.length ?? 0))
                : text('removeBody')
          }
          tone="danger"
          cancelLabel={t('ui.cancel')}
          confirmLabel={text('removeConfirm')}
          confirmTestId="ms-remove-confirm"
          isConfirmDisabled={busy}
          closeOnConfirm={false}
          onConfirm={() => void confirmRemove(pendingRemove)}
        >
          <p className="m-0 text-sm text-foreground [overflow-wrap:anywhere]">{providerName(pendingRemove)}</p>
        </SettingsConfirm>
      ) : null}
    </section>
  )
}
