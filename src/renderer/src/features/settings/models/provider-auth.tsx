import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import type { AuthProviderInfo, OAuthLoginEvent } from '../../../../../shared/ipc'
import { modelErrorText } from '../../../../../shared/model-errors'
import { wrongRegionHint } from './provider-brands'
import { currentLang, useT, type MessageKey } from '../../../i18n'
import { useStore } from '../../../state/store'
import { refreshModelsAfterRestart } from '../../../state/refresh-models'
import { Copy, ExternalLink } from '../../../ui/icons'
import { Spinner } from '../../../ui-coss/spinner'
import { Button, Input } from '../coss/kit'
import { describeLoginFailure } from './login-error'
import { LoginStuckHint } from './login-help'
import { useModelsText } from './models-text'

export const PROVIDER_NAME: Record<string, MessageKey> = {
  anthropic: 'auth.anthropicMetered',
  xai: 'auth.name.xai',
  'zai-coding-cn': 'auth.name.zai',
  'minimax-cn': 'auth.name.minimax',
  'qwen-token-plan-cn': 'auth.name.qwen',
  'xai-api': 'auth.name.xaiApi',
  'openrouter-key': 'auth.name.openrouterApi',
  'volcengine-ark': 'auth.name.ark'
}

export const PROVIDER_HINT: Record<string, MessageKey> = {
  'openai-codex': 'auth.hint.codex',
  anthropic: 'auth.hint.anthropic',
  'github-copilot': 'auth.hint.copilot',
  openrouter: 'auth.hint.openrouter',
  commandcode: 'auth.hint.commandcode',
  opencode: 'auth.hint.opencode',
  'opencode-go': 'auth.hint.opencodeGo',
  'xai-api': 'auth.hint.xaiApi'
}

const ORPHAN_LOGIN = /已有.*登录.*进行/

async function retryAfterOrphan<T extends { ok: boolean; error?: string }>(start: () => Promise<T>): Promise<T> {
  let result = await start()
  for (let attempt = 0; attempt < 20 && !result.ok && ORPHAN_LOGIN.test(result.error ?? ''); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 150))
    result = await start()
  }
  return result
}

export function readableAuthError(error: unknown): string {
  return modelErrorText(error).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
}

export const authIdOf = (p: AuthProviderInfo): string => p.authKey || p.id

export interface ProviderAuthMessage {
  kind: 'ok' | 'fail' | 'info'
  text: string
  /** 登录失败的原文，折叠显示 */
  detail?: string
  network?: boolean
}

export interface ProviderAuth {
  busy: boolean
  setBusy: (busy: boolean) => void
  msg: ProviderAuthMessage | null
  setMsg: (msg: ProviderAuthMessage | null) => void
  oauth: { provider: string; events: OAuthLoginEvent[] } | null
  codexLogging: boolean
  loginBusy: boolean
  editing: string | null
  draft: string
  setDraft: (value: string) => void
  labelDraft: string
  setLabelDraft: (value: string) => void
  beginEdit: (providerId: string) => void
  cancelEdit: () => void
  saveKey: () => Promise<boolean>
  startLogin: (info: AuthProviderInfo) => Promise<boolean>
  cancelLogin: (info: AuthProviderInfo) => void
  loginInProgress: (info: AuthProviderInfo) => boolean
}

export function useProviderAuth(options: { onWritten: () => Promise<void> }): ProviderAuth {
  const t = useT()
  const modelsText = useModelsText()
  const loginFailed = (raw: string | undefined): ProviderAuthMessage => describeLoginFailure(raw, modelsText)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<ProviderAuthMessage | null>(null)
  const [oauth, setOauth] = useState<{ provider: string; events: OAuthLoginEvent[] } | null>(null)
  const [codexLogging, setCodexLogging] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [labelDraft, setLabelDraft] = useState('')
  const onWritten = useRef(options.onWritten)
  useLayoutEffect(() => {
    onWritten.current = options.onWritten
  })

  useEffect(
    () =>
      window.yan.onOAuthEvent((ev) =>
        setOauth((cur) => (cur && cur.provider === ev.provider ? { ...cur, events: [...cur.events, ev] } : cur))
      ),
    []
  )

  const beginEdit = useCallback((providerId: string): void => {
    setEditing(providerId)
    setDraft('')
    setLabelDraft('')
    setMsg(null)
  }, [])

  const cancelEdit = useCallback((): void => {
    setEditing(null)
    setDraft('')
    setLabelDraft('')
  }, [])

  const saveKey = async (): Promise<boolean> => {
    if (!editing || !draft.trim()) return false
    setBusy(true)
    setMsg(null)
    try {
      const info = useStore.getState().authProviders.find((p) => p.id === editing)
      const provider = info ? authIdOf(info) : editing
      const key = draft
      const r = await window.yan.addApiKey(provider, key, labelDraft.trim() || undefined)
      if (r.ok) {
        setMsg({ kind: 'info', text: t('auth.keyChecking') })
        void window.yan.checkApiKey(provider, key).then((check) => {
          if (check.state === 'ok') setMsg({ kind: 'ok', text: t('auth.keyWorks') })
          else if (check.state === 'rejected') setMsg({ kind: 'fail', text: wrongRegionHint(editing, currentLang()) ?? t('auth.keyRejected') })
          else setMsg({ kind: 'ok', text: t('auth.saved') })
        }, () => setMsg({ kind: 'ok', text: t('auth.saved') }))
        refreshModelsAfterRestart()
        cancelEdit()
        await onWritten.current()
        return true
      }
      setMsg({ kind: 'fail', text: r.error ?? t('auth.saveFailed') })
    } catch (error) {
      setMsg({ kind: 'fail', text: readableAuthError(error) })
    } finally {
      setBusy(false)
    }
    return false
  }

  const startLogin = async (info: AuthProviderInfo): Promise<boolean> => {
    setMsg(null)
    if (info.id === 'openai-codex') {
      setCodexLogging(true)
      try {
        let r = await window.yan.codexLogin()
        if (!r.ok && ORPHAN_LOGIN.test(r.error ?? '')) {
          await window.yan.codexLoginCancel()
          r = await retryAfterOrphan(() => window.yan.codexLogin())
        }
        if (r.ok) {
          setMsg({ kind: 'ok', text: t('auth.loginOk') })
          refreshModelsAfterRestart()
          await onWritten.current()
          return true
        }
        setMsg(loginFailed(r.error))
      } catch (error) {
        setMsg(loginFailed(readableAuthError(error)))
      } finally {
        setCodexLogging(false)
      }
      return false
    }
    setOauth({ provider: info.id, events: [] })
    try {
      let r = await window.yan.oauthLogin(info.id)
      if (!r.ok && !r.cancelled && ORPHAN_LOGIN.test(r.error ?? '')) {
        await window.yan.oauthLoginCancel('')
        r = await retryAfterOrphan(() => window.yan.oauthLogin(info.id))
      }
      if (r.ok) {
        setMsg({ kind: 'ok', text: t('auth.loginOkGeneric') })
        refreshModelsAfterRestart()
        await onWritten.current()
        return true
      }
      if (!r.cancelled) setMsg(loginFailed(r.error))
    } catch (error) {
      setMsg(loginFailed(readableAuthError(error)))
    } finally {
      setOauth(null)
    }
    return false
  }

  const cancelLogin = (info: AuthProviderInfo): void => {
    if (info.id === 'openai-codex') void window.yan.codexLoginCancel()
    else void window.yan.oauthLoginCancel(info.id)
  }

  const loginInProgress = (info: AuthProviderInfo): boolean =>
    info.id === 'openai-codex' ? codexLogging : oauth?.provider === info.id

  return {
    busy,
    setBusy,
    msg,
    setMsg,
    oauth,
    codexLogging,
    loginBusy: codexLogging || !!oauth,
    editing,
    draft,
    setDraft,
    labelDraft,
    setLabelDraft,
    beginEdit,
    cancelEdit,
    saveKey,
    startLogin,
    cancelLogin,
    loginInProgress
  }
}

export function OAuthPanel({
  provider,
  events,
  t
}: {
  provider: string
  events: readonly OAuthLoginEvent[]
  t: (key: MessageKey, vars?: Record<string, string | number>) => string
}): ReactElement {
  const [answer, setAnswer] = useState('')
  const [sent, setSent] = useState<number[]>([])
  const closed = new Set<number>(sent)
  for (const e of events) if (e.type === 'prompt_closed') closed.add(e.promptId)
  const latest = <K extends OAuthLoginEvent['type']>(type: K): Extract<OAuthLoginEvent, { type: K }> | undefined =>
    [...events].reverse().find((e) => e.type === type) as Extract<OAuthLoginEvent, { type: K }> | undefined
  const authUrl = latest('auth_url')
  const device = latest('device_code')
  const progress = latest('progress')
  const prompt = [...events]
    .reverse()
    .find((e): e is Extract<OAuthLoginEvent, { type: 'prompt' }> => e.type === 'prompt' && !closed.has(e.promptId))
  const copy = (value: string): void => {
    void navigator.clipboard?.writeText(value).catch(() => undefined)
  }
  const reply = (value: string): void => {
    if (!prompt) return
    setSent((cur) => [...cur, prompt.promptId])
    setAnswer('')
    void window.yan.oauthLoginAnswer(provider, prompt.promptId, value)
  }
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border px-3 py-2.5" data-testid={`ms-oauth-panel-${provider}`}>
      <div className="flex items-center gap-2 text-muted-foreground text-xs">
        <Spinner className="size-3.5 motion-reduce:animate-none" aria-label={t('auth.loginWaiting')} />
        <span>{progress?.message || (device ? t('auth.deviceWaiting') : t('auth.loginWaiting'))}</span>
      </div>
      {device ? (
        <div className="flex items-center gap-2">
          <code className="rounded-md bg-muted px-2.5 py-1 font-mono text-base text-foreground tracking-widest select-all" data-testid="ms-device-code">
            {device.userCode}
          </code>
          <Button variant="ghost" size="icon-sm" aria-label={t('auth.copyCode')} title={t('auth.copyCode')} onClick={() => copy(device.userCode)}>
            <Copy className="size-3.5" aria-hidden="true" />
          </Button>
          {device.url ? (
            <Button size="sm" className="ms-auto" onClick={() => void window.yan.browser.openExternal(device.url)}>
              <ExternalLink className="size-3.5" aria-hidden="true" />
              {t('auth.openVerify')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {authUrl && !device ? (
        <div className="flex items-center gap-1 text-muted-foreground text-xs">
          <span className="me-auto">{t('auth.browserOpened')}</span>
          <Button variant="ghost" size="icon-sm" aria-label={t('auth.openAgain')} title={t('auth.openAgain')} onClick={() => void window.yan.browser.openExternal(authUrl.url)}>
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={t('auth.copyLink')} title={t('auth.copyLink')} onClick={() => copy(authUrl.url)}>
            <Copy className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      {prompt ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-foreground text-sm">{prompt.message}</p>
          {prompt.kind === 'select' && prompt.options?.length ? (
            <div className="flex flex-wrap gap-2">
              {prompt.options.map((o) => (
                <Button key={o.id} variant="outline" size="sm" onClick={() => reply(o.id)}>
                  {o.label}
                </Button>
              ))}
            </div>
          ) : (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                reply(answer)
              }}
            >
              <Input
                className="flex-1"
                aria-label={prompt.message}
                placeholder={prompt.placeholder}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                autoFocus
              />
              <Button variant="outline" size="sm" type="submit">
                {t('auth.submit')}
              </Button>
            </form>
          )}
        </div>
      ) : null}
      <LoginStuckHint />
    </div>
  )
}
