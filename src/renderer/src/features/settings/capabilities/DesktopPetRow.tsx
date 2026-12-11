import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import type { MessageKey } from '../../../i18n'
import { DESKTOP_PET_VERSION, type DesktopPetResult, type DesktopPetStatus } from '../../../../../../integrations/desktop-pet/contract.mjs'
import type { PluginCatalogEntry, PluginCatalogText } from '../../../../../shared/plugin-catalog'
import type { ModelInfo } from '../../../../../shared/ipc'
import { Download, Play, RotateCw, ScrollText, Square, Trash2 } from '../../../ui/icons'
import { SettingsSelect, SettingsSubLine, SettingsSwitch } from '../coss/kit'
import { useConfirm } from './confirm'
import { Done, Entry, IconAction, MainAction, Raw, StatusBadge, Warn } from './rows'

type RunKind = 'install' | 'start' | 'stop' | 'uninstall' | 'autoStart' | 'model'

const MODEL_OFF = '__off__'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function edgeMeta(edges: DesktopPetStatus['edges'], t: ReturnType<typeof useT>): string | null {
  if (edges.state === 'running') return t('pet.edgesRunning', { done: edges.done, total: edges.total })
  if (edges.state === 'done') return t('pet.edgesDone', { n: edges.total })
  if (edges.state === 'skipped') return t('pet.edgesNoFfmpeg')
  return null
}

let lastPetStatus: DesktopPetStatus | null = null
let lastPetModels: ModelInfo[] = []

export function DesktopPetRow({ entry, copy }: { entry: PluginCatalogEntry; copy: PluginCatalogText }): ReactElement {
  const t = useT()
  const confirm = useConfirm()
  const [status, setStatus] = useState<DesktopPetStatus | null>(lastPetStatus)
  const [models, setModels] = useState<ModelInfo[]>(lastPetModels)
  const [busy, setBusy] = useState<RunKind | ''>('')
  const [note, setNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [showLog, setShowLog] = useState(false)
  const alive = useRef(true)

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await window.yan.plugins.action('desktop-pet', 'status')
      if (!next.ok) throw new Error(next.error)
      lastPetStatus = (next.status as DesktopPetStatus | undefined) ?? null
      if (alive.current) setStatus(lastPetStatus)
    } catch (error) {
      if (alive.current) setNote({ kind: 'err', text: errorText(error) })
    }
  }, [])

  useEffect(() => {
    alive.current = true
    void load()
    void window.yan
      .listModels()
      .then((list) => {
        lastPetModels = list
        if (alive.current) setModels(list)
      })
      .catch(() => undefined)
    return () => {
      alive.current = false
    }
  }, [load])

  const edgesRunning = status?.edges.state === 'running'
  useEffect(() => {
    if (!edgesRunning) return
    const timer = window.setInterval(() => void load(), 2000)
    return () => window.clearInterval(timer)
  }, [edgesRunning, load])

  const run = async (kind: RunKind, action: () => Promise<DesktopPetResult>, okKey: MessageKey): Promise<void> => {
    setBusy(kind)
    setNote(null)
    try {
      const result = await action()
      if (!alive.current) return
      if (kind === 'uninstall' && result.ok) setStatus(null)
      else if (result.status) setStatus(result.status)
      setNote(result.ok ? { kind: 'ok', text: t(okKey) } : { kind: 'err', text: result.error ?? t('pkg.failed') })
    } catch (error) {
      if (alive.current) setNote({ kind: 'err', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const install = async (): Promise<void> => {
    await confirm({
      title: t('pet.install'),
      body: copy.target ?? copy.desc,
      detail: status?.installDir
        ? t('pet.installConfirm', { dir: status.installDir })
        : t('pet.installConfirmPending'),
      confirmLabel: t('pet.install'),
      tone: 'default',
      action: () => run('install', () => window.yan.plugins.action(entry.id, 'install') as Promise<DesktopPetResult>, 'pet.installedOk')
    })
  }

  const uninstall = async (): Promise<void> => {
    await confirm({
      title: t('pet.uninstall'),
      body: t('pet.uninstallConfirm'),
      detail: status?.installDir ?? '',
      confirmLabel: t('pet.uninstall'),
      tone: 'danger',
      action: () => run('uninstall', () => window.yan.plugins.action(entry.id, 'remove') as Promise<DesktopPetResult>, 'pet.uninstalledOk')
    })
  }

  const installed = status?.installed === true
  const running = status?.running === true
  const label = running ? t('ocp.statusRunning') : installed ? t('ocp.statusStopped') : t('ocp.statusMissing')
  const selectedModel = status?.model ?? MODEL_OFF
  const modelKnown = selectedModel === MODEL_OFF || models.some((model) => `${model.provider}/${model.id}` === selectedModel)

  const metaParts = [copy.desc, installed && status ? edgeMeta(status.edges, t) : null]
  const metaTitle = [copy.desc, copy.hint, copy.target, installed ? t('pet.firstRun') : null].filter(Boolean).join('\n')

  const modelOptions = [
    { value: MODEL_OFF, label: t('pet.modelOff') },
    ...models.map((model) => ({ value: `${model.provider}/${model.id}`, label: `${model.name || model.id} · ${model.provider}` }))
  ]

  return (
    <Entry
      testId="caps-market-desktop-pet"
      name={`${copy.name ?? entry.name} · ${status?.version || DESKTOP_PET_VERSION}`}
      href={entry.url}
      hrefTestId="caps-pet-source"
      badge={<StatusBadge tone={running ? 'ok' : 'neutral'}>{label}</StatusBadge>}
      meta={metaParts}
      metaTitle={metaTitle}
      actions={
        <>
          {installed && status?.log.length ? (
            <IconAction label={showLog ? t('ocp.hideLog') : t('ocp.showLog')} icon={ScrollText} pressed={showLog} onClick={() => setShowLog((value) => !value)} testId="caps-pet-log-toggle" />
          ) : null}
          {installed ? (
            <>
              <IconAction label={t('pet.reinstall')} icon={RotateCw} busy={busy === 'install'} disabled={!!busy} onClick={() => void install()} testId="caps-pet-update" />
              <IconAction label={t('pet.uninstall')} icon={Trash2} danger disabled={!!busy} onClick={() => void uninstall()} testId="caps-pet-uninstall" />
              <MainAction
                icon={running ? Square : Play}
                loading={busy === 'start' || busy === 'stop'}
                disabled={!!busy}
                onClick={() =>
                  running
                    ? void run('stop', () => window.yan.plugins.invoke(entry.id, 'stop') as Promise<DesktopPetResult>, 'pet.stoppedOk')
                    : void run('start', () => window.yan.plugins.invoke(entry.id, 'start') as Promise<DesktopPetResult>, 'pet.startedOk')
                }
                testId="caps-pet-toggle"
              >
                {running ? t('ocp.stop') : t('ocp.start')}
              </MainAction>
            </>
          ) : (
            <MainAction icon={Download} loading={busy === 'install'} disabled={!!busy} onClick={() => void install()} testId="caps-pet-install">
              {t('pet.install')}
            </MainAction>
          )}
        </>
      }
    >
      {installed && status?.edges.state === 'failed' ? <Warn>{t('pet.edgesFailed', { error: status.edges.message ?? '' })}</Warn> : null}
      {installed ? (
        <div className="ms-0.5 flex flex-col gap-3 border-border border-s-2 ps-4">
          <SettingsSubLine
            label={t('pet.model')}
            description={t('pet.modelHint')}
            fill
            control={
              <SettingsSelect
                label={t('pet.model')}
                value={modelKnown ? selectedModel : MODEL_OFF}
                options={modelOptions}
                disabled={!!busy}
                testId="caps-pet-model"
                onChange={(next) => void run('model', () => window.yan.plugins.invoke(entry.id, 'setModel', next === MODEL_OFF ? null : next) as Promise<DesktopPetResult>, 'pet.modelOk')}
              />
            }
          />
          <SettingsSubLine
            label={t('ocp.autoStart')}
            control={
              <SettingsSwitch
                label={t('ocp.autoStart')}
                checked={status?.autoStart === true}
                disabled={!!busy}
                testId="caps-pet-autostart"
                onChange={(next) => void run('autoStart', () => window.yan.plugins.invoke(entry.id, 'autoStart', next) as Promise<DesktopPetResult>, 'ocp.autoStartOk')}
              />
            }
          />
        </div>
      ) : null}
      {showLog && status?.log.length ? <Raw testId="caps-pet-log">{status.log.slice(-20).join('\n')}</Raw> : null}
      {note ? note.kind === 'err' ? <Warn>{note.text}</Warn> : <Done testId="caps-pet-note">{note.text}</Done> : null}
    </Entry>
  )
}
