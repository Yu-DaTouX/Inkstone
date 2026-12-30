import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useT } from '../../../i18n'
import type {
  PackageActionResultView,
  PackageEntryView,
  PackageListingView
} from '../../../../../shared/ipc'
import { ChevronDown, CloudDownload, Download, RefreshCw, SlidersHorizontal, Trash2 } from '../../../ui/icons'
import { Button, Input, SettingsLine, SettingsSwitch } from '../coss/kit'
import { PiPackageTrimmer } from './PiPackageTrimmer'
import { useCapsText } from './text'
import { useConfirm } from './confirm'
import { createOperationTracker, runGuardedOperation, type OperationTracker } from './operation-state'
import { useViewedProject } from './use-viewed-project'
import { Done, Empty, Entry, Group, IconAction, ListSkeleton, Raw, Warn } from './rows'

type PackageActionKind = 'install' | 'remove' | 'update'

const RESULT_LABEL = { install: 'pkg.installBtn', update: 'pkg.update', remove: 'pkg.remove' } as const

interface PackagesPanelProps {
  initialSource?: string
  selectionKey?: number
  mode: 'install' | 'installed'
  note?: ReactNode
  /** installed：同一张卡片里、排在包后面的本地扩展 */
  extra?: ReactNode
  actions?: ReactNode
  onReload?: () => Promise<void>
}

export function PackagesPanel({
  initialSource = '',
  selectionKey = 0,
  mode,
  note,
  extra,
  actions,
  onReload
}: PackagesPanelProps): ReactElement {
  const t = useT()
  const text = useCapsText()
  const confirm = useConfirm()
  const { cwd } = useViewedProject()
  const [reloading, setReloading] = useState(false)
  const [listing, setListing] = useState<PackageListingView | null>(null)
  const [busy, setBusy] = useState('')
  const [result, setResult] = useState<PackageActionResultView | null>(null)
  const [resultKind, setResultKind] = useState<PackageActionKind>('install')
  const [staleNotice, setStaleNotice] = useState<string | null>(null)
  const [source, setSource] = useState(initialSource)
  const [local, setLocal] = useState(false)
  const [showRaw, setShowRaw] = useState(false)
  const mounted = useRef(true)
  const generation = useRef(0)
  const tracker = useRef<OperationTracker>(createOperationTracker()).current

  useEffect(() => {
    if (initialSource) setSource(initialSource)
  }, [initialSource, selectionKey])

  const load = useCallback(async (): Promise<void> => {
    const current = ++generation.current
    try {
      const next = await window.yan.packages.list(cwd)
      if (mounted.current && current === generation.current) setListing(next)
    } catch (cause) {
      if (!mounted.current || current !== generation.current) return
      setListing({
        ok: false,
        agentDir: '',
        userSettings: '',
        projectSettings: '',
        entries: [],
        error: cause instanceof Error ? cause.message : String(cause)
      })
    }
  }, [cwd])

  useEffect(() => {
    mounted.current = true
    void load()
    return () => {
      mounted.current = false
      generation.current++
      tracker.invalidateScope()
    }
  }, [load, tracker])

  const run = async (kind: 'install' | 'remove' | 'update', src: string, targetLocal: boolean): Promise<void> => {
    if (kind === 'install') {
      const accepted = await confirm({
        title: t('pkg.install'),
        body: t('pkg.warn'),
        detail: src,
        confirmLabel: t('pkg.installBtn'),
        tone: 'danger'
      })
      if (!accepted) return
    }
    if (kind === 'remove') {
      const accepted = await confirm({
        title: t('pkg.remove'),
        body: t('pkg.removeBody'),
        detail: src,
        confirmLabel: t('pkg.remove'),
        tone: 'danger'
      })
      if (!accepted) return
    }
    let dismissed = false
    const allowLifecycleScripts = kind === 'remove'
      ? false
      : await confirm({
          onDismiss: () => { dismissed = true },
          title: t('pkg.scriptsTitle'),
          body: t('pkg.scriptsBody'),
          detail: src,
          confirmLabel: t('pkg.scriptsAllow'),
          cancelLabel: t('pkg.scriptsSkip'),
          tone: 'danger'
        })
    if (dismissed) return
    setShowRaw(false)
    setStaleNotice(null)
    await runGuardedOperation<PackageActionResultView>({
      tracker,
      isMounted: () => mounted.current,
      setBusy: (value) =>
        setBusy(value ? `${kind}:${targetLocal ? 'project' : 'user'}:${src}` : ''),
      action: async () => {
        try {
          return await window.yan.packages.action({
            kind,
            source: src,
            local: targetLocal,
            cwd,
            ...(allowLifecycleScripts ? { allowLifecycleScripts: true } : {})
          })
        } catch (cause) {
          return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
        }
      },
      onResult: async (action) => {
        setResultKind(kind)
        setResult(action)
        if (action.listing) setListing(action.listing)
        else await load()
        if (action.ok && kind === 'install') setSource('')
      },
      onStale: () => setStaleNotice(text('pkgStaleResult'))
    })
  }

  const resultBlock = (
    <>
      {staleNotice ? <div className="px-4 py-3"><Warn>{staleNotice}</Warn></div> : null}
      {result ? (
        <div className="flex flex-col gap-2 px-4 py-3" data-testid="caps-pkg-result" data-ok={result.ok ? '1' : '0'}>
          {result.ok ? (
            <Done>{`${t(RESULT_LABEL[resultKind])} · ${result.output ?? 'ok'}`}</Done>
          ) : (
            <Warn>{`${t('pkg.failed')} · ${result.error ?? t('pkg.failed')}`}</Warn>
          )}
          {result.detail ? (
            <>
              <Button variant="ghost" size="sm" className="self-start" aria-expanded={showRaw} onClick={() => setShowRaw((value) => !value)} data-testid="caps-pkg-detail-toggle">
                <ChevronDown className={showRaw ? 'size-3.5 rotate-180 transition-transform motion-reduce:transition-none' : 'size-3.5 transition-transform motion-reduce:transition-none'} aria-hidden="true" />
                {showRaw ? t('pkg.hideRaw') : t('pkg.showRaw')}
              </Button>
              {showRaw ? <Raw>{result.detail}</Raw> : null}
            </>
          ) : null}
        </div>
      ) : null}
    </>
  )

  if (mode === 'install') {
    const canInstall = !busy && !!source.trim()
    return (
      <Group title={t('pkg.install')} desc={note} settingId="caps-market-install">
        <SettingsLine
          label={text('installSource')}
          description={<span className="block truncate" title={t('pkg.location', { dir: listing?.agentDir ?? '—' })}>{t('pkg.installDesc')}</span>}
          control={
            <form
              className="flex w-full items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                if (canInstall) void run('install', source.trim(), local)
              }}
            >
              <Input
                size="sm"
                aria-label={t('pkg.install')}
                className="min-w-0 flex-1"
                value={source}
                onValueChange={setSource}
                placeholder="npm:pi-zh-cn"
                data-testid="caps-pkg-source"
              />
              <Button type="submit" variant="outline" size="sm" disabled={!canInstall} loading={busy.startsWith('install')} data-testid="caps-pkg-install-btn">
                <Download className="size-3.5" aria-hidden="true" />
                {t('pkg.installBtn')}
              </Button>
            </form>
          }
          fill
        />
        <SettingsLine
          label={t('pkg.local')}
          control={<SettingsSwitch label={t('pkg.local')} checked={local} onChange={setLocal} testId="caps-pkg-local" />}
        />
        {resultBlock}
      </Group>
    )
  }

  const reload = async (): Promise<void> => {
    setReloading(true)
    await Promise.all([load(), onReload?.()])
    if (mounted.current) setReloading(false)
  }

  return (
    <Group
      title={text('extensions')}
      settingId="caps-extensions"
      actions={
        <>
          <IconAction label={text('sectionReload')} icon={RefreshCw} busy={reloading} disabled={reloading} onClick={() => void reload()} testId="caps-extensions-reload" />
          {actions}
        </>
      }
    >
      {!listing ? (
        <ListSkeleton rows={1} />
      ) : listing.ok === false ? (
        <div className="px-4 py-3"><Warn>{listing.error ?? t('pkg.listFailed')}</Warn></div>
      ) : listing.entries.length === 0 ? (
        extra ? null : <Empty>{t('pkg.empty')}</Empty>
      ) : (
        <div className="flex flex-col divide-y divide-border" data-testid="caps-pkg-list">
          {listing.entries.map((entry) => (
            <PackageItem
              key={`${entry.scope}:${entry.source}`}
              entry={entry}
              cwd={cwd}
              busy={!!busy}
              onRun={(kind) => void run(kind, entry.source, entry.scope === 'project')}
              onRefresh={load}
            />
          ))}
        </div>
      )}
      {extra}
      {resultBlock}
    </Group>
  )
}

function PackageItem({
  entry,
  cwd,
  busy,
  onRun,
  onRefresh
}: {
  entry: PackageEntryView
  cwd: string
  busy: boolean
  onRun: (kind: 'update' | 'remove') => void
  onRefresh: () => Promise<void>
}): ReactElement {
  const t = useT()
  const text = useCapsText()
  const [trimming, setTrimming] = useState(false)
  const repo = entry.repository?.replace(/^git\+/, '').replace(/\.git$/, '')
  return (
    <Entry
      testId="caps-pkg-item"
      name={entry.name}
      nameTitle={entry.name}
      href={repo && /^https?:\/\//.test(repo) ? repo : undefined}
      meta={[
        text(entry.scope === 'project' ? 'scopeProject' : 'scopeGlobal'),
        entry.version,
        entry.installed ? null : t('pkg.missing'),
        entry.description
      ]}
      metaTitle={[
        entry.description ?? t('pkg.noDesc'),
        t('pkg.sourceLine', { src: entry.source }),
        entry.repository ? t('pkg.repoLine', { url: entry.repository }) : null,
        entry.license ? t('pkg.licenseLine', { license: entry.license }) : null
      ].filter(Boolean).join('\n')}
      actions={
        <>
          {entry.installed ? (
            <IconAction
              label={text('pkgComponents')}
              icon={SlidersHorizontal}
              disabled={busy}
              expanded={trimming}
              onClick={() => setTrimming((v) => !v)}
              testId={`caps-pkg-trim-${entry.name}`}
            />
          ) : null}
          <IconAction label={t('pkg.update')} icon={CloudDownload} disabled={busy} onClick={() => onRun('update')} testId="caps-pkg-update" />
          <IconAction label={t('pkg.remove')} icon={Trash2} danger disabled={busy} onClick={() => onRun('remove')} testId="caps-pkg-remove" />
        </>
      }
    >
      {trimming && entry.installed ? (
        <div className="pt-2">
          <PiPackageTrimmer
            source={entry.source}
            scope={entry.scope}
            cwd={cwd}
            onSaved={onRefresh}
          />
        </div>
      ) : null}
    </Entry>
  )
}
