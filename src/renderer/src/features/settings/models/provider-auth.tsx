import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import type { AuthProviderInfo, OAuthLoginEvent } from '../../../../../shared/ipc'
import { modelErrorText } from '../../../../../shared/model-errors'
import { useT, type MessageKey } from '../../../i18n'
import { useStore } from '../../../state/store'
import { refreshModelsAfterRestart } from '../../../state/refresh-models'
import { Button, Spinner, TextField } from '../../../ui'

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
      const r = await window.yan.addApiKey(info ? authIdOf(info) : editing, draft, labelDraft.trim() || undefined)
      if (r.ok) {
        setMsg({ kind: 'ok', text: t('auth.saved') })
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
        setMsg({ kind: 'fail', text: r.error ?? t('auth.loginFail') })
      } catch (error) {
        setMsg({ kind: 'fail', text: readableAuthError(error) })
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
      if (!r.cancelled) setMsg({ kind: 'fail', text: r.error ?? t('auth.loginFail') })
    } catch (error) {
      setMsg({ kind: 'fail', text: readableAuthError(error) })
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
    <div className="ms-oauth" data-testid={`ms-oauth-panel-${provider}`}>
      <div className="ms-oauth-status">
        <Spinner label={t('auth.loginWaiting')} />
        <span>{progress?.message || (device ? t('auth.deviceWaiting') : t('auth.loginWaiting'))}</span>
      </div>
      {device ? (
        <div className="ms-oauth-row">
          <code className="ms-oauth-code" data-testid="ms-device-code">
            {device.userCode}
          </code>
          <Button variant="secondary" onPress={() => copy(device.userCode)}>
            {t('auth.copyCode')}
          </Button>
          {device.url ? (
            <Button variant="primary" onPress={() => void window.yan.browser.openExternal(device.url)}>
              {t('auth.openVerify')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {authUrl && !device ? (
        <div className="ms-oauth-row">
          <span>{t('auth.browserOpened')}</span>
          <Button variant="secondary" onPress={() => void window.yan.browser.openExternal(authUrl.url)}>
            {t('auth.openAgain')}
          </Button>
          <Button variant="secondary" onPress={() => copy(authUrl.url)}>
            {t('auth.copyLink')}
          </Button>
        </div>
      ) : null}
      {prompt ? (
        <div className="ms-oauth-prompt">
          <p>{prompt.message}</p>
          {prompt.kind === 'select' && prompt.options?.length ? (
            <div className="ms-oauth-row">
              {prompt.options.map((o) => (
                <Button key={o.id} variant="secondary" onPress={() => reply(o.id)}>
                  {o.label}
                </Button>
              ))}
            </div>
          ) : (
            <form
              className="ms-oauth-row"
              onSubmit={(e) => {
                e.preventDefault()
                reply(answer)
              }}
            >
              <TextField
                aria-label={prompt.message}
                placeholder={prompt.placeholder}
                value={answer}
                onChange={setAnswer}
                autoFocus
              />
              <Button variant="secondary" type="submit">
                {t('auth.submit')}
              </Button>
            </form>
          )}
        </div>
      ) : null}
    </div>
  )
}
