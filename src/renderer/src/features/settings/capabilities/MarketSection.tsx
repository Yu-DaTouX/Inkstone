import { useRef, useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import type { MarketPackage, MarketSearchResult } from '../../../../../shared/plugin-market'
import { ChevronLeft, ChevronRight, ExternalLink, Package, Puzzle, Search } from '../../../ui/icons'
import { Button, Input, SettingsFold, SettingsLine } from '../coss/kit'
import { useStore } from '../../../state/store'
import { useUiV3 } from '../../../state/ui-v3'
import { marketText } from '../../market/market-text'
import { useCapsText } from './text'
import { PackagesPanel } from './PackagesPanel'
import { InkstonePluginGroup } from './InkstonePluginGroup'
import { Empty, Entry, Group, IconAction, ListSkeleton, MainAction, Panel, Warn } from './rows'
import { MARKET_PAGE_SIZE, marketRange } from './model'

export function MarketSection(): ReactElement {
  const { t, lang } = useI18n()
  const text = useCapsText()
  const mText = marketText(lang)
  const [query, setQuery] = useState('')
  const [applied, setApplied] = useState('')
  const [offset, setOffset] = useState(0)
  const [catalog, setCatalog] = useState<MarketSearchResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState('')
  const [selectionKey, setSelectionKey] = useState(0)
  const generation = useRef(0)

  const runSearch = (nextQuery: string, nextOffset: number): void => {
    const current = ++generation.current
    setLoading(true)
    setApplied(nextQuery)
    setOffset(nextOffset)
    setCatalog(null)
    void window.yan.packages
      .search(nextQuery, nextOffset)
      .then((result) => {
        if (generation.current === current) setCatalog(result)
      })
      .catch((error: unknown) => {
        if (generation.current === current) {
          setCatalog({ ok: false, entries: [], total: 0, error: error instanceof Error ? error.message : String(error) })
        }
      })
      .finally(() => {
        if (generation.current === current) setLoading(false)
      })
  }

  const search = (): void => {
    const next = query.trim()
    if (!next) return
    runSearch(next, 0)
  }

  const goPage = (nextOffset: number): void => {
    if (!applied) return
    runSearch(applied, nextOffset)
  }

  const choose = (source: string): void => {
    setSelected(source)
    setSelectionKey((value) => value + 1)
  }

  const total = catalog?.ok ? catalog.total : 0
  const range = marketRange(total, offset)
  const status =
    catalog?.ok === false
      ? t('market.searchError', { error: catalog.error ?? '' })
      : catalog?.ok && !catalog.entries.length && !loading
        ? t('market.empty')
        : ''

  const openFullMarket = (): void => {
    useStore.getState().closeSettings()
    useUiV3.getState().navigate({ name: 'market' })
  }

  return (
    <Panel label={t('market.title')}>
      <Group title={mText.title} desc={mText.settingsJumpDesc} settingId="caps-market-open-full">
        <SettingsLine
          label={mText.openFullMarket}
          control={
            <Button variant="default" size="sm" onClick={openFullMarket} data-testid="caps-market-open-full-btn">
              <Puzzle className="size-3.5" aria-hidden="true" />
              {mText.openFullMarket}
            </Button>
          }
        />
      </Group>

      <InkstonePluginGroup />

      <SettingsFold label={t('market.developer')} settingId="caps-market-developer" testId="caps-market-developer">
      <Group
        title={t('market.pi')}
        desc={t('market.piDesc')}
        settingId="caps-market-pi"
        actions={
          <IconAction label={t('pkg.catalog')} icon={ExternalLink} onClick={() => void window.yan.browser.openExternal('https://pi.dev/packages')} testId="caps-market-catalog" />
        }
      >
        <SettingsLine
          label={t('market.searchBtn')}
          fill
          control={
            <form
              className="flex w-full items-center gap-2"
              role="search"
              onSubmit={(event) => {
                event.preventDefault()
                search()
              }}
            >
              <Input
                size="sm"
                type="search"
                aria-label={t('market.search')}
                className="min-w-0 flex-1"
                value={query}
                onValueChange={setQuery}
                placeholder={t('market.search')}
                data-testid="caps-market-search"
              />
              <Button
                type="submit"
                variant="outline"
                size="icon-sm"
                aria-label={t('market.searchBtn')}
                title={t('market.searchBtn')}
                disabled={loading || !query.trim()}
                data-testid="caps-market-search-btn"
              >
                <Search className={loading ? 'size-3.5 animate-pulse motion-reduce:animate-none' : 'size-3.5'} aria-hidden="true" />
              </Button>
            </form>
          }
        />

        {loading && !catalog?.entries.length ? (
          <div role="status" aria-label={t('pkg.working')}>
            <ListSkeleton rows={2} />
          </div>
        ) : null}
        {status ? (
          catalog?.ok === false ? <div className="px-4 py-3"><Warn>{status}</Warn></div> : <Empty>{status}</Empty>
        ) : null}

        {catalog?.ok && catalog.entries.length ? (
          <div className="flex flex-col divide-y divide-border" data-testid="caps-market-results" aria-busy={loading}>
            {catalog.entries.map((pkg: MarketPackage) => {
              const metaParts = [pkg.version, pkg.publisher, pkg.description]
              return (
                <Entry
                  key={pkg.name}
                  testId="caps-market-result"
                  name={pkg.name}
                  nameTitle={pkg.name}
                  href={pkg.homepage ?? pkg.npmUrl}
                  meta={metaParts}
                  actions={
                    <>
                      {pkg.homepage ? <IconAction label="npm" icon={Package} onClick={() => void window.yan.browser.openExternal(pkg.npmUrl)} /> : null}
                      <MainAction onClick={() => choose(pkg.source)} testId="caps-market-choose">
                        {t('market.choose')}
                      </MainAction>
                    </>
                  }
                />
              )
            })}
          </div>
        ) : null}

        {total > MARKET_PAGE_SIZE ? (
          <div className="flex items-center justify-center gap-2 px-4 py-2">
            <IconAction label={t('market.previous')} icon={ChevronLeft} disabled={loading || offset === 0} onClick={() => goPage(Math.max(0, offset - MARKET_PAGE_SIZE))} />
            <span className="text-muted-foreground text-xs tabular-nums">{t('market.range', { from: range.from, to: range.to, total })}</span>
            <IconAction label={t('market.next')} icon={ChevronRight} disabled={loading || offset + MARKET_PAGE_SIZE >= total} onClick={() => goPage(offset + MARKET_PAGE_SIZE)} />
          </div>
        ) : null}
      </Group>

      <PackagesPanel mode="install" initialSource={selected} selectionKey={selectionKey} note={text('extensionsPackagesNote')} />
      </SettingsFold>
    </Panel>
  )
}
