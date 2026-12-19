import { hourCycleOption } from '../../../lib/time-format'
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useI18n } from '../../../i18n'
import {
  BUILTIN_PLUGIN_CATALOG,
  COMMANDCODE_PROXY_PLUGIN,
  COMMANDCODE_PROXY_PROVIDER,
  pluginText,
  type PluginCatalogEntry,
  type PluginCatalogView
} from '../../../../../shared/plugin-catalog'
import { Download, KeyRound, Plug, RefreshCw, RotateCw, Trash2 } from '../../../ui/icons'
import { DesktopPetRow } from './DesktopPetRow'
import { MinecraftPluginRow } from './MinecraftPluginRow'
import { Done, Entry, Group, IconAction, MainAction, StatusBadge } from './rows'
import { useConfirm } from './confirm'
import { useInstalledPlugins, VOICE_PLUGIN } from '../../../state/installed-plugins'
import { useVoiceSetup, VoiceQuickSetup } from './VoiceSection'
import { useStore } from '../../../state/store'
import { requestSettingReveal } from '../search/search-model'
import { SettingsAlert } from '../coss/kit'
import { CUSTOM_ROW_SETTING_PREFIX } from '../models/CustomEndpointSettings'

type ProxyService = 'missing' | 'no-key' | 'ready'

async function proxyService(): Promise<ProxyService> {
  const item = (await window.yan.customProviders().catch(() => [])).find((provider) => provider.id === COMMANDCODE_PROXY_PROVIDER)
  return !item ? 'missing' : item.hasApiKey ? 'ready' : 'no-key'
}

function openProxyService(): void {
  useStore.getState().openSettings('models')
  requestSettingReveal({ section: 'models', id: CUSTOM_ROW_SETTING_PREFIX + COMMANDCODE_PROXY_PROVIDER })
}

// 语音插件装完还差模型：就地给出「下载推荐」，不用再去本机工具页找
function VoiceAfterInstall(): ReactElement | null {
  const voice = useVoiceSetup()
  return <VoiceQuickSetup voice={voice} />
}

function BundledPluginRow({ entry }: { entry: PluginCatalogEntry }): ReactElement {
  const { t, lang } = useI18n()
  const confirm = useConfirm()
  const copy = pluginText(entry, lang)
  const [installed, setInstalledState] = useState(() => useInstalledPlugins.getState().installed[entry.id] === true)
  const setInstalled = useCallback((value: boolean) => {
    setInstalledState(value)
    useInstalledPlugins.getState().mark(entry.id, value)
  }, [entry.id])
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [service, setService] = useState<ProxyService | null>(null)
  const [justInstalled, setJustInstalled] = useState(false)
  const proxy = entry.id === COMMANDCODE_PROXY_PLUGIN
  useEffect(() => {
    let alive = true
    void window.yan.plugins.action(entry.id, 'status').then(async result => {
      if (!alive) return
      setInstalled(result.installed === true)
      if (!result.ok) setNote(result.error ?? t('pkg.failed'))
      if (proxy && result.installed) { const next = await proxyService(); if (alive) setService(next) }
    }).catch(error => { if (alive) setNote(String(error)) })
    return () => { alive = false }
  }, [entry.id, t, setInstalled, proxy])
  const run = async (action: 'install' | 'remove'): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.yan.plugins.action(entry.id, action)
      if (result.ok) setInstalled(result.installed === true)
      setJustInstalled(action === 'install' && result.ok && result.installed === true && entry.id === VOICE_PLUGIN)
      setService(proxy && result.ok && result.installed ? await proxyService() : null)
      setNote(result.ok ? copy.target ?? '' : result.error ?? t('pkg.failed'))
    } catch (error) { setNote(String(error)) }
    finally { setBusy(false) }
  }
  const choose = (action: 'install' | 'remove'): void => {
    void confirm({
      title: t(action === 'install' ? 'pet.install' : 'pet.uninstall'),
      body: copy.desc, detail: copy.target ?? '', confirmLabel: t(action === 'install' ? 'pet.install' : 'pet.uninstall'),
      extra: action === 'install' && copy.risk ? <SettingsAlert tone="warning" testId={`caps-market-${entry.id}-risk`}>{copy.risk}</SettingsAlert> : undefined,
      tone: action === 'remove' ? 'danger' : 'default', action: () => run(action)
    })
  }
  const statusLabel = installed ? t('pkg.installed') : t('ocp.statusMissing')
  const needsKey = installed && service === 'no-key'
  const serviceNote = !installed ? '' : service === 'no-key' ? t('market.ccproxyKeyMissingNote') : service === 'ready' ? t('market.ccproxyReady') : ''
  return <Entry name={`${copy.name ?? entry.name}${entry.version ? ` · ${entry.version}` : ''}`} href={entry.url}
    badge={<>
      <StatusBadge tone={installed ? 'ok' : 'neutral'}>{statusLabel}</StatusBadge>
      {needsKey ? <StatusBadge tone="warn">{t('market.ccproxyKeyMissing')}</StatusBadge> : null}
    </>}
    meta={[serviceNote || note || copy.desc]} metaTitle={[copy.desc, copy.risk, copy.target, copy.hint, serviceNote || note].filter(Boolean).join('\n')} testId={`caps-market-${entry.id}`}
    actions={<>
      {installed ? <IconAction label={t('pet.reinstall')} icon={RotateCw} busy={busy} disabled={busy} onClick={() => choose('install')} /> : null}
      {installed ? <IconAction label={t('pet.uninstall')} icon={Trash2} danger disabled={busy} onClick={() => choose('remove')} /> : null}
      {needsKey ? <MainAction icon={KeyRound} disabled={busy} testId="caps-market-ccproxy-fill-key" onClick={openProxyService}>{t('market.ccproxyFillKey')}</MainAction> : null}
      {!installed ? <MainAction icon={Download} loading={busy} onClick={() => choose('install')}>{t('pet.install')}</MainAction> : null}
    </>}>
    {justInstalled && installed ? <VoiceAfterInstall /> : null}
  </Entry>
}

function catalogDate(timestamp: number | null, lang: string): string {
  if (!timestamp) return ''
  return new Date(timestamp).toLocaleString(lang === 'en-US' ? 'en-US' : 'zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...hourCycleOption()
  })
}

export function InkstonePluginGroup(): ReactElement {
  const { t, lang } = useI18n()
  const [catalog, setCatalog] = useState<PluginCatalogView>(BUILTIN_PLUGIN_CATALOG)
  const [refreshing, setRefreshing] = useState(false)
  const [exporting, setExporting] = useState('')
  const [note, setNote] = useState('')
  const alive = useRef(true)

  const load = useCallback(async (refresh: boolean): Promise<void> => {
    if (refresh) setRefreshing(true)
    try {
      const next = await window.yan.packages.catalog(refresh)
      if (alive.current) setCatalog(next)
    } catch {
    } finally {
      if (alive.current) setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    void load(false)
    return () => {
      alive.current = false
    }
  }, [load])

  const run = async (entry: PluginCatalogEntry): Promise<void> => {
    if (entry.kind !== 'export' && entry.kind !== 'mcp') return
    setExporting(entry.id)
    setNote('')
    try {
      const result = entry.kind === 'mcp' ? await window.yan.packages.addMcp(entry.id) : await window.yan.packages.exportPlugin(entry.id)
      const done = entry.kind === 'mcp' ? (result.existed ? 'market.mcpExisted' : 'market.mcpAdded') : 'market.exported'
      if (!result.cancelled) setNote(result.ok ? t(done, { path: result.path ?? '' }) : (result.error ?? t('pkg.failed')))
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : t('pkg.failed'))
    } finally {
      setExporting('')
    }
  }

  const sourceLabel =
    catalog.source === 'remote'
      ? t('market.catalogRemote', { time: catalogDate(catalog.fetchedAt, lang) })
      : catalog.source === 'cache'
        ? t('market.catalogCache', { time: catalogDate(catalog.fetchedAt, lang) })
        : t('market.catalogBuiltin')

  return (
    <Group
      title={t('market.ours')}
      desc={t('market.oursDesc')}
      settingId="caps-market-inkstone"
      actions={
        <IconAction label={`${t('market.catalogRefresh')} · ${sourceLabel}`} icon={RefreshCw} busy={refreshing} disabled={refreshing} onClick={() => void load(true)} testId="caps-market-catalog-refresh" />
      }
    >
      <div className="flex flex-col divide-y divide-border" data-testid="caps-market-inkstone">
        {catalog.plugins.map((entry) => {
          const copy = pluginText(entry, lang)
          if (entry.id === 'desktop-pet' && (entry.kind === 'pet' || entry.kind === 'bundled')) return <DesktopPetRow key={entry.id} entry={entry} copy={copy} />
          if (entry.kind === 'bundled') return <BundledPluginRow key={entry.id} entry={entry} />
          if (entry.id === 'inkstone-minecraft') return <MinecraftPluginRow key={entry.id} entry={entry} copy={copy} />
          return (
            <Entry
              key={entry.id}
              testId="caps-market-plugin"
              name={`${copy.name ?? entry.name}${entry.version ? ` · ${entry.version}` : ''}`}
              href={entry.url}
              hrefTestId="caps-market-source"
              meta={[copy.desc]}
              metaTitle={[copy.desc, copy.target, copy.hint].filter(Boolean).join('\n')}
              actions={
                <>
                  {entry.kind === 'export' || entry.kind === 'mcp' ? (
                    <MainAction
                      icon={entry.kind === 'mcp' ? Plug : Download}
                      loading={exporting === entry.id}
                      onClick={() => void run(entry)}
                      testId={entry.kind === 'mcp' ? `caps-market-${entry.id}-mcp` : 'caps-market-download'}
                    >
                      {t(entry.kind === 'mcp' ? 'market.addMcp' : 'market.download')}
                    </MainAction>
                  ) : null}
                </>
              }
            />
          )
        })}
      </div>
      {note ? (
        <div className="px-4 py-2.5">
          <Done testId="caps-market-note">{note}</Done>
        </div>
      ) : null}
    </Group>
  )
}
