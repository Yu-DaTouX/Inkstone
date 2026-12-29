import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { isTerminalOnly, rankByDownloads, rankPiPackages } from '../../../../shared/market'
import type {
  MarketItem,
  MarketKind,
  MarketOverviewResult,
  MarketSearchResponse,
  MarketSourcesConfig
} from '../../../../shared/market'
import { ArrowRight, Languages, RefreshCw, Search, SlidersHorizontal } from '../../ui/icons'
import { Button } from '../../ui-coss/button'
import { Input } from '../../ui-coss/input'
import { Switch } from '../../ui-coss/switch'
import { SegmentedControl } from '../../ui'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { marketText } from './market-text'
import { MarketDetailDrawer } from './MarketDetailDrawer'
import { MarketSourcesPanel } from './MarketSourcesPanel'
import { MarketRowItem } from './MarketRowItem'
import './market.css'

type MarketTab = 'discover' | 'installed' | 'sources'
const KIND_FILTERS: ReadonlyArray<MarketKind | 'all'> = ['all', 'mcp', 'skill', 'bundle', 'pi-package']

interface MarketSection {
  key: string
  title: string
  items: MarketItem[]
  moreKind?: MarketKind
  moreCount?: number
}

function mcpGroupOf(item: MarketItem): string {
  if (item.origin === 'mcp-registry') return 'mcp-community'
  if (item.tags.includes('group:dev') || item.id === 'official:codegraph') return 'mcp-dev'
  if (item.tags.includes('group:workspace')) return 'mcp-workspace'
  if (item.tags.includes('group:data')) return 'mcp-data'
  if (item.tags.includes('group:search')) return 'mcp-search'
  if (item.tags.includes('group:local')) return 'mcp-local'
  return 'mcp-dev'
}

export function MarketPage(): ReactElement {
  const { lang } = useI18n()
  const txt = marketText(lang)
  const cwd = useStore((s) => s.session?.cwd ?? s.settings?.cwd ?? '')

  const [tab, setTab] = useState<MarketTab>('discover')
  const [overview, setOverview] = useState<MarketOverviewResult | null>(null)
  const [searchRes, setSearchRes] = useState<MarketSearchResponse | null>(null)
  const [query, setQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<MarketKind | 'all'>('all')
  const [hideTuiOnly, setHideTuiOnly] = useState(true)
  const [sortDownloads, setSortDownloads] = useState(true)
  const sortRef = useRef(true)
  const [autoTranslate, setAutoTranslate] = useState(() => lang !== 'en-US')
  const [loading, setLoading] = useState(true)
  const [searching, setSearching] = useState(false)
  const [npmOffset, setNpmOffset] = useState(0)
  const [extraItems, setExtraItems] = useState<MarketItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const mounted = useRef(true)
  const searchGen = useRef(0)
  const loadMoreRef = useRef<HTMLDivElement | null>(null)
  const mainScrollRef = useRef<HTMLDivElement | null>(null)

  const runSearch = useCallback(async (text: string, hideTui: boolean, kind: MarketKind | 'all', offset = 0, append = false): Promise<void> => {
    const clean = text.trim()
    setAppliedQuery(clean)
    const gen = ++searchGen.current
    setSearching(true)
    try {
      const res = await window.yan.market.search({
        query: clean,
        cwd,
        hideTuiOnly: hideTui,
        offset,
        ...(sortRef.current ? { sort: 'downloads' as const } : {}),
        ...(kind !== 'all' ? { kinds: kind === 'bundle' ? ['bundle', 'export'] : [kind] } : {})
      })
      if (mounted.current && searchGen.current === gen) {
        if (append) {
          setExtraItems((prev) => [...prev, ...res.items])
          setNpmOffset(offset)
        } else {
          setSearchRes(res)
          setExtraItems([])
          setNpmOffset(0)
        }
      }
    } catch {
    } finally {
      if (mounted.current && searchGen.current === gen) setSearching(false)
    }
  }, [cwd])

  const loadOverview = useCallback(async (refresh = false): Promise<void> => {
    setLoading(true)
    try {
      const next = await window.yan.market.overview(cwd, refresh)
      if (mounted.current) setOverview(next)
    } catch {
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [cwd])

  useEffect(() => {
    mounted.current = true
    void loadOverview(false)
    void runSearch('', true, 'all')
    return () => { mounted.current = false }
  }, [loadOverview, runSearch])

  const allKnownItems = useMemo(() => {
    const map = new Map<string, MarketItem>()
    for (const list of [overview?.items, overview?.installedItems, searchRes?.items, extraItems]) {
      for (const item of list ?? []) {
        if (!map.has(item.id)) map.set(item.id, item)
      }
    }
    return [...map.values()]
  }, [overview, searchRes, extraItems])

  const discoverItems = useMemo(() => {
    const base = searchRes ? [...searchRes.items, ...extraItems] : (overview?.items ?? [])
    const seen = new Set<string>()
    return (sortDownloads ? rankByDownloads : rankPiPackages)(base.filter((item) => {
      if (seen.has(item.id)) return false
      seen.add(item.id)
      if (kindFilter === 'bundle') {
        if (item.kind !== 'bundle' && item.kind !== 'export') return false
      } else if (kindFilter !== 'all' && item.kind !== kindFilter) {
        return false
      }
      if (hideTuiOnly && isTerminalOnly(item)) return false
      return true
    }))
  }, [searchRes, extraItems, overview, kindFilter, hideTuiOnly, sortDownloads])

  const installedItems = useMemo(() => {
    const list = rankPiPackages(overview?.installedItems ?? [])
    if (kindFilter === 'all') return list
    if (kindFilter === 'bundle') return list.filter((item) => item.kind === 'bundle' || item.kind === 'export')
    return list.filter((item) => item.kind === kindFilter)
  }, [overview, kindFilter])

  const activeList = tab === 'installed' ? installedItems : discoverItems
  const selectedItem = useMemo(
    () => (selectedId ? allKnownItems.find((item) => item.id === selectedId) ?? null : null),
    [allKnownItems, selectedId]
  )

  const relatedItems = useMemo(() => {
    if (!selectedItem) return []
    const sameKind = allKnownItems.filter((it) => it.id !== selectedItem.id && it.kind === selectedItem.kind)
    const selectedGroup = selectedItem.kind === 'mcp' ? mcpGroupOf(selectedItem) : selectedItem.category
    const prioritized = sameKind.sort((a, b) => {
      const aMatch = (a.kind === 'mcp' ? mcpGroupOf(a) : a.category) === selectedGroup ? 0 : 1
      const bMatch = (b.kind === 'mcp' ? mcpGroupOf(b) : b.category) === selectedGroup ? 0 : 1
      return aMatch - bMatch
    })
    return prioritized.slice(0, 4)
  }, [allKnownItems, selectedItem])

  // 按视图生成清晰分区：全部（精选分栏）、MCP（按用途分栏）、搜索/单类别（紧凑平铺）
  const sections = useMemo((): MarketSection[] | null => {
    if (tab !== 'discover' || appliedQuery.length > 0) return null
    if (kindFilter === 'all') {
      const mcps = discoverItems.filter((it) => it.kind === 'mcp')
      const skills = discoverItems.filter((it) => it.kind === 'skill')
      const official = discoverItems.filter((it) => it.kind === 'bundle' || it.kind === 'export')
      const piPkgs = discoverItems.filter((it) => it.kind === 'pi-package')
      const out: MarketSection[] = []
      if (mcps.length > 0) {
        out.push({
          key: 'featured-mcp',
          title: txt.sectionGroupLabel('featured-mcp'),
          items: mcps.slice(0, 10),
          moreKind: 'mcp',
          moreCount: mcps.length
        })
      }
      if (skills.length > 0) {
        out.push({
          key: 'featured-skill',
          title: txt.sectionGroupLabel('featured-skill'),
          items: skills.slice(0, 8),
          moreKind: 'skill',
          moreCount: skills.length
        })
      }
      if (official.length > 0) {
        out.push({
          key: 'featured-official',
          title: txt.sectionGroupLabel('featured-official'),
          items: official
        })
      }
      if (piPkgs.length > 0) {
        out.push({
          key: 'featured-pi',
          title: txt.sectionGroupLabel('featured-pi'),
          items: piPkgs.slice(0, 6),
          moreKind: 'pi-package',
          moreCount: searchRes?.totalNpm || piPkgs.length
        })
      }
      return out
    }
    if (kindFilter === 'mcp') {
      const order = ['mcp-dev', 'mcp-workspace', 'mcp-data', 'mcp-search', 'mcp-local', 'mcp-community']
      const buckets = new Map<string, MarketItem[]>()
      for (const item of discoverItems) {
        const g = mcpGroupOf(item)
        const arr = buckets.get(g) ?? []
        arr.push(item)
        buckets.set(g, arr)
      }
      return order
        .map((key) => ({ key, title: txt.sectionGroupLabel(key), items: buckets.get(key) ?? [] }))
        .filter((sec) => sec.items.length > 0)
    }
    return null
  }, [tab, appliedQuery, kindFilter, discoverItems, txt, searchRes?.totalNpm])

  const openDetail = useCallback((id: string) => {
    setSelectedId(id)
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' })
  }, [])

  const closeDetail = useCallback(() => {
    setSelectedId(null)
  }, [])

  useEffect(() => {
    if (!selectedId) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSelectedId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedId])

  const handleSaveSources = async (next: MarketSourcesConfig): Promise<void> => {
    await window.yan.market.saveSources(next)
    await loadOverview(true)
    await runSearch(appliedQuery, hideTuiOnly, kindFilter)
  }

  const handleItemChanged = async (): Promise<void> => {
    await loadOverview(false)
    await runSearch(appliedQuery, hideTuiOnly, kindFilter)
  }

  const selectKind = (kind: MarketKind | 'all'): void => {
    setKindFilter(kind)
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    if (tab === 'discover') void runSearch(appliedQuery, hideTuiOnly, kind)
  }

  const installedCount = overview?.installedItems.length ?? 0
  const updateCount = overview?.summary.updateCount ?? 0
  const hasMoreNpm =
    !selectedItem &&
    tab === 'discover' &&
    (kindFilter === 'pi-package' || (kindFilter === 'all' && appliedQuery.length > 0)) &&
    (searchRes?.totalNpm ?? 0) > npmOffset + 24

  // 滚动接近底部时自动加载下一页，无需手动点击「加载更多」
  useEffect(() => {
    if (!hasMoreNpm || searching) return
    const sentinel = loadMoreRef.current
    const root = mainScrollRef.current
    if (!sentinel) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void runSearch(appliedQuery, hideTuiOnly, kindFilter, npmOffset + 24, true)
        }
      },
      { root, rootMargin: '320px 0px' }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMoreNpm, searching, runSearch, appliedQuery, hideTuiOnly, kindFilter, npmOffset])

  return (
    <div className="market-page" data-testid="market-page">
      <div className="market-main" ref={mainScrollRef}>
        {selectedItem ? (
          <MarketDetailDrawer
            lang={lang}
            item={selectedItem}
            cwd={cwd}
            autoTranslate={autoTranslate && lang !== 'en-US'}
            relatedItems={relatedItems}
            onSelectRelated={openDetail}
            onClose={closeDetail}
            onChanged={handleItemChanged}
          />
        ) : (
          <div className="market-inner">
            <header className="market-head">
              <div className="market-head-left">
                <h1 className="market-title-row">{txt.title}</h1>
              </div>
              <div className="market-head-actions">
                <SegmentedControl<MarketTab>
                  label={txt.title}
                  value={tab}
                  onChange={(value) => setTab(value)}
                  options={[
                    { value: 'discover', label: txt.tabDiscover },
                    { value: 'installed', label: `${txt.tabInstalled}${installedCount ? ` (${installedCount})` : ''}${updateCount ? ` · ${updateCount}` : ''}` },
                    { value: 'sources', label: txt.tabSources }
                  ]}
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  loading={loading || searching}
                  aria-label={txt.refresh}
                  title={txt.refresh}
                  onClick={() => {
                    void loadOverview(true)
                    void runSearch(appliedQuery, hideTuiOnly, kindFilter)
                  }}
                  data-testid="market-refresh"
                >
                  <RefreshCw className="size-3.5" />
                </Button>
              </div>
            </header>

            {tab === 'sources' && overview ? (
              <MarketSourcesPanel lang={lang} config={overview.config} onSave={handleSaveSources} />
            ) : (
              <>
                <div className="market-toolbar">
                  {tab === 'discover' ? (
                    <form
                      className="market-search-bar"
                      role="search"
                      onSubmit={(event) => {
                        event.preventDefault()
                        void runSearch(query, hideTuiOnly, kindFilter)
                      }}
                    >
                      <div className="market-search-wrap">
                        <Search className="market-search-ico size-3.5" aria-hidden="true" />
                        <Input
                          size="sm"
                          type="search"
                          className="market-search-input"
                          value={query}
                          onValueChange={(value) => {
                            setQuery(value)
                            if (!value.trim() && appliedQuery) {
                              void runSearch('', hideTuiOnly, kindFilter)
                            }
                          }}
                          placeholder={txt.searchPlaceholder}
                          data-testid="market-search-input"
                        />
                      </div>
                      <button type="submit" className="sr-only" data-testid="market-search-submit">{txt.searchBtn}</button>
                    </form>
                  ) : null}

                  <div className="market-pills" role="group" aria-label={txt.allKinds}>
                    {KIND_FILTERS.map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        className="market-pill"
                        data-active={kindFilter === kind ? '1' : '0'}
                        onClick={() => selectKind(kind)}
                      >
                        {kind === 'all' ? txt.allKinds : txt.kindLabel(kind)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="market-subbar" data-testid="market-context-bar">
                  <div className="market-subbar-left">
                    {overview ? (
                      <>
                        <span>
                          {txt.contextSummary(
                            overview.summary.bundledCount,
                            overview.summary.mcpActiveCount,
                            overview.summary.skillCount,
                            overview.summary.piPackageCount
                          )}
                        </span>
                        <button type="button" className="market-link-btn" onClick={() => useStore.getState().openSettings('mcp')}>
                          <SlidersHorizontal className="size-3" /> MCP
                        </button>
                        <button type="button" className="market-link-btn" onClick={() => useStore.getState().openSettings('skills')}>
                          <SlidersHorizontal className="size-3" /> Skill
                        </button>
                      </>
                    ) : null}
                  </div>
                  {tab === 'discover' ? (
                    <div className="market-filter-toggles">
                      {lang !== 'en-US' ? (
                        <label className="market-toggle-label" data-testid="market-translate-toggle">
                          <Switch checked={autoTranslate} onCheckedChange={setAutoTranslate} />
                          <Languages className="size-3.5" aria-hidden="true" />
                          <span>{txt.bilingualTranslate}</span>
                        </label>
                      ) : null}
                      {kindFilter === 'all' || kindFilter === 'mcp' || kindFilter === 'pi-package' ? (
                        <label className="market-toggle-label" data-testid="market-sort-downloads">
                          <Switch
                            checked={sortDownloads}
                            onCheckedChange={(checked) => {
                              setSortDownloads(checked)
                              sortRef.current = checked
                              void runSearch(appliedQuery, hideTuiOnly, kindFilter)
                            }}
                          />
                          <span>{txt.sortDownloads}</span>
                        </label>
                      ) : null}
                      {kindFilter === 'all' || kindFilter === 'pi-package' ? (
                        <label className="market-toggle-label">
                          <Switch
                            checked={hideTuiOnly}
                            onCheckedChange={(checked) => {
                              setHideTuiOnly(checked)
                              void runSearch(appliedQuery, checked, kindFilter)
                            }}
                          />
                          <span>{txt.hideTuiOnly}</span>
                        </label>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {activeList.length === 0 ? (
                  searching ? (
                    <div className="market-row-grid" aria-busy="true" data-testid="market-skeleton-grid">
                      {[0, 1, 2, 3, 4, 5].map((idx) => (
                        <div key={idx} className="market-skeleton-row">
                          <div className="market-skeleton-avatar" />
                          <div className="market-skeleton-body">
                            <div className="market-skeleton-line" style={{ width: '42%', height: 13 }} />
                            <div className="market-skeleton-line" style={{ width: '88%', height: 11 }} />
                            <div className="market-skeleton-line" style={{ width: '56%', height: 10 }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="market-empty" data-testid="market-empty">
                      {tab === 'installed' ? txt.emptyInstalled : txt.emptyDiscover}
                    </div>
                  )
                ) : sections ? (
                  <div className="market-sections" data-testid="market-grid">
                    {sections.map((section) => (
                      <section key={section.key} className="market-section">
                        <div className="market-section-head">
                          <h2 className="market-section-title">
                            {section.title}
                            <span className="market-section-count">{section.moreCount ?? section.items.length}</span>
                          </h2>
                          {section.moreKind ? (
                            <button
                              type="button"
                              className="market-section-more"
                              onClick={() => selectKind(section.moreKind!)}
                            >
                              <span>{txt.viewAll}</span>
                              <ArrowRight className="size-3.5" />
                            </button>
                          ) : null}
                        </div>
                        <div className="market-row-grid">
                          {section.items.map((item, idx) => (
                            <MarketRowItem
                              key={item.id}
                              item={item}
                              index={idx}
                              lang={lang}
                              cwd={cwd}
                              autoTranslate={autoTranslate && lang !== 'en-US'}
                              onSelect={() => openDetail(item.id)}
                            />
                          ))}
                        </div>
                      </section>
                    ))}
                    {searching ? (
                      <div className="market-auto-more">{lang === 'en-US' ? 'Syncing remote catalogs...' : '正在同步远程目录…'}</div>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <div className="market-row-grid" data-testid="market-grid">
                      {activeList.map((item, idx) => (
                        <MarketRowItem
                          key={item.id}
                          item={item}
                          index={idx}
                          lang={lang}
                          cwd={cwd}
                          autoTranslate={autoTranslate && lang !== 'en-US'}
                          onSelect={() => openDetail(item.id)}
                        />
                      ))}
                    </div>
                    {hasMoreNpm ? (
                      <div ref={loadMoreRef} className="market-auto-more" data-testid="market-auto-more" aria-live="polite">
                        {searching
                          ? (lang === 'en-US' ? 'Loading more...' : '正在自动加载更多…')
                          : (lang === 'en-US' ? `Scroll for more (${searchRes?.totalNpm.toLocaleString()} total)` : `继续向下自动加载（共 ${searchRes?.totalNpm.toLocaleString()} 个）`)}
                      </div>
                    ) : null}
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
