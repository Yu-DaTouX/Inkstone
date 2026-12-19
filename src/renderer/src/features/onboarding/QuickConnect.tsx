import { useEffect, type ReactElement } from 'react'
import type { AuthProviderInfo } from '../../../../shared/ipc'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { Badge, Button, ListBoxItem, Notice, Select, Spinner, TextField } from '../../ui'
import { Check, ExternalLink } from '../../ui/icons'
import { providerKeyPage } from '../../../../shared/provider-key-url'
import { openInSystemBrowser } from '../../lib/system-links'
import { entryState } from '../settings/models/models-model'
import { OAuthPanel, PROVIDER_HINT, PROVIDER_NAME, useProviderAuth } from '../settings/models/provider-auth'
import { FEATURED_KEY_PROVIDERS, orderKeyProviders } from './onboarding-model'
import type { OnboardingText } from './onboarding-text'

const EMPTY: never[] = []

export function QuickConnect({ text }: { text: OnboardingText }): ReactElement {
  const t = useT()
  const { lang } = useI18n()
  const providers = useStore((s) => s.authProviders)
  const loadAuthProviders = useStore((s) => s.loadAuthProviders)
  const auth = useProviderAuth({ onWritten: () => loadAuthProviders() })

  useEffect(() => {
    if (useStore.getState().authProviders.length === 0) void loadAuthProviders()
  }, [loadAuthProviders])

  const nameOf = (p: AuthProviderInfo): string => (PROVIDER_NAME[p.id] ? t(PROVIDER_NAME[p.id]) : p.name)
  const hintOf = (p: AuthProviderInfo): string => (PROVIDER_HINT[p.id] ? t(PROVIDER_HINT[p.id]) : '')
  const subscriptions = providers.filter((p) => p.kind === 'subscription')
  const keyProviders = providers.filter((p) => p.kind !== 'subscription')
  const { featured, rest } = orderKeyProviders(keyProviders, FEATURED_KEY_PROVIDERS[lang])
  const editingInfo = auth.editing ? providers.find((p) => p.id === auth.editing) : undefined
  const restSelected = editingInfo && rest.some((p) => p.id === editingInfo.id) ? editingInfo.id : null
  const locked = auth.busy || auth.loginBusy

  return (
    <div className="v3-ob-connect" data-testid="v3-ob-connect">
      <section className="v3-ob-connect__group" aria-label={text.authSubs}>
        <h3 className="v3-ob-section">{text.authSubs}</h3>
        <ul className="v3-ob-subs">
          {subscriptions.map((p) => {
            const state = entryState(p)
            const working = auth.loginInProgress(p)
            return (
              <li key={p.id} className="v3-ob-sub" data-ready={state === 'ready' ? '1' : undefined} data-testid={`v3-ob-sub-${p.id}`}>
                <div className="v3-ob-sub__main">
                  <span className="v3-ob-sub__name">{nameOf(p)}</span>
                  {hintOf(p) ? <span className="v3-ob-sub__hint">{hintOf(p)}</span> : null}
                </div>
                <div className="v3-ob-sub__action">
                  {state === 'ready' && !working ? (
                    <Badge tone="ok">
                      <Check size={12} aria-hidden /> {text.authReady}
                    </Badge>
                  ) : working ? (
                    <Button variant="secondary" size="sm" aria-label={`${t('ui.cancel')} · ${nameOf(p)}`} onPress={() => auth.cancelLogin(p)}>
                      {t('ui.cancel')}
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      isDisabled={locked || state === 'unknown' || !p.inAppLogin}
                      aria-label={`${t('auth.loginInApp')} · ${nameOf(p)}`}
                      data-testid={`v3-ob-login-${p.id}`}
                      onPress={() => void auth.startLogin(p)}
                    >
                      {t('auth.loginInApp')}
                    </Button>
                  )}
                </div>
                {auth.oauth?.provider === p.id ? (
                  <div className="v3-ob-sub__panel">
                    <OAuthPanel provider={p.id} events={auth.oauth?.events ?? EMPTY} t={t} />
                  </div>
                ) : null}
                {p.id === 'openai-codex' && auth.codexLogging ? (
                  <p className="v3-ob-sub__panel v3-ob-hint">
                    <Spinner label={t('auth.loginWaiting')} /> {t('auth.loginWaiting')}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ul>
      </section>

      <section className="v3-ob-connect__group" aria-label={text.authKeys}>
        <h3 className="v3-ob-section">{text.authKeys}</h3>
        <div className="v3-ob-keys" role="group" aria-label={text.authKeys}>
          {featured.map((p) => {
            const ready = p.status === 'ready'
            const active = auth.editing === p.id
            return (
              <Button
                key={p.id}
                variant={active ? 'primary' : 'secondary'}
                size="sm"
                className="v3-ob-key"
                aria-pressed={active}
                isDisabled={locked}
                data-testid={`v3-ob-key-${p.id}`}
                onPress={() => (active ? auth.cancelEdit() : auth.beginEdit(p.id))}
              >
                {ready ? <Check size={12} aria-label={text.authReady} /> : null}
                {nameOf(p)}
              </Button>
            )
          })}
          {rest.length > 0 ? (
            <Select
              className="v3-ob-key-more"
              size="sm"
              aria-label={text.authMore}
              placeholder={text.authMore}
              selectedKey={restSelected}
              isDisabled={locked}
              onSelectionChange={(key) => {
                if (key != null) auth.beginEdit(String(key))
              }}
            >
              {rest.map((p) => (
                <ListBoxItem key={p.id} id={p.id} textValue={nameOf(p)}>
                  {nameOf(p)}
                </ListBoxItem>
              ))}
            </Select>
          ) : null}
        </div>
        {editingInfo ? (
          <form
            className="v3-ob-keyform"
            data-testid="v3-ob-keyform"
            onSubmit={(event) => {
              event.preventDefault()
              void auth.saveKey()
            }}
          >
            <TextField
              className="v3-ob-keyform__input"
              aria-label={text.authKeyFor.replace('{name}', nameOf(editingInfo))}
              type="password"
              autoComplete="off"
              value={auth.draft}
              onChange={auth.setDraft}
              placeholder={text.authKeyFor.replace('{name}', nameOf(editingInfo))}
              isDisabled={auth.busy}
              autoFocus
            />
            <Button variant="primary" type="submit" isDisabled={auth.busy || !auth.draft.trim()} data-testid="v3-ob-key-save">
              {auth.busy ? <Spinner label={t('auth.save')} /> : null}
              {t('auth.save')}
            </Button>
            <Button variant="ghost" isDisabled={auth.busy} onPress={auth.cancelEdit}>
              {t('ui.cancel')}
            </Button>
          </form>
        ) : null}
        {editingInfo && providerKeyPage(editingInfo.id) ? (
          <Button
            variant="plain"
            size="sm"
            className="v3-ob-link v3-ob-keylink"
            data-testid="v3-ob-key-page"
            onPress={() => openInSystemBrowser(providerKeyPage(editingInfo.id) ?? '')}
          >
            {t('auth.getKey', { name: nameOf(editingInfo) })}
            <ExternalLink size={12} aria-hidden />
          </Button>
        ) : null}
      </section>

      {auth.msg ? (
        <Notice tone={auth.msg.kind} variant="hint" data-testid="v3-ob-auth-msg">
          {auth.msg.text}
        </Notice>
      ) : null}
    </div>
  )
}
