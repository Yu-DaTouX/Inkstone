import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { useT, type MessageKey } from '../../../i18n'
import {
  SEARCH_PROVIDERS,
  type SearchApiConfigView,
  type SearchProvider,
  type SearchProviderState
} from '../../../../../shared/search'
import { Button, cancelOnEscape, Input, SettingsSwitch } from '../coss/kit'
import { Bell, KeyRound, Trash2, X } from '../../../ui/icons'
import { useStore } from '../../../state/store'
import { Entry, Group, IconAction, Panel, StatusBadge, Warn } from './rows'

export function SearchApiSection(): ReactElement {
  const t = useT()
  return (
    <Panel label={t('search.apiTitle')}>
      <SearchApiGroup />
    </Panel>
  )
}

function SearchApiGroup(): ReactElement {
  const t = useT()
  const [config, setConfig] = useState<SearchApiConfigView | null>(null)
  const load = useCallback(async (): Promise<void> => {
    try {
      setConfig(await window.yan.search.apiConfig())
    } catch {
      setConfig(null)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  return (
    <div data-testid="cap-search-api" data-setting-id="caps-tools-search-keys">
      <Group
        title={t('search.apiTitle')}
        desc={t('search.apiDesc')}
        actions={
          config?.hintDismissed && !config.configured ? (
            <IconAction
              label={t('search.apiHintReenable')}
              icon={Bell}
              testId="cap-search-api-rehint"
              onClick={() => void window.yan.search.setApiHintDismissed(false).then(load).catch(() => undefined)}
            />
          ) : undefined
        }
      >
        <div className="flex flex-col divide-y divide-border">
          <NativeSearchEntry />
          <Entry
            testId="cap-search-api-deepseek"
            name={t('search.deepseekTitle')}
            badge={
              <span data-testid="cap-search-api-status-deepseek" title={config?.deepseekModelKey ? t('search.deepseekReady') : t('search.deepseekMissing')}>
                <StatusBadge tone={config?.deepseekModelKey ? 'ok' : 'neutral'}>{config?.deepseekModelKey ? t('search.apiReady') : t('search.apiMissing')}</StatusBadge>
              </span>
            }
            meta={[t('search.role.deepseek')]}
            metaTitle={`${t('search.role.deepseek')}\n${t('search.deepseekPrice')}`}
          />
          {SEARCH_PROVIDERS.map((provider) => (
            <SearchProviderItem key={provider.id} provider={provider} state={config?.providers[provider.id]} onChanged={load} />
          ))}
        </div>
      </Group>
    </div>
  )
}

function NativeSearchEntry(): ReactElement {
  const t = useT()
  const on = useStore((s) => s.settings?.nativeWebSearch === true)
  return (
    <Entry
      testId="cap-search-native"
      settingId="caps-tools-search-native"
      name={t('search.nativeTitle')}
      control={
        <SettingsSwitch
          label={t('search.nativeTitle')}
          checked={on}
          onChange={(next) => void useStore.getState().patchSettings({ nativeWebSearch: next })}
          testId="cap-search-native-switch"
        />
      }
      meta={[t('search.nativeDesc')]}
    />
  )
}

function SearchProviderItem({
  provider,
  state,
  onChanged
}: {
  provider: SearchProvider
  state: SearchProviderState | undefined
  onChanged: () => Promise<void>
}): ReactElement {
  const t = useT()
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const placeholder = t('search.apiPlaceholder', { name: provider.label })

  const save = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault()
    if (busy || !key.trim()) return
    setBusy(true)
    try {
      const res = await window.yan.search.setApiKey(provider.id, key)
      if (!res.ok) {
        setError(res.error ?? t('search.apiSaveFailed'))
        return
      }
      setError('')
      setKey('')
      setAdding(false)
      await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('search.apiSaveFailed'))
    } finally {
      setBusy(false)
    }
  }
  const clear = async (): Promise<void> => {
    await window.yan.search.clearApiKey(provider.id)
    await onChanged()
  }

  const cancel = (): void => {
    setAdding(false)
    setKey('')
    setError('')
  }
  const own = state?.source !== 'env'
  return (
    <Entry
      testId={`cap-search-api-${provider.id}`}
      name={provider.label}
      href={provider.keyUrl}
      nameTitle={t('search.apiGet')}
      badge={
        <span data-testid={`cap-search-api-status-${provider.id}`} title={state?.source === 'env' ? t('search.apiReadyEnv', { env: provider.envName }) : provider.keyOptional && !state?.configured ? t('search.apiOptional') : undefined}>
          <StatusBadge tone={state?.configured ? 'ok' : 'neutral'}>{state?.configured ? t('search.apiReady') : t('search.apiMissing')}</StatusBadge>
        </span>
      }
      meta={[t(`search.role.${provider.id}` as MessageKey)]}
      actions={
        own && state?.configured ? (
          <IconAction label={t('search.apiClear')} icon={Trash2} danger onClick={() => void clear()} testId={`cap-search-api-clear-${provider.id}`} />
        ) : own && !adding ? (
          <IconAction label={t('search.apiAdd')} icon={KeyRound} onClick={() => setAdding(true)} testId={`cap-search-api-add-${provider.id}`} />
        ) : undefined
      }
    >
      {own && !state?.configured && adding ? (
        <form className="flex items-center gap-2" onSubmit={(event) => void save(event)} onKeyDown={(event) => cancelOnEscape(event, cancel)}>
          <Input
            size="sm"
            aria-label={placeholder}
            type="password"
            autoComplete="off"
            maxLength={200}
            value={key}
            onValueChange={setKey}
            placeholder={placeholder}
            data-testid={`cap-search-api-key-${provider.id}`}
            autoFocus
          />
          <Button type="submit" size="sm" disabled={busy || !key.trim()} loading={busy}>
            {t('search.apiSave')}
          </Button>
          <IconAction label={t('ui.cancel')} icon={X} onClick={cancel} />
        </form>
      ) : null}
      {error ? <Warn>{error}</Warn> : null}
    </Entry>
  )
}
