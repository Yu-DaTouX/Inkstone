import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Button, SettingsCard, SettingsLine, SettingsProgress, SettingsSegmented } from '../coss/kit'
import { CloudDownload, Download, FolderOpen, RotateCcw, X } from '../../../ui/icons'
import {
  VOICE_LANGUAGES,
  type VoiceDownloadPlan,
  type VoiceInputSettings,
  type VoiceInputStatus,
  type VoiceLanguage,
  type VoiceModelTier
} from '../../../../../shared/voice-input'
import { useCapsText } from './text'
import { Entry, Group, IconAction, Item, MainAction, Meta, Note, Panel, StatusBadge, Warn } from './rows'

function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  return `${Math.round(n / 1024 ** 2)} MB`
}

type VoiceSetup = ReturnType<typeof useVoiceSetup>

export function useVoiceSetup() {
  const t = useT()
  const saved = useStore((s) => s.settings?.voiceInput)
  const [status, setStatus] = useState<VoiceInputStatus | null>(null)
  const [plan, setPlan] = useState<VoiceDownloadPlan | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  const refreshGeneration = useRef(0)
  const modelSelection = useRef(0)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      refreshGeneration.current++
    }
  }, [])

  const refresh = useCallback(async () => {
    const generation = ++refreshGeneration.current
    try {
      const next = await window.yan.voice.status()
      if (alive.current && generation === refreshGeneration.current) {
        setStatus(next)
        setError('')
      }
    } catch (cause) {
      if (alive.current && generation === refreshGeneration.current) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const downloading = status?.download?.state === 'running'
  useEffect(() => {
    if (!downloading) return undefined
    const id = window.setInterval(() => void refresh(), 1000)
    return () => window.clearInterval(id)
  }, [downloading, refresh])

  const save = async (next: VoiceInputSettings): Promise<void> => {
    if (next.model !== useStore.getState().settings?.voiceInput?.model) modelSelection.current++
    try {
      await window.yan.patchSettings({ voiceInput: next })
      const settings = await window.yan.getSettings()
      if (!alive.current) return
      useStore.setState({ settings })
      setError('')
      await refresh()
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const askPlan = async (target: VoiceDownloadPlan['target']): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await window.yan.voice.plan(target)
      if (!alive.current) return
      if (result.ok) setPlan(result.plan)
      else setError(result.error)
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const confirmDownload = async (): Promise<void> => {
    if (!plan) return
    const selection = modelSelection.current
    setBusy(true)
    try {
      const result = await window.yan.voice.download(plan.planId)
      if (!result.ok) setError(result.error ?? t('voice.downloadFailed'))
      setPlan(null)
      await refresh()
      if (result.ok && plan.target.kind === 'model') {
        let next = await window.yan.voice.status()
        while (alive.current && next?.download?.state === 'running') {
          await new Promise((resolve) => window.setTimeout(resolve, 1000))
          next = await window.yan.voice.status()
        }
        if (!alive.current) return
        if (next?.download?.state !== 'done') setError(next?.download?.error ?? t('voice.downloadFailed'))
        else if (modelSelection.current === selection) {
          await save({ ...(useStore.getState().settings?.voiceInput ?? {}), model: { kind: 'catalog', id: plan.target.id } })
        }
        await refresh()
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (alive.current) {
        setBusy(false)
        setPlan(null)
      }
    }
  }

  const pick = async (kind: 'binary' | 'model'): Promise<void> => {
    try {
      const next = await window.yan.voice.pick(kind)
      if (next) {
        if (kind === 'model') modelSelection.current++
        const settings = await window.yan.getSettings()
        if (!alive.current) return
        setStatus(next)
        useStore.setState({ settings })
      }
      if (alive.current) setError('')
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  // 一键装好：推荐模型加它需要的转写程序，先一起确认大小，再依次下载
  const quickTargets = (current: VoiceInputStatus | null): VoiceDownloadPlan['target'][] => {
    const pick = current?.candidates.find((candidate) => candidate.recommended) ?? current?.candidates[0]
    if (!current || current.ready || !pick) return []
    const engine: VoiceDownloadPlan['target'][] = pick.spec.engine === 'transcribe'
      ? (current.runtime ? [] : [{ kind: 'runtime' }])
      : (current.binary ? [] : [{ kind: 'binary' }])
    return [...engine, ...(pick.installed ? [] : [{ kind: 'model' as const, id: pick.spec.id }])]
  }
  const [bundle, setBundle] = useState<VoiceDownloadPlan[] | null>(null)
  const [installing, setInstalling] = useState(false)
  const askBundle = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const plans: VoiceDownloadPlan[] = []
      for (const target of quickTargets(status)) {
        const result = await window.yan.voice.plan(target)
        if (!result.ok) throw new Error(result.error)
        plans.push(result.plan)
      }
      if (alive.current) setBundle(plans.length ? plans : null)
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const runBundle = async (): Promise<void> => {
    const targets = (bundle ?? []).map((item) => item.target)
    setBundle(null)
    setInstalling(true)
    setError('')
    try {
      for (const target of targets) {
        // 每一项下载前重新取计划：前一项可能下很久，确认时的计划会过期
        const planned = await window.yan.voice.plan(target)
        if (!planned.ok) throw new Error(planned.error)
        const started = await window.yan.voice.download(planned.plan.planId)
        if (!started.ok) throw new Error(started.error ?? t('voice.downloadFailed'))
        let next = await window.yan.voice.status()
        while (next?.download?.state === 'running') {
          if (alive.current) setStatus(next)
          await new Promise((resolve) => window.setTimeout(resolve, 1000))
          next = await window.yan.voice.status()
        }
        if (alive.current) setStatus(next)
        if (next?.download?.state !== 'done') throw new Error(next?.download?.error ?? t('voice.downloadFailed'))
        if (target.kind === 'model') await save({ ...(useStore.getState().settings?.voiceInput ?? {}), model: { kind: 'catalog', id: target.id } })
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (alive.current) setInstalling(false)
      await refresh()
    }
  }

  return { saved, status, plan, setPlan, error, busy, downloading, refresh, save, askPlan, confirmDownload, pick, quickTargets, bundle, setBundle, installing, askBundle, runBundle }
}

export function VoiceQuickSetup({ voice }: { voice: VoiceSetup }): ReactElement | null {
  const t = useT()
  const { status, bundle, setBundle, installing, busy, downloading, askBundle, runBundle, quickTargets } = voice
  const targets = quickTargets(status)
  if (!installing && !bundle && targets.length === 0) return null
  const model = status?.candidates.find((candidate) => candidate.recommended) ?? status?.candidates[0]
  const total = bundle?.reduce((sum, item) => sum + item.bytes, 0) ?? 0
  const names = bundle?.map((item) => item.target.kind === 'model' ? item.label : t('voice.quickEngine')).join(t('voice.quickJoin'))
  return (
    <Entry
      testId="voice-quick"
      full
      name={bundle ? t('voice.confirmTitle') : t('voice.quickTitle')}
      meta={[bundle ? t('voice.quickConfirm', { items: names ?? '', size: fmtBytes(total) }) : model ? t('voice.quickMeta', { model: model.spec.name ?? model.spec.file, size: fmtBytes(model.spec.approxBytes) }) : null]}
      actions={
        bundle ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => setBundle(null)}>{t('voice.confirmNo')}</Button>
            <Button size="sm" onClick={() => void runBundle()} data-testid="voice-quick-yes">{t('voice.confirmYes')}</Button>
          </>
        ) : (
          <MainAction icon={Download} loading={busy || installing} disabled={busy || installing || downloading} onClick={() => void askBundle()} testId="voice-quick-download">
            {t('voice.quickDownload')}
          </MainAction>
        )
      }
    />
  )
}

export function VoiceStatusPanel({ voice }: { voice: VoiceSetup }): ReactElement {
  const t = useT()
  const text = useCapsText()
  const { saved, status, error, refresh, save } = voice
  const download = status?.download
  return (
    <Panel label={t('voice.title')}>
      <div data-testid="settings-voice" data-setting-id="caps-tools-voice">
        <Group title={t('voice.title')} desc={t('voice.desc')}>
          <VoiceQuickSetup voice={voice} />
          <Entry
            name={status?.model?.label ?? t('voice.status')}
            badge={<StatusBadge tone={status?.ready ? 'ok' : 'warn'} testId="voice-state">{status?.ready ? t('voice.ready') : t('voice.notReady')}</StatusBadge>}
            meta={[
              status?.backend && status.backend !== 'unknown' ? (status.backend === 'cuda' ? 'CUDA · GPU' : 'CPU') : null,
              status && !status.ready && voice.quickTargets(status).length === 0 ? text('voiceSetupHint') : null
            ]}
          />

          {download ? (
            <Entry
              testId="voice-download"
              name={download.label}
              meta={[
                download.state === 'running'
                  ? t('voice.progress', { got: fmtBytes(download.received), total: fmtBytes(download.total) })
                  : download.state === 'done'
                    ? t('voice.downloadDone')
                    : download.state === 'cancelled'
                      ? t('voice.downloadCancelled')
                      : t('voice.downloadFailedMsg', { msg: download.error ?? '' })
              ]}
              actions={download.state === 'running' ? <IconAction label={t('voice.cancelDownload')} icon={X} onClick={() => void window.yan.voice.cancel().then(refresh)} /> : null}
            >
              {download.state === 'running' ? (
                <SettingsProgress label={download.label} value={download.total ? Math.min(100, Math.round((download.received / download.total) * 100)) : null} />
              ) : null}
            </Entry>
          ) : null}

          <SettingsLine
            label={t('voice.language')}
            description={t('voice.languageDesc')}
            settingId="caps-tools-voice-language"
            fill
            control={
              <SettingsSegmented<VoiceLanguage>
                label={t('voice.language')}
                value={status?.language ?? 'auto'}
                options={VOICE_LANGUAGES.map((lang) => ({
                  value: lang,
                  label: t(`voice.lang.${lang}` as 'voice.lang.auto'),
                  testId: `voice-language-${lang}`
                }))}
                onChange={(language) => void save({ ...(saved ?? {}), language })}
              />
            }
          />
          {error ? <Item><Warn>{error}</Warn></Item> : null}
        </Group>
      </div>
    </Panel>
  )
}

export function VoiceSetupPanel({ voice }: { voice: VoiceSetup }): ReactElement {
  const t = useT()
  const text = useCapsText()
  const { saved, status, plan, setPlan, busy, downloading, save, askPlan, confirmDownload, pick } = voice
  const hw = status?.hardware
  const tierLabel = (tier: VoiceModelTier): string => t(`voice.tier.${tier}` as 'voice.tier.light')
  const planLine = plan ? t('voice.confirmLine', { label: plan.label, size: `${plan.sizeKnown ? '' : '≈'}${fmtBytes(plan.bytes)}` }) : ''
  return (
    <Panel label={text('voiceSetupTitle')}>
      <div className="flex flex-col gap-6" data-testid="settings-voice-setup">
        {plan ? (
          <SettingsCard testId="voice-confirm-card">
            <Entry
              testId="voice-confirm"
              full
              name={t('voice.confirmTitle')}
              meta={[planLine, t('voice.confirmWhere', { path: plan.destination })]}
              metaTitle={[planLine, t('voice.confirmWhere', { path: plan.destination }), plan.url].join('\n')}
              actions={
                <>
                  <Button variant="ghost" size="sm" onClick={() => setPlan(null)}>
                    {t('voice.confirmNo')}
                  </Button>
                  <Button size="sm" onClick={() => void confirmDownload()} data-testid="voice-confirm-yes">
                    {t('voice.confirmYes')}
                  </Button>
                </>
              }
            />
          </SettingsCard>
        ) : null}

        <Group title={t('voice.engine')} desc={t('voice.engineDesc')}>
          {status?.transcribeSupported ? (
            <Entry
              testId="voice-runtime"
              name={status.runtime ? t('voice.runtimeName', { version: status.runtime.version }) : t('voice.runtimeMissing')}
              meta={[status.runtime?.path ?? t('voice.runtimeDesc')]}
              metaTitle={status.runtime?.path}
              actions={
                status.runtime ? null : (
                  <IconAction label={t('voice.runtimeDownload')} icon={Download} disabled={busy || downloading} onClick={() => void askPlan({ kind: 'runtime' })} testId="voice-runtime-download" />
                )
              }
            />
          ) : null}
          <Entry
            testId="voice-binary"
            name={status?.binary ? (status.binary.source === 'custom' ? t('voice.engineCustom') : t('voice.engineManaged')) : t('voice.engineMissing')}
            meta={[status?.binary?.path]}
            metaTitle={status?.binary?.path}
            actions={
              <>
                <IconAction
                  label={status?.binary?.source === 'managed' ? t('voice.engineUpdate') : t('voice.engineDownload')}
                  icon={status?.binary?.source === 'managed' ? CloudDownload : Download}
                  disabled={busy || downloading}
                  onClick={() => void askPlan({ kind: 'binary' })}
                  testId="voice-engine-download"
                />
                <IconAction label={t('voice.pickEngine')} icon={FolderOpen} onClick={() => void pick('binary')} testId="voice-engine-pick" />
                {saved?.binaryPath ? (
                  <IconAction label={t('voice.clearEngine')} icon={RotateCcw} onClick={() => void save({ ...saved, binaryPath: undefined })} testId="voice-engine-clear" />
                ) : null}
              </>
            }
          />
        </Group>

        <div data-testid="voice-models">
          <Group
            title={t('voice.models')}
            desc={t('voice.modelsDesc')}
            actions={<IconAction label={t('voice.pickModel')} icon={FolderOpen} onClick={() => void pick('model')} testId="voice-pick-model" />}
          >
            {status?.candidates.map((candidate) => {
              const selected = status.model?.catalogId === candidate.spec.id
              const shared = candidate.spec.engine === 'transcribe'
              const missingEngine = shared ? !status.runtime : !status.binary
              return (
                <Entry
                  key={candidate.spec.id}
                  testId={`voice-model-${candidate.spec.id}`}
                  name={candidate.spec.name ?? tierLabel(candidate.spec.tier)}
                  badge={selected ? <StatusBadge tone="ok">{t('voice.inUse')}</StatusBadge> : candidate.recommended ? <StatusBadge tone="neutral">{t('voice.recommended')}</StatusBadge> : null}
                  meta={[
                    t('voice.modelLine', {
                      file: candidate.spec.file,
                      size: fmtBytes(candidate.spec.approxBytes),
                      mem: candidate.spec.approxMemoryMB
                    }),
                    shared ? t('voice.sharedModel') : null
                  ]}
                  actions={
                    candidate.installed ? (
                      selected ? null : (
                        <MainAction onClick={() => void save({ ...(saved ?? {}), model: { kind: 'catalog', id: candidate.spec.id } })}>
                          {t('voice.use')}
                        </MainAction>
                      )
                    ) : (
                      <IconAction label={t('voice.download')} icon={Download} disabled={busy || downloading} onClick={() => void askPlan({ kind: 'model', id: candidate.spec.id })} />
                    )
                  }
                >
                  {candidate.strain ? <Note tone="caution">{candidate.strain}</Note> : null}
                  {(selected || candidate.installed) && missingEngine ? <Note tone="caution">{shared ? t('voice.needRuntime') : t('voice.engineMissing')}</Note> : null}
                </Entry>
              )
            })}
            {saved?.model?.kind === 'file' ? (
              <Entry testId="voice-file-model" name={t('voice.pickModel')} badge={<StatusBadge tone="ok">{t('voice.inUse')}</StatusBadge>} meta={[saved.model.path]} metaTitle={saved.model.path} />
            ) : null}
          </Group>
        </div>

        <div className="flex flex-col gap-1 px-1">
          {hw ? (
            <Meta
              title={`${t('voice.hardware')}${t('voice.hardwareLine', {
                cpu: hw.cpuModel || '—',
                threads: hw.threads,
                free: (hw.freeMemoryMB / 1024).toFixed(1),
                total: (hw.totalMemoryMB / 1024).toFixed(1),
                load: hw.cpuLoad === null ? '—' : `${Math.round(hw.cpuLoad * 100)}%`
              })}${hw.gpu ? ` ${t('voice.gpuNote', { gpu: hw.gpu })}` : ''}`}
            >
              {t('voice.hardwareShort', {
                threads: hw.threads,
                free: (hw.freeMemoryMB / 1024).toFixed(1),
                total: (hw.totalMemoryMB / 1024).toFixed(1)
              })}
              {hw.gpu ? ` · ${t('voice.gpuNote', { gpu: hw.gpu })}` : ''}
            </Meta>
          ) : null}
          <Note>
            <span title={status?.storageDir ?? undefined}>{t('voice.privacyShort')}</span>
          </Note>
        </div>
      </div>
    </Panel>
  )
}
