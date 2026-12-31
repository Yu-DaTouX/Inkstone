import { useMemo, useState, type ReactElement } from 'react'
import { ChevronRight, Eye, Search, Star } from '../../../ui/icons'
import { useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { AccountBadge, useMultipleCodexAccounts } from '../../../patterns/AccountBadge'
import { codexNumber, expandProviderOrder, nativeProvider } from '../../../../../shared/codex-provider'
import { modelKey } from '../../../../../shared/model-selection'
import type { ModelInfo } from '../../../../../shared/ipc'
import { Button, Input, SettingsCard, SettingsEmpty, SettingsLine, SettingsSwitch } from '../coss/kit'
import { isFavorite, isHidden, resolveLegacyChoices, sortByProviderThenNewest, toggleFavorite, withHidden } from './models-model'
import { useModelsText } from './models-text'

const FILTER_AT = 8
const EMPTY: never[] = []

export function ModelVisibilityGroup(): ReactElement {
  const t = useT()
  const text = useModelsText()
  const multi = useMultipleCodexAccounts()
  const models = useStore((s) => s.models)
  const storedFavorites = useStore((s) => s.settings?.modelFavorites ?? EMPTY)
  const storedHidden = useStore((s) => s.settings?.modelHidden ?? EMPTY)
  const favorites = useMemo(() => resolveLegacyChoices(storedFavorites, models), [storedFavorites, models])
  const hidden = useMemo(() => withHidden(resolveLegacyChoices(storedHidden, models), favorites, false), [storedHidden, models, favorites])
  const providerOrder = useStore((s) => s.settings?.modelProviderOrder ?? EMPTY)
  const patchSettings = useStore((s) => s.patchSettings)
  const notify = useStore((s) => s.notify)
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const toggleProvider = (provider: string): void =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(provider)) next.delete(provider)
      else next.add(provider)
      return next
    })

  const expandedOrder = useMemo(() => expandProviderOrder(providerOrder, models), [providerOrder, models])
  const sorted = useMemo(() => sortByProviderThenNewest(models, expandedOrder), [models, expandedOrder])
  const q = query.trim().toLowerCase()
  const shown = q ? sorted.filter((m) => `${m.name} ${m.id} ${m.provider}`.toLowerCase().includes(q)) : sorted
  const groups = useMemo(() => {
    const byProvider = new Map<string, ModelInfo[]>()
    for (const m of shown) byProvider.set(m.provider, [...(byProvider.get(m.provider) ?? []), m])
    return [...byProvider.entries()]
  }, [shown])

  const hiddenCount = models.filter((m) => isHidden(hidden, m) && !isFavorite(favorites, m)).length
  const favoriteCount = models.filter((m) => isFavorite(favorites, m)).length

  const save = (patch: Parameters<typeof patchSettings>[0]): void => {
    void patchSettings(patch).catch(() => notify('error', t('models.selectFailed')))
  }

  const setHidden = (list: readonly ModelInfo[], hide: boolean): void => {
    const state = useStore.getState()
    const currentFavorites = resolveLegacyChoices(state.settings?.modelFavorites ?? [], state.models)
    const currentHidden = resolveLegacyChoices(state.settings?.modelHidden ?? [], state.models)
    const targets = hide ? list.filter((m) => !isFavorite(currentFavorites, m)) : list
    save({ modelHidden: withHidden(currentHidden, targets, hide) })
  }

  const toggleStar = (m: ModelInfo): void => {
    const state = useStore.getState()
    const currentFavorites = resolveLegacyChoices(state.settings?.modelFavorites ?? [], state.models)
    const currentHidden = resolveLegacyChoices(state.settings?.modelHidden ?? [], state.models)
    const adding = !isFavorite(currentFavorites, m)
    save({
      modelFavorites: toggleFavorite(currentFavorites, m),
      ...(adding && isHidden(currentHidden, m) ? { modelHidden: withHidden(currentHidden, [m], false) } : {})
    })
  }

  const counter = [
    q
      ? text('visCountShown').replace('{n}', String(shown.length)).replace('{total}', String(models.length))
      : text('visCount').replace('{n}', String(models.length)),
    favoriteCount ? text('visCountFav').replace('{n}', String(favoriteCount)) : '',
    hiddenCount ? text('visCountHidden').replace('{n}', String(hiddenCount)) : ''
  ].filter(Boolean).join(' · ')

  return (
    <SettingsCard
      title={text('visTitle')}
      description={text('visDesc')}
      testId="ms-visibility"
      actions={
        hidden.length ? (
          <Button variant="ghost" size="sm" data-testid="ms-visibility-reset" onClick={() => save({ modelHidden: [] })}>
            <Eye className="size-3.5" aria-hidden="true" />
            {text('visShowAll')}
          </Button>
        ) : undefined
      }
    >
      <div className="flex min-h-12 items-center gap-3 px-4 py-2 empty:hidden data-[empty]:hidden" data-setting-id="models-visibility" data-setting-row="" data-empty={models.length ? undefined : ''}>
        {models.length > FILTER_AT ? (
          <span className="relative flex w-60 items-center">
            <Search className="pointer-events-none absolute start-2.5 size-3.5 text-muted-foreground" aria-hidden="true" />
            <Input size="sm" type="search" className="w-full *:ps-8" aria-label={text('visFilter')} placeholder={text('visFilter')} value={query} onValueChange={(value) => setQuery(value)} />
          </span>
        ) : null}
        <span className="ms-auto text-muted-foreground text-xs tabular-nums">{counter}</span>
      </div>
      {models.length === 0 ? <div className="px-4 py-3"><SettingsEmpty>{text('visNoModels')}</SettingsEmpty></div> : null}
      {models.length > 0 && shown.length === 0 ? <div className="px-4 py-3"><SettingsEmpty>{text('visEmpty')}</SettingsEmpty></div> : null}
      {groups.map(([provider, list]) => {
        const allHidden = list.every((m) => isFavorite(favorites, m) || isHidden(hidden, m))
        const open = !!q || expanded.has(provider)
        const hiddenHere = list.filter((m) => isHidden(hidden, m) && !isFavorite(favorites, m)).length
        const summary = [
          text('visCount').replace('{n}', String(list.length)),
          hiddenHere ? text('visCountHidden').replace('{n}', String(hiddenHere)) : ''
        ].filter(Boolean).join(' · ')
        return (
          <SettingsLine
            key={provider}
            testId="ms-visibility-provider"
            data={{ open: open ? '1' : '0' }}
            label={
              <button
                type="button"
                className="-m-1 inline-flex items-center gap-1.5 rounded-md p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                aria-expanded={open}
                onClick={() => toggleProvider(provider)}
              >
                <ChevronRight className={open ? 'size-3.5 rotate-90 text-muted-foreground transition-transform motion-reduce:transition-none' : 'size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none'} aria-hidden="true" />
                {nativeProvider(provider)}{multi && codexNumber(provider) && <AccountBadge instance={provider} />}
              </button>
            }
            description={<span className="ps-5">{summary}</span>}
            control={<SettingsSwitch label={allHidden ? text('visShowAll') : text('visHideAll')} checked={!allHidden} onChange={(on) => setHidden(list, !on)} />}
            subOpen={open}
            sub={
              <ul className="m-0 flex list-none flex-col p-0">
                {list.map((m) => {
                  const favorite = isFavorite(favorites, m)
                  const off = !favorite && isHidden(hidden, m)
                  return (
                    <li key={modelKey(m)} className="flex min-h-9 items-center gap-2 data-hidden:opacity-60" data-hidden={off ? '1' : undefined} data-testid="ms-visibility-row">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className={favorite ? 'text-warning-foreground' : 'text-muted-foreground'}
                        aria-pressed={favorite}
                        aria-label={`${favorite ? text('pickerUnfavoriteCurrent') : text('pickerFavoriteCurrent')}: ${m.name}`}
                        title={favorite ? text('pickerUnfavoriteCurrent') : text('pickerFavoriteCurrent')}
                        onClick={() => toggleStar(m)}
                      >
                        <Star className="size-3.5" fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
                      </Button>
                      <span className="flex min-w-0 flex-1 items-baseline gap-2">
                        <span className="truncate text-foreground text-sm">{m.name}</span>
                        {m.name !== m.id ? <code className="truncate font-mono text-muted-foreground text-xs">{m.id}</code> : null}
                      </span>
                      <SettingsSwitch label={text('visToggle').replace('{name}', m.name)} checked={!off} disabled={favorite} onChange={(on) => setHidden([m], !on)} />
                    </li>
                  )
                })}
              </ul>
            }
          />
        )
      })}
    </SettingsCard>
  )
}
