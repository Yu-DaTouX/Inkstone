import { joinList } from '../../../../../shared/ui-lang'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { Brain, ChevronRight, CircleCheck, CircleX, Gauge, KeyRound, Pencil, Plus, RefreshCw, Search, Trash2 } from '../../../ui/icons'
import type {
  CustomProviderInput,
  CustomProviderTestResult,
  CustomProviderView,
  LocalModelServer,
  ModelsShrink
} from '../../../../../shared/ipc'
import { CUSTOM_API_CHOICES, type CustomProviderModel } from '../../../../../shared/custom-provider'
import { useT } from '../../../i18n'
import { refreshModelsAfterRestart } from '../../../state/refresh-models'
import { mergeDiscoveredModels } from './models-model'
import { getSettingReveal, subscribeSettingReveal } from '../search/search-model'
import { SettingsConfirm } from '../coss/dialogs'
import { Spinner } from '../../../ui-coss/spinner'
import { Badge, Button, Input, SettingsAlert, SettingsCard, SettingsEmpty, SettingsFold, SettingsInlineAlert, SettingsLine, SettingsSelect, SettingsSwitch, type ChoiceOption } from '../coss/kit'

function apiLabel(id: string): string {
  return CUSTOM_API_CHOICES.find((choice) => choice.id === id)?.label
    ?? CUSTOM_API_CHOICES.find((choice) => choice.id.startsWith(`${id}-`))?.label
    ?? id
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const CUSTOM_ROW_SETTING_PREFIX = 'models-custom-row-'
const MODELS_FOLD_AFTER = 3
let handledRevealRevision = 0

export function CustomEndpointSettings(): ReactElement {
  const t = useT()
  const [list, setList] = useState<CustomProviderView[] | null>(null)
  const [draft, setDraft] = useState<CustomProviderInput | null>(null)
  const [busy, setBusy] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const [locals, setLocals] = useState<LocalModelServer[] | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'fail'; text: string } | null>(null)
  const [pendingRemove, setPendingRemove] = useState<CustomProviderView | null>(null)
  const [pendingShrink, setPendingShrink] = useState<ModelsShrink[] | null>(null)
  const [testId, setTestId] = useState<string | null>(null)
  const [testing, setTesting] = useState('')
  const [syncing, setSyncing] = useState('')
  const [testResult, setTestResult] = useState<{ id: string; result: CustomProviderTestResult } | null>(null)
  const [modelsOpen, setModelsOpen] = useState(false)
  const reveal = useSyncExternalStore(subscribeSettingReveal, getSettingReveal, getSettingReveal)
  const alive = useRef(true)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const draftEpoch = useRef(0)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const reload = useCallback(async (): Promise<void> => {
    try {
      const next = await window.yan.customProviders()
      if (alive.current) setList(next)
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const blank = (): CustomProviderInput => ({
    id: 'yan-',
    api: 'openai-completions',
    baseUrl: '',
    models: [{ id: '' }]
  })

  const beginDraft = (next: CustomProviderInput): void => {
    draftEpoch.current += 1
    setDraft(next)
    setModelsOpen(next.models.length <= MODELS_FOLD_AFTER)
    setMsg(null)
    setTestId(null)
  }

  const editProvider = (item: CustomProviderView): void =>
    beginDraft({
      id: item.id,
      api: item.api || 'openai-completions',
      baseUrl: item.baseUrl,
      models: item.models.length ? item.models : [{ id: '' }]
    })

  useEffect(() => {
    if (!reveal || !list || reveal.revision <= handledRevealRevision || !reveal.id.startsWith(CUSTOM_ROW_SETTING_PREFIX)) return
    handledRevealRevision = reveal.revision
    const item = list.find((entry) => CUSTOM_ROW_SETTING_PREFIX + entry.id === reveal.id)
    if (!item || item.hasApiKey) return
    editProvider(item)
    window.setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>('[data-testid="ms-custom-form"] input[type="password"]')
      input?.scrollIntoView({ block: 'center' })
      input?.focus({ preventScroll: true })
    }, 600)
  })

  const cancelDraft = (): void => {
    draftEpoch.current += 1
    setDraft(null)
    setMsg(null)
  }

  const patchModel = (index: number, patch: Partial<CustomProviderModel>): void => {
    setDraft((current) =>
      current ? { ...current, models: current.models.map((m, i) => (i === index ? { ...m, ...patch } : m)) } : current
    )
  }

  const save = async (confirmShrink = false): Promise<void> => {
    if (!draft) return
    setBusy(true)
    setMsg(null)
    setPendingShrink(null)
    try {
      const result = await window.yan.saveCustomProvider({
        ...draft,
        ...(draft.apiKey && draft.apiKey.trim() ? {} : { apiKey: undefined }),
        ...(confirmShrink ? { confirmShrink: true } : {})
      })
      if (!alive.current) return
      if (!result.ok && result.shrink?.length) {
        setPendingShrink(result.shrink)
        return
      }
      if (!result.ok) {
        setMsg({ kind: 'fail', text: (result.errors ?? []).join('；') })
        return
      }
      setList(result.providers ?? [])
      draftEpoch.current += 1
      setDraft(null)
      setMsg({ kind: 'ok', text: t('customApi.saved') })
      refreshModelsAfterRestart()
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const remove = async (item: CustomProviderView): Promise<void> => {
    setBusy(true)
    setMsg(null)
    try {
      const result = await window.yan.removeCustomProvider(item.id)
      if (!alive.current) return
      if (!result.ok) {
        setMsg({ kind: 'fail', text: (result.errors ?? []).join('；') })
        return
      }
      setList(result.providers ?? [])
      if (draft?.id === item.id) cancelDraft()
      setMsg({ kind: 'ok', text: t('customApi.removed') })
      refreshModelsAfterRestart()
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy(false)
      setPendingRemove(null)
    }
  }

  const fetchModels = async (): Promise<void> => {
    if (!draft) return
    const epoch = draftEpoch.current
    const asked = draft
    setFetching(true)
    setMsg(null)
    try {
      const found = await window.yan.discoverCustomModels(draft)
      const now = draftRef.current
      if (!alive.current || epoch !== draftEpoch.current || !now || now.id !== asked.id || now.baseUrl !== asked.baseUrl || now.api !== asked.api) return
      if (!found.ok) {
        setMsg({ kind: 'fail', text: found.message })
        return
      }
      const entries: CustomProviderModel[] = found.entries ?? found.models.map((id) => ({ id }))
      setDraft((current) =>
        current
          ? {
              ...current,
              models: mergeDiscoveredModels(current.models, entries, (model, entry) => ({
                ...entry,
                ...model,
                api: model.api ?? entry.api,
                baseUrl: model.baseUrl ?? entry.baseUrl,
                reasoning: model.reasoning === true || entry.reasoning === true || undefined,
                thinkingLevelMap: model.thinkingLevelMap ?? entry.thinkingLevelMap,
                cost: model.cost ?? entry.cost
              }))
            }
          : current
      )
      setMsg({ kind: 'ok', text: found.message })
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setFetching(false)
    }
  }

  const detectLocal = async (): Promise<void> => {
    setDetecting(true)
    setMsg(null)
    try {
      const found = await window.yan.detectLocalModels()
      if (alive.current) setLocals(found)
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setDetecting(false)
    }
  }

  const fillFromLocal = async (server: LocalModelServer): Promise<void> => {
    const next: CustomProviderInput = {
      id: server.suggestedId ?? 'yan-local',
      api: 'openai-completions',
      baseUrl: server.baseUrl,
      models: []
    }
    setFetching(true)
    setMsg(null)
    try {
      const found = await window.yan.discoverCustomModels(next)
      if (!found.ok) throw new Error(found.message)
      const entries: CustomProviderModel[] = found.entries ?? found.models.map((id) => ({ id }))
      beginDraft({ ...next, models: entries.length ? entries : [{ id: '' }] })
    } catch (error) {
      setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setFetching(false)
    }
  }

  const syncModels = async (item: CustomProviderView): Promise<void> => {
    setSyncing(item.id)
    setMsg(null)
    try {
      const result = await window.yan.syncCustomProviderModels(item.id)
      if (!alive.current) return
      setMsg({
        kind: result.ok ? 'ok' : 'fail',
        text: result.ok
          ? result.added.length ? t('customApi.syncAdded', { id: item.id, n: result.added.length }) : t('customApi.syncNone', { id: item.id })
          : result.message
      })
      if (result.ok && result.added.length) {
        await reload()
        refreshModelsAfterRestart()
      }
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setSyncing('')
    }
  }

  const runTest = async (item: CustomProviderView, mode: 'endpoint' | 'billable'): Promise<void> => {
    setTesting(`${item.id}:${mode}`)
    setTestResult(null)
    try {
      const result = await window.yan.testCustomProvider(item.id, mode, item.models[0]?.id ?? '')
      if (alive.current) setTestResult({ id: item.id, result })
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setTesting('')
    }
  }

  const foldSummary = list?.length ? joinList(list.map((item) => (item.hasApiKey ? item.id : t('customApi.foldKeyMissing', { id: item.id })))) : undefined
  const apiOptions: ChoiceOption<string>[] = CUSTOM_API_CHOICES.map((choice) => ({ value: choice.id, label: choice.label }))
  const shownModels = modelsOpen || (draft?.models.length ?? 0) <= MODELS_FOLD_AFTER ? draft?.models ?? [] : []

  return (
    <SettingsFold label={t('customApi.title')} summary={foldSummary} settingId="models-custom" testId="ms-custom-toggle">
      {draft ? (
        <SettingsCard testId="ms-custom-form">
          <SettingsLine label={t('customApi.id')} fill control={<Input size="sm" aria-label={t('customApi.id')} value={draft.id} disabled={busy} onValueChange={(value) => setDraft({ ...draft, id: value })} />} />
          <SettingsLine label={t('customApi.protocol')} fill control={<SettingsSelect label={t('customApi.protocol')} value={draft.api} options={apiOptions} disabled={busy} onChange={(value) => setDraft({ ...draft, api: value })} />} />
          <SettingsLine
            label={t('customApi.baseUrl')}
            fill
            control={<Input size="sm" aria-label={t('customApi.baseUrl')} placeholder="https://api.example.com/v1" value={draft.baseUrl} disabled={busy} onValueChange={(value) => setDraft({ ...draft, baseUrl: value })} />}
          />
          <SettingsLine
            label={t('customApi.apiKey')}
            fill
            control={
              <Input
                size="sm"
                type="password"
                autoComplete="off"
                aria-label={t('customApi.apiKey')}
                placeholder={t('customApi.apiKeyPlaceholder')}
                value={draft.apiKey ?? ''}
                disabled={busy}
                onValueChange={(value) => setDraft({ ...draft, apiKey: value })}
              />
            }
          />
          <SettingsLine
            label={t('customApi.models')}
            description={t('customApi.modelsHint')}
            control={
              <>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  aria-label={t('customApi.addModel')}
                  title={t('customApi.addModel')}
                  onClick={() => {
                    setDraft({ ...draft, models: [...draft.models, { id: '' }] })
                    setModelsOpen(true)
                  }}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                </Button>
                <Button variant="outline" size="sm" disabled={fetching || busy} data-testid="ms-custom-fetch-models" onClick={() => void fetchModels()}>
                  <RefreshCw className={fetching ? 'size-3.5 animate-spin motion-reduce:animate-none' : 'size-3.5'} aria-hidden="true" />
                  {fetching ? t('customApi.fetching') : t('customApi.fetchModels')}
                </Button>
              </>
            }
            body={
              draft.models.length > MODELS_FOLD_AFTER || shownModels.length ? (
                <>
                  {draft.models.length > MODELS_FOLD_AFTER ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="-ms-2 self-start text-muted-foreground"
                      aria-expanded={modelsOpen}
                      data-testid="ms-custom-models-toggle"
                      onClick={() => setModelsOpen((open) => !open)}
                    >
                      <ChevronRight className={modelsOpen ? 'size-3.5 rotate-90 transition-transform motion-reduce:transition-none' : 'size-3.5 transition-transform motion-reduce:transition-none'} aria-hidden="true" />
                      {modelsOpen ? t('customApi.hideModels') : t('customApi.showModels', { n: draft.models.length })}
                    </Button>
                  ) : null}
                  {shownModels.map((model, index) => (
                    <div className="ms-custom-model grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_120px_auto] items-center gap-2" key={index}>
                      <Input size="sm" aria-label={t('customApi.modelId')} placeholder={t('customApi.modelId')} value={model.id} disabled={busy} onValueChange={(value) => patchModel(index, { id: value })} />
                      <Input size="sm" aria-label={t('customApi.modelName')} placeholder={t('customApi.modelName')} value={model.name ?? ''} disabled={busy} onValueChange={(value) => patchModel(index, { name: value })} />
                      <Input
                        size="sm"
                        type="number"
                        aria-label={t('customApi.contextWindow')}
                        placeholder={t('customApi.contextWindow')}
                        title={t('customApi.contextWindow')}
                        value={model.contextWindow ? String(model.contextWindow) : ''}
                        disabled={busy}
                        onValueChange={(value) => patchModel(index, { contextWindow: Number(value) || undefined })}
                      />
                      <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
                        <Brain className="size-3.5" aria-hidden="true" />
                        <SettingsSwitch label={t('customApi.reasoning')} checked={model.reasoning === true} disabled={busy} onChange={(value) => patchModel(index, { reasoning: value })} />
                      </span>
                    </div>
                  ))}
                </>
              ) : undefined
            }
          />
          <div className="flex items-center justify-end gap-2 px-4 py-3">
            <Button variant="ghost" size="sm" disabled={busy} data-esc-cancel="" onClick={cancelDraft}>
              {t('customApi.cancel')}
            </Button>
            <Button size="sm" disabled={busy} data-testid="ms-custom-save" onClick={() => void save()}>
              {t('customApi.save')}
            </Button>
          </div>
        </SettingsCard>
      ) : (
        <SettingsCard
          description={t('customApi.desc')}
          testId="ms-custom"
          actions={
            <>
              <Button variant="ghost" size="sm" disabled={detecting} data-testid="ms-custom-detect" data-setting-id="models-custom-detect" onClick={() => void detectLocal()}>
                <Search className="size-3.5" aria-hidden="true" />
                {detecting ? t('customApi.detecting') : t('customApi.detectLocal')}
              </Button>
              <Button variant="outline" size="sm" data-testid="ms-custom-add" onClick={() => beginDraft(blank())}>
                <Plus className="size-3.5" aria-hidden="true" />
                {t('customApi.add')}
              </Button>
            </>
          }
        >
          {list === null ? <div className="px-4 py-3"><SettingsEmpty>{t('customApi.loading')}</SettingsEmpty></div> : null}
          {list?.length === 0 ? <div className="px-4 py-3"><SettingsEmpty>{t('customApi.empty')}</SettingsEmpty></div> : null}
          {list?.map((item) => (
            <SettingsLine
              key={item.id}
              testId={`ms-custom-row-${item.id}`}
              settingId={CUSTOM_ROW_SETTING_PREFIX + item.id}
              label={
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="min-w-0 max-w-full truncate" title={item.id}>{item.id}</span>
                  <Badge variant="outline" size="sm">{apiLabel(item.api)}</Badge>
                </span>
              }
              description={
                <>
                  <span className="block truncate" title={item.baseUrl}>
                    {item.baseUrl} · {t('customApi.modelCount', { n: item.models.length })}
                  </span>
                  {item.hasApiKey ? null : <SettingsInlineAlert testId={`ms-custom-key-missing-${item.id}`}>{t('customApi.keyMissingHint')}</SettingsInlineAlert>}
                </>
              }
              control={
                <>
                  <Button
                    variant={item.hasApiKey ? 'ghost' : 'outline'}
                    size={item.hasApiKey ? 'icon-sm' : 'sm'}
                    aria-label={t('customApi.edit')}
                    title={t('customApi.edit')}
                    data-testid={`ms-custom-edit-${item.id}`}
                    disabled={busy}
                    onClick={() => editProvider(item)}
                  >
                    {item.hasApiKey ? <Pencil className="size-3.5" aria-hidden="true" /> : <><KeyRound className="size-3.5" aria-hidden="true" />{t('customApi.edit')}</>}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={syncing === item.id ? t('customApi.syncing') : t('customApi.sync')}
                    title={syncing === item.id ? t('customApi.syncing') : t('customApi.sync')}
                    disabled={busy || !!syncing || !item.baseUrl}
                    data-testid={`ms-custom-sync-${item.id}`}
                    onClick={() => void syncModels(item)}
                  >
                    <RefreshCw className={syncing === item.id ? 'size-3.5 animate-spin motion-reduce:animate-none' : 'size-3.5'} aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('customApi.test')}
                    title={t('customApi.test')}
                    aria-expanded={testId === item.id}
                    data-testid={`ms-custom-test-${item.id}`}
                    onClick={() => {
                      setTestResult(null)
                      setTestId(testId === item.id ? null : item.id)
                    }}
                  >
                    <Gauge className="size-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('customApi.remove')}
                    title={t('customApi.remove')}
                    disabled={busy}
                    data-testid={`ms-custom-remove-${item.id}`}
                    onClick={() => setPendingRemove(item)}
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </Button>
                </>
              }
              subOpen={testId === item.id}
              sub={
                <div className="flex flex-col gap-2" data-testid={`ms-custom-test-panel-${item.id}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="sm" disabled={!!testing} data-testid={`ms-custom-test-endpoint-${item.id}`} onClick={() => void runTest(item, 'endpoint')}>
                      {testing === `${item.id}:endpoint` ? <Spinner className="size-3.5 motion-reduce:animate-none" aria-hidden="true" /> : null}
                      {t('customApi.testEndpoint')}
                    </Button>
                    <Button variant="outline" size="sm" disabled={!!testing} data-testid={`ms-custom-test-billable-${item.id}`} onClick={() => void runTest(item, 'billable')}>
                      {testing === `${item.id}:billable` ? <Spinner className="size-3.5 motion-reduce:animate-none" aria-hidden="true" /> : null}
                      {t('customApi.testBillable')}
                    </Button>
                  </div>
                  <span className="text-muted-foreground text-xs">{t('customApi.testCost')}</span>
                  {testResult?.id === item.id ? (
                    <span
                      className={testResult.result.ok ? 'flex items-center gap-1.5 text-success-foreground text-xs' : 'flex items-center gap-1.5 text-destructive-foreground text-xs'}
                      data-testid={`ms-custom-test-result-${item.id}`}
                    >
                      {testResult.result.ok ? <CircleCheck className="size-3.5" aria-hidden="true" /> : <CircleX className="size-3.5" aria-hidden="true" />}
                      {testResult.result.message} · {testResult.result.ms}ms
                      {testResult.result.text ? ` · ${testResult.result.text.slice(0, 60)}` : ''}
                    </span>
                  ) : null}
                </div>
              }
            />
          ))}
        </SettingsCard>
      )}

      {!draft && locals ? (
        <SettingsCard title={t('customApi.localTitle')} testId="ms-custom-locals">
          {locals.length ? (
            locals.map((server) => (
              <SettingsLine
                key={`${server.kind}:${server.baseUrl}`}
                label={
                  <span className="flex items-center gap-2">
                    <span className={server.running ? 'size-1.5 rounded-full bg-success' : 'size-1.5 rounded-full bg-input'} aria-hidden="true" />
                    {server.name}
                    {server.purpose === 'image' ? <Badge variant="outline" size="sm">{t('customApi.localImage')}</Badge> : null}
                  </span>
                }
                description={[
                  server.running ? server.baseUrl : server.installDir ?? server.baseUrl,
                  server.running || server.models.length ? t('customApi.localModels', { n: server.models.length }) : '',
                  server.running ? '' : t('customApi.localStopped')
                ].filter(Boolean).join(' · ')}
                control={
                  server.purpose === 'chat' && server.running ? (
                    <Button variant="outline" size="sm" disabled={fetching || busy} data-testid={`ms-custom-local-use-${server.kind}`} onClick={() => void fillFromLocal(server)}>
                      {t('customApi.localUse')}
                    </Button>
                  ) : undefined
                }
              />
            ))
          ) : (
            <div className="px-4 py-3" data-testid="ms-custom-local-none">
              <SettingsEmpty>{t('customApi.localNone')}</SettingsEmpty>
            </div>
          )}
        </SettingsCard>
      ) : null}

      {msg ? (
        <SettingsAlert tone={msg.kind === 'ok' ? 'success' : 'error'} testId="ms-custom-msg">
          {msg.text}
        </SettingsAlert>
      ) : null}

      {pendingRemove ? (
        <SettingsConfirm
          isOpen
          onOpenChange={(open) => {
            if (!open) setPendingRemove(null)
          }}
          title={t('customApi.remove')}
          description={`${t('customApi.removeConfirm')} ${pendingRemove.id}`}
          tone="danger"
          cancelLabel={t('ui.cancel')}
          confirmLabel={t('customApi.remove')}
          confirmTestId="ms-custom-remove-confirm"
          isConfirmDisabled={busy}
          closeOnConfirm={false}
          onConfirm={() => void remove(pendingRemove)}
        />
      ) : null}

      {pendingShrink ? (
        <SettingsConfirm
          isOpen
          onOpenChange={(open) => {
            if (!open) setPendingShrink(null)
          }}
          title={t('customApi.shrinkTitle')}
          tone="danger"
          cancelLabel={t('ui.cancel')}
          confirmLabel={t('customApi.shrinkSave')}
          confirmTestId="ms-custom-shrink-confirm"
          isConfirmDisabled={busy}
          closeOnConfirm={false}
          onConfirm={() => void save(true)}
        >
          {pendingShrink.map((item) => (
            <p key={item.provider} className="m-0 text-sm">
              {t('customApi.shrinkConfirm', { provider: item.provider, before: item.before, after: item.after })}
            </p>
          ))}
        </SettingsConfirm>
      ) : null}
    </SettingsFold>
  )
}
