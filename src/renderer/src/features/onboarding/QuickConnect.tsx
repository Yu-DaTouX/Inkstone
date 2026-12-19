import { useEffect, useState, type ReactElement } from 'react'
import type { AuthProviderInfo } from '../../../../shared/ipc'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { Badge, Button, ListBoxItem, Notice, Select, Spinner, TextField } from '../../ui'
import { Check, ExternalLink } from '../../ui/icons'
import { providerKeyPage } from '../../../../shared/provider-key-url'
import { openInSystemBrowser } from '../../lib/system-links'
import { entryState } from '../settings/models/models-model'
import { OAuthPanel, PROVIDER_HINT, PROVIDER_NAME, useProviderAuth } from '../settings/models/provider-auth'
import { BrandSwitch } from '../settings/models/BrandSwitch'
import { brandName, brandOf, defaultVariant, detectVariant, entryIdOf, groupByBrand, type ProviderEntry } from '../settings/models/provider-brands'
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
  // 同一家只占一个位置：xAI、OpenRouter 的订阅登录并进 Key 区那一项，用分段切换
  const subscriptions = providers.filter((p) => p.kind === 'subscription' && !brandOf(p.id))
  const entries = groupByBrand([
    ...providers.filter((p) => p.kind !== 'subscription'),
    ...providers.filter((p) => p.kind === 'subscription' && brandOf(p.id))
  ])
  const featuredIds = FEATURED_KEY_PROVIDERS[lang]
  const { featured, rest } = orderKeyProviders(entries, featuredIds.map(entryIdOf))
  const ready = new Set(providers.filter((p) => p.status === 'ready').map((p) => p.id))
  const [openId, setOpenId] = useState<string | null>(null)
  const [picked, setPicked] = useState<Record<string, string>>({})
  const variantIdOf = (entry: ProviderEntry<AuthProviderInfo>): string =>
    entry.brand ? picked[entry.id] ?? defaultVariant(entry.brand, { lang, ready, prefer: featuredIds }).id : entry.members[0].id
  const infoOf = (id: string): AuthProviderInfo | undefined => providers.find((p) => p.id === id)
  const entryName = (entry: ProviderEntry<AuthProviderInfo>): string => (entry.brand ? brandName(entry.brand, lang) : nameOf(entry.members[0]))
  const openEntry = entries.find((entry) => entry.id === openId)
  const openInfo = openEntry ? infoOf(variantIdOf(openEntry)) : undefined
  const openIsLogin = openInfo?.kind === 'subscription'
  // 存好 Key 后 useProviderAuth 会退出编辑，面板跟着收起
  const panelOpen = !!openInfo && (openIsLogin || auth.editing === openInfo.id)
  const restSelected = panelOpen && openEntry && rest.includes(openEntry) ? openEntry.id : null
  const locked = auth.busy || auth.loginBusy

  const edit = (id: string, keepDraft: boolean): void => {
    if (infoOf(id)?.kind === 'subscription') return auth.cancelEdit()
    const draft = auth.draft
    auth.beginEdit(id)
    if (keepDraft) auth.setDraft(draft)
  }
  const open = (entry: ProviderEntry<AuthProviderInfo>): void => {
    setOpenId(entry.id)
    edit(variantIdOf(entry), false)
  }
  const close = (): void => {
    setOpenId(null)
    auth.cancelEdit()
  }
  const choose = (entry: ProviderEntry<AuthProviderInfo>, id: string): void => {
    setPicked((cur) => ({ ...cur, [entry.id]: id }))
    edit(id, true)
  }
  const typeKey = (value: string): void => {
    auth.setDraft(value)
    const detected = openEntry?.brand ? detectVariant(openEntry.brand, value) : undefined
    if (!openEntry || !detected || detected === openInfo?.id || !infoOf(detected)) return
    setPicked((cur) => ({ ...cur, [openEntry.id]: detected }))
    auth.beginEdit(detected)
    auth.setDraft(value)
  }
  const keyPage = openInfo && !openIsLogin ? providerKeyPage(openInfo.id) : undefined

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
          {featured.map((entry) => {
            const connected = entry.members.some((p) => p.status === 'ready')
            const active = panelOpen && openEntry === entry
            return (
              <Button
                key={entry.id}
                variant={active ? 'primary' : 'secondary'}
                size="sm"
                className="v3-ob-key"
                aria-pressed={active}
                isDisabled={locked}
                data-testid={`v3-ob-key-${entry.id}`}
                onPress={() => (active ? close() : open(entry))}
              >
                {connected ? <Check size={12} aria-label={text.authReady} /> : null}
                {entryName(entry)}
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
                const entry = rest.find((item) => item.id === key)
                if (entry) open(entry)
              }}
            >
              {rest.map((entry) => (
                <ListBoxItem key={entry.id} id={entry.id} textValue={entryName(entry)}>
                  {entryName(entry)}
                </ListBoxItem>
              ))}
            </Select>
          ) : null}
        </div>
        {panelOpen && openEntry?.brand && openInfo ? (
          <BrandSwitch
            brand={openEntry.brand}
            value={openInfo.id}
            ready={ready}
            lang={lang}
            name={entryName(openEntry)}
            disabled={auth.busy || auth.loginBusy}
            testId="v3-ob-brand"
            onChange={(id) => choose(openEntry, id)}
          />
        ) : null}
        {panelOpen && openInfo && openEntry && openIsLogin ? (
          <div className="v3-ob-keyform" data-testid="v3-ob-keylogin">
            {entryState(openInfo) === 'ready' && !auth.loginInProgress(openInfo) ? (
              <Badge tone="ok">
                <Check size={12} aria-hidden /> {text.authReady}
              </Badge>
            ) : auth.loginInProgress(openInfo) ? (
              <Button variant="secondary" aria-label={`${t('ui.cancel')} · ${entryName(openEntry)}`} onPress={() => auth.cancelLogin(openInfo)}>
                {t('ui.cancel')}
              </Button>
            ) : (
              <Button
                variant="primary"
                isDisabled={locked || entryState(openInfo) === 'unknown' || !openInfo.inAppLogin}
                aria-label={`${t('auth.loginInApp')} · ${entryName(openEntry)}`}
                data-testid={`v3-ob-login-${openInfo.id}`}
                onPress={() => void auth.startLogin(openInfo)}
              >
                {t('auth.loginInApp')}
              </Button>
            )}
            {hintOf(openInfo) ? <span className="v3-ob-sub__hint">{hintOf(openInfo)}</span> : null}
          </div>
        ) : null}
        {panelOpen && openInfo && openIsLogin && auth.oauth?.provider === openInfo.id ? (
          <OAuthPanel provider={openInfo.id} events={auth.oauth?.events ?? EMPTY} t={t} />
        ) : null}
        {panelOpen && openInfo && openEntry && !openIsLogin ? (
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
              aria-label={text.authKeyFor.replace('{name}', entryName(openEntry))}
              type="password"
              autoComplete="off"
              value={auth.draft}
              onChange={typeKey}
              placeholder={text.authKeyFor.replace('{name}', entryName(openEntry))}
              isDisabled={auth.busy}
              autoFocus
            />
            <Button variant="primary" type="submit" isDisabled={auth.busy || !auth.draft.trim()} data-testid="v3-ob-key-save">
              {auth.busy ? <Spinner label={t('auth.save')} /> : null}
              {t('auth.save')}
            </Button>
            <Button variant="ghost" isDisabled={auth.busy} onPress={close}>
              {t('ui.cancel')}
            </Button>
          </form>
        ) : null}
        {panelOpen && openEntry && keyPage ? (
          <Button
            variant="plain"
            size="sm"
            className="v3-ob-link v3-ob-keylink"
            data-testid="v3-ob-key-page"
            onPress={() => openInSystemBrowser(keyPage)}
          >
            {t('auth.getKey', { name: entryName(openEntry) })}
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
