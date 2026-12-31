import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { LocalLauncherInput, LocalLauncherModelView, LocalLauncherView, LocalModelInput } from '../../../../../shared/ipc'
import { useT } from '../../../i18n'
import { refreshModelsAfterRestart } from '../../../state/refresh-models'
import { SettingsConfirm } from '../coss/dialogs'
import { Brain, ChevronRight, Crosshair, FolderOpen, ImageIcon, Plus, Trash2 } from '../../../ui/icons'
import { Badge, Button, Input, SettingsAlert, SettingsCard, SettingsLine, SettingsReveal, SettingsSwitch } from '../coss/kit'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${String(Math.round(tokens / 100_000) / 10)}M`
  return `${Math.round(tokens / 1000)}K`
}

type SharedField = 'command' | 'stopCommand'

interface AddDraft {
  id: string
  name: string
  contextWindow: string
  maxTokens: string
  reasoning: boolean
  image: boolean
  command: string
}

const EMPTY_ADD: AddDraft = {
  id: '',
  name: '',
  contextWindow: '',
  maxTokens: '',
  reasoning: true,
  image: false,
  command: ''
}

const MODELS_FOLD_AFTER = 3

function hasAutoStart(item: LocalLauncherView): boolean {
  return !!item.command || item.models.some((model) => !!model.command)
}

export function LocalLaunchSettings(): ReactElement | null {
  const t = useT()
  const [list, setList] = useState<LocalLauncherView[] | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [modelCmds, setModelCmds] = useState<Record<string, string>>({})
  const [names, setNames] = useState<Record<string, string>>({})
  const [sharedOpen, setSharedOpen] = useState<Record<string, boolean>>({})
  const [modelsOpen, setModelsOpen] = useState<Record<string, boolean>>({})
  const [addingFor, setAddingFor] = useState<string | null>(null)
  const [addDraft, setAddDraft] = useState<AddDraft>(EMPTY_ADD)
  const [pendingRemove, setPendingRemove] = useState<{ item: LocalLauncherView; model: LocalLauncherModelView } | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'fail' | 'stall'; text: string } | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    window.yan.localLaunchers()
      .then((next) => {
        if (alive.current) setList(next)
      })
      .catch((error: unknown) => {
        if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
      })
    return () => {
      alive.current = false
    }
  }, [])

  if (!list?.length && !msg) return null

  const draftKey = (provider: string, field: SharedField): string => `${provider}\u0000${field}`
  const valueOf = (item: LocalLauncherView, field: SharedField): string => drafts[draftKey(item.provider, field)] ?? item[field]
  const sharedDirty = (item: LocalLauncherView): boolean =>
    valueOf(item, 'command').trim() !== item.command || valueOf(item, 'stopCommand').trim() !== item.stopCommand
  const modelKey = (provider: string, id: string): string => `${provider}\u0000model\u0000${id}`
  const nameOf = (provider: string, model: LocalLauncherModelView): string => names[modelKey(provider, model.id)] ?? model.name ?? ''
  const modelCmdOf = (provider: string, model: LocalLauncherModelView): string => modelCmds[modelKey(provider, model.id)] ?? model.command
  const modelLabel = (model: LocalLauncherModelView): string => model.name || model.id

  const setDraft = (item: LocalLauncherView, field: SharedField, value: string): void =>
    setDrafts((current) => ({ ...current, [draftKey(item.provider, field)]: value }))

  const clearDrafts = (provider: string): void =>
    setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${provider}\u0000`))))

  const clearModelCmd = (key: string): void =>
    setModelCmds(({ [key]: _, ...rest }) => rest)

  const saveShared = async (item: LocalLauncherView, patch: Partial<LocalLauncherInput> = {}): Promise<void> => {
    setBusy(`${item.provider}:save`)
    setMsg(null)
    try {
      const onlyIdle = patch.idleUnload !== undefined && patch.command === undefined && patch.stopCommand === undefined
      const input: LocalLauncherInput = onlyIdle
        ? { idleUnload: patch.idleUnload }
        : {
            command: (patch.command ?? valueOf(item, 'command')).trim(),
            stopCommand: (patch.stopCommand ?? valueOf(item, 'stopCommand')).trim(),
            idleUnload: patch.idleUnload ?? item.idleUnload
          }
      const result = await window.yan.saveLocalLauncher(item.provider, input)
      if (!alive.current) return
      setList(result.launchers)
      if (!onlyIdle) clearDrafts(item.provider)
      const updated = result.launchers.find((entry) => entry.provider === item.provider)
      if (result.warning) setMsg({ kind: 'stall', text: result.warning })
      else if (onlyIdle) setMsg({ kind: 'ok', text: t(patch.idleUnload ? 'localLaunch.idleOn' : 'localLaunch.idleOff', { provider: item.name }) })
      else if (updated && !hasAutoStart(updated)) setMsg({ kind: 'ok', text: t('localLaunch.cleared', { provider: item.name }) })
      else setMsg({ kind: 'ok', text: t('localLaunch.sharedSaved', { provider: item.name }) })
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const saveModelCommand = async (item: LocalLauncherView, model: LocalLauncherModelView, commandOverride?: string): Promise<void> => {
    const key = modelKey(item.provider, model.id)
    const command = (commandOverride ?? modelCmdOf(item.provider, model)).trim()
    setBusy(`${key}:save`)
    setMsg(null)
    try {
      const result = await window.yan.saveLocalLauncher(item.provider, { modelId: model.id, modelCommand: command })
      if (!alive.current) return
      setList(result.launchers)
      clearModelCmd(key)
      if (result.warning) setMsg({ kind: 'stall', text: result.warning })
      else setMsg({ kind: 'ok', text: t(command ? 'localLaunch.modelSaved' : 'localLaunch.modelCleared', { model: modelLabel(model) }) })
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const chooseShared = async (item: LocalLauncherView, field: SharedField): Promise<void> => {
    setBusy(`${item.provider}:pick`)
    setMsg(null)
    let path: string | null = null
    try {
      path = await window.yan.pickLocalLauncher(valueOf(item, field) || valueOf(item, 'command') || item.models.find((m) => m.command)?.command)
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
    if (path && alive.current) await saveShared(item, { [field]: path })
  }

  const chooseModelCommand = async (item: LocalLauncherView, model: LocalLauncherModelView): Promise<void> => {
    const key = modelKey(item.provider, model.id)
    setBusy(`${key}:pick`)
    setMsg(null)
    let path: string | null = null
    try {
      const near = modelCmdOf(item.provider, model) || item.models.find((m) => m.command)?.command || item.command
      path = await window.yan.pickLocalLauncher(near)
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
    if (path && alive.current) await saveModelCommand(item, model, path)
  }

  const detectShared = async (item: LocalLauncherView): Promise<void> => {
    setBusy(`${item.provider}:detect`)
    setMsg(null)
    try {
      const found = await window.yan.detectLocalLauncher(item.provider)
      if (!alive.current) return
      if (found.ok && found.command) {
        setSharedOpen((current) => ({ ...current, [item.provider]: true }))
        setDraft(item, 'command', found.command)
      }
      setMsg({ kind: found.ok ? 'ok' : 'fail', text: found.message })
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const detectForModel = async (item: LocalLauncherView, model: LocalLauncherModelView): Promise<void> => {
    const key = modelKey(item.provider, model.id)
    setBusy(`${key}:detect`)
    setMsg(null)
    try {
      const found = await window.yan.detectLocalLauncher(item.provider, model.id)
      if (!alive.current) return
      if (found.ok && found.command) {
        setModelCmds((current) => ({ ...current, [key]: found.command! }))
        const running = found.models?.map((m) => m.id) ?? []
        if (running.length && !running.includes(model.id)) {
          setMsg({ kind: 'stall', text: t('localLaunch.detectRunningOther', { running: running.join(' / '), target: model.id }) })
          return
        }
      }
      setMsg({ kind: found.ok ? 'ok' : 'fail', text: found.message })
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const detectForAdd = async (item: LocalLauncherView): Promise<void> => {
    setBusy(`${item.provider}:add-detect`)
    setMsg(null)
    try {
      const found = await window.yan.detectLocalLauncher(item.provider)
      if (!alive.current) return
      const existing = new Set(item.models.map((m) => m.id))
      const fresh = found.models?.find((m) => !existing.has(m.id))
      const picked = fresh ?? found.models?.[0]
      setAddDraft((current) => ({
        ...current,
        ...(fresh ? {
          id: fresh.id,
          name: fresh.name ?? current.name,
          contextWindow: fresh.contextWindow ? String(fresh.contextWindow) : current.contextWindow,
          reasoning: fresh.reasoning ?? current.reasoning,
          image: fresh.image ?? current.image
        } : {}),
        ...(found.ok && found.command ? { command: found.command } : {})
      }))
      if (fresh && found.ok && found.command) {
        setMsg({ kind: 'ok', text: t('localLaunch.addDetectOk', { model: fresh.id }) })
      } else if (fresh) {
        setMsg({ kind: 'stall', text: t('localLaunch.addDetectModelOnly', { model: fresh.id, detail: found.message }) })
      } else if (picked && found.ok && found.command) {
        setMsg({ kind: 'stall', text: t('localLaunch.addDetectNone') })
      } else {
        setMsg({ kind: found.ok ? 'ok' : 'fail', text: found.message })
      }
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const pickForAdd = async (item: LocalLauncherView): Promise<void> => {
    setBusy(`${item.provider}:add-pick`)
    setMsg(null)
    try {
      const near = addDraft.command || item.models.find((m) => m.command)?.command || item.command
      const path = await window.yan.pickLocalLauncher(near)
      if (path && alive.current) setAddDraft((current) => ({ ...current, command: path }))
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const openAdd = (item: LocalLauncherView): void => {
    if (addingFor === item.provider) {
      setAddingFor(null)
      return
    }
    const sample = item.models[0]
    setAddDraft({
      ...EMPTY_ADD,
      reasoning: sample?.reasoning ?? true,
      image: sample?.input?.includes('image') ?? false,
      maxTokens: sample?.maxTokens ? String(sample.maxTokens) : ''
    })
    setAddingFor(item.provider)
    setMsg(null)
  }

  const submitAdd = async (item: LocalLauncherView): Promise<void> => {
    const id = addDraft.id.trim()
    if (!id) return
    setBusy(`${item.provider}:add`)
    setMsg(null)
    try {
      const contextWindow = Number(addDraft.contextWindow)
      const maxTokens = Number(addDraft.maxTokens)
      const payload: LocalModelInput = {
        id,
        ...(addDraft.name.trim() ? { name: addDraft.name.trim() } : {}),
        ...(Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
        ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { maxTokens } : {}),
        ...(addDraft.reasoning ? { reasoning: true } : {}),
        input: addDraft.image ? ['text', 'image'] : ['text'],
        ...(addDraft.command.trim() ? { command: addDraft.command.trim() } : {})
      }
      const result = await window.yan.addLocalModel(item.provider, payload)
      if (!alive.current) return
      setList(result.launchers)
      setAddingFor(null)
      setAddDraft(EMPTY_ADD)
      setMsg(result.warning ? { kind: 'stall', text: result.warning } : { kind: 'ok', text: t('localLaunch.added', { model: addDraft.name.trim() || id }) })
      refreshModelsAfterRestart()
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const confirmRemove = async (): Promise<void> => {
    if (!pendingRemove) return
    const { item, model } = pendingRemove
    setBusy(`${modelKey(item.provider, model.id)}:remove`)
    setMsg(null)
    try {
      const next = await window.yan.removeLocalModel(item.provider, model.id)
      if (!alive.current) return
      setList(next)
      setPendingRemove(null)
      setMsg({ kind: 'ok', text: t('localLaunch.removed', { model: modelLabel(model) }) })
      refreshModelsAfterRestart()
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const rename = async (item: LocalLauncherView, model: LocalLauncherModelView): Promise<void> => {
    const key = modelKey(item.provider, model.id)
    setBusy(`${key}:rename`)
    setMsg(null)
    try {
      const name = nameOf(item.provider, model).trim()
      const next = await window.yan.renameLocalModel(item.provider, model.id, name)
      if (!alive.current) return
      setList(next)
      setNames(({ [key]: _, ...rest }) => rest)
      setMsg({ kind: 'ok', text: t('localLaunch.renamed', { model: name || model.id }) })
      refreshModelsAfterRestart()
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: errorText(error) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const pickButton = (label: string, testId: string, onClick: () => void): ReactElement => (
    <Button variant="ghost" size="icon-sm" disabled={!!busy} aria-label={label} title={t('localLaunch.pick')} data-testid={testId} onClick={onClick}>
      <FolderOpen className="size-3.5" aria-hidden="true" />
    </Button>
  )
  const detectButton = (label: string, running: boolean, testId: string, onClick: () => void): ReactElement => (
    <Button variant="ghost" size="icon-sm" disabled={!!busy} aria-label={label} title={running ? t('localLaunch.detecting') : t('localLaunch.detect')} data-testid={testId} onClick={onClick}>
      <Crosshair className={running ? 'size-3.5 animate-pulse motion-reduce:animate-none' : 'size-3.5'} aria-hidden="true" />
    </Button>
  )
  const field = (label: string, input: ReactNode, ...tools: ReactNode[]): ReactElement => (
    <label className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="flex items-center gap-1">
        <span className="min-w-0 flex-1 *:w-full">{input}</span>
        {tools}
      </span>
    </label>
  )

  if (!list?.length) return msg ? <SettingsAlert tone={msg.kind === 'ok' ? 'success' : msg.kind === 'stall' ? 'warning' : 'error'} testId="ms-local-launch-msg">{msg.text}</SettingsAlert> : null

  return (
    <SettingsCard title={t('localLaunch.title')} description={t('localLaunch.desc')} settingId="models-local-launch" testId="ms-local-launch">
      {list.map((item) => {
        const autoStart = hasAutoStart(item)
        const showSharedCmd = !!item.command || !!sharedOpen[item.provider] || drafts[draftKey(item.provider, 'command')] !== undefined
        const adding = addingFor === item.provider
        const foldable = item.models.length > MODELS_FOLD_AFTER
        const showModels = !foldable || !!modelsOpen[item.provider]
        return (
          <SettingsLine
            key={item.provider}
            testId={`ms-local-launch-row-${item.provider}`}
            label={
              <span className="flex items-center gap-2">
                <span className={autoStart ? 'size-1.5 rounded-full bg-success' : 'size-1.5 rounded-full bg-input'} aria-hidden="true" />
                {item.name}
              </span>
            }
            description={`${autoStart ? t('localLaunch.on') : t('localLaunch.off')} · ${item.baseUrl} · ${t('localLaunch.modelCount', { n: item.models.length })}`}
            control={
              <Button variant="outline" size="sm" disabled={!!busy} data-testid={`ms-local-add-model-${item.provider}`} onClick={() => openAdd(item)}>
                <Plus className="size-3.5" aria-hidden="true" />
                {t('localLaunch.addModel')}
              </Button>
            }
            body={
              <>
                {foldable ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="-ms-2 self-start text-muted-foreground"
                    aria-expanded={showModels}
                    data-testid={`ms-local-models-toggle-${item.provider}`}
                    onClick={() => setModelsOpen((current) => ({ ...current, [item.provider]: !showModels }))}
                  >
                    <ChevronRight className={showModels ? 'size-3.5 rotate-90 transition-transform motion-reduce:transition-none' : 'size-3.5 transition-transform motion-reduce:transition-none'} aria-hidden="true" />
                    {showModels ? t('customApi.hideModels') : t('customApi.showModels', { n: item.models.length })}
                  </Button>
                ) : null}

                {showModels ? item.models.map((model) => {
                  const key = modelKey(item.provider, model.id)
                  const nameVal = nameOf(item.provider, model)
                  const cmdVal = modelCmdOf(item.provider, model)
                  const cmdDirty = cmdVal.trim() !== model.command
                  return (
                    <div className="ms-local-model-card flex flex-col gap-2.5 rounded-lg border border-border p-3" key={model.id} data-testid={`ms-local-model-${model.id}`}>
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-foreground text-sm">{modelLabel(model)}</span>
                        {model.name && model.name !== model.id ? <code className="truncate font-mono text-muted-foreground text-xs">{model.id}</code> : null}
                        {model.contextWindow ? <Badge variant="outline" size="sm">{formatContext(model.contextWindow)}</Badge> : null}
                        {model.command ? (
                          <Badge variant="info" size="sm">{t('localLaunch.modelBadgeOwn')}</Badge>
                        ) : item.command ? (
                          <Badge variant="outline" size="sm">{t('localLaunch.modelBadgeDefault')}</Badge>
                        ) : null}
                        {item.models.length > 1 ? (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="ms-auto"
                            disabled={!!busy}
                            aria-label={`${t('localLaunch.removeModel')} · ${model.name || model.id}`}
                            title={t('localLaunch.removeModel')}
                            data-testid={`ms-local-model-remove-${model.id}`}
                            onClick={() => setPendingRemove({ item, model })}
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </Button>
                        ) : null}
                      </div>
                      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-end gap-3">
                        {field(
                          t('localLaunch.addName'),
                          <Input
                            size="sm"
                            aria-label={t('localLaunch.modelName', { id: model.id })}
                            placeholder={model.id}
                            value={nameVal}
                            disabled={!!busy}
                            data-testid={`ms-local-model-rename-${model.id}`}
                            onValueChange={(next) => setNames((current) => ({ ...current, [key]: next }))}
                            onBlur={() => {
                              if (nameVal.trim() !== (model.name ?? '')) void rename(item, model)
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
                            }}
                          />
                        )}
                        {field(
                          t('localLaunch.command'),
                          <Input
                            size="sm"
                            aria-label={t('localLaunch.command')}
                            placeholder={item.command ? t('localLaunch.modelCommandPlaceholderFallback') : t('localLaunch.placeholder')}
                            value={cmdVal}
                            disabled={!!busy}
                            onValueChange={(next) => setModelCmds((current) => ({ ...current, [key]: next }))}
                          />,
                          <span key="pick">{pickButton(`${t('localLaunch.pick')} · ${model.name || model.id}`, `ms-local-model-pick-${model.id}`, () => void chooseModelCommand(item, model))}</span>,
                          <span key="detect">{detectButton(`${t('localLaunch.detect')} · ${model.name || model.id}`, busy === `${key}:detect`, `ms-local-model-detect-${model.id}`, () => void detectForModel(item, model))}</span>,
                          <Button
                            key="save"
                            size="sm"
                            disabled={!!busy || !cmdDirty}
                            aria-label={`${t('localLaunch.save')} · ${model.name || model.id}`}
                            data-testid={`ms-local-model-save-${model.id}`}
                            onClick={() => void saveModelCommand(item, model)}
                          >
                            {t('localLaunch.save')}
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                }) : null}

                {adding ? (
                  <div className="flex flex-col gap-3 rounded-lg border border-border border-dashed p-3" data-testid={`ms-local-add-form-${item.provider}`}>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-foreground text-sm">{t('localLaunch.addTitle', { provider: item.name })}</span>
                      <Button variant="ghost" size="sm" className="ms-auto" disabled={!!busy} data-testid={`ms-local-add-detect-${item.provider}`} onClick={() => void detectForAdd(item)}>
                        <Crosshair className={busy === `${item.provider}:add-detect` ? 'size-3.5 animate-pulse motion-reduce:animate-none' : 'size-3.5'} aria-hidden="true" />
                        {busy === `${item.provider}:add-detect` ? t('localLaunch.detecting') : t('localLaunch.addDetect')}
                      </Button>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      {field(t('localLaunch.addId'), <Input size="sm" placeholder={t('localLaunch.addIdPlaceholder')} value={addDraft.id} disabled={!!busy} onValueChange={(value) => setAddDraft((current) => ({ ...current, id: value }))} />)}
                      {field(t('localLaunch.addName'), <Input size="sm" placeholder={t('localLaunch.addNamePlaceholder')} value={addDraft.name} disabled={!!busy} onValueChange={(value) => setAddDraft((current) => ({ ...current, name: value }))} />)}
                      {field(t('localLaunch.addContext'), <Input size="sm" type="number" placeholder="49152" value={addDraft.contextWindow} disabled={!!busy} onValueChange={(value) => setAddDraft((current) => ({ ...current, contextWindow: value }))} />)}
                      {field(t('localLaunch.addMaxTokens'), <Input size="sm" type="number" placeholder="8192" value={addDraft.maxTokens} disabled={!!busy} onValueChange={(value) => setAddDraft((current) => ({ ...current, maxTokens: value }))} />)}
                    </div>
                    <div className="flex items-center gap-5 text-foreground text-sm">
                      <span className="flex items-center gap-2">
                        <Brain className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        {t('localLaunch.addReasoning')}
                        <SettingsSwitch label={t('localLaunch.addReasoning')} checked={addDraft.reasoning} disabled={!!busy} onChange={(value) => setAddDraft((current) => ({ ...current, reasoning: value }))} />
                      </span>
                      <span className="flex items-center gap-2">
                        <ImageIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        {t('localLaunch.addImage')}
                        <SettingsSwitch label={t('localLaunch.addImage')} checked={addDraft.image} disabled={!!busy} onChange={(value) => setAddDraft((current) => ({ ...current, image: value }))} />
                      </span>
                    </div>
                    {field(
                      t('localLaunch.addCommand'),
                      <Input size="sm" placeholder={t('localLaunch.placeholder')} value={addDraft.command} disabled={!!busy} onValueChange={(value) => setAddDraft((current) => ({ ...current, command: value }))} />,
                      <span key="pick">{pickButton(`${t('localLaunch.pick')} · ${t('localLaunch.addCommand')}`, `ms-local-add-pick-${item.provider}`, () => void pickForAdd(item))}</span>
                    )}
                    <div className="flex items-center justify-end gap-2">
                      <Button variant="ghost" size="sm" disabled={!!busy} data-esc-cancel="" onClick={() => setAddingFor(null)}>
                        {t('ui.cancel')}
                      </Button>
                      <Button size="sm" disabled={!!busy || !addDraft.id.trim()} data-testid={`ms-local-add-submit-${item.provider}`} onClick={() => void submitAdd(item)}>
                        {t('localLaunch.addSubmit')}
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="flex flex-col gap-2.5 rounded-lg border border-transparent bg-muted/50 p-3">
                  <span className="font-medium text-foreground text-xs">{t('localLaunch.sharedTitle')}</span>
                  {field(
                    t('localLaunch.stopCommand'),
                    <Input size="sm" placeholder={t('localLaunch.stopPlaceholder')} value={valueOf(item, 'stopCommand')} disabled={!!busy} onValueChange={(value) => setDraft(item, 'stopCommand', value)} />,
                    <span key="pick">{pickButton(`${t('localLaunch.pick')} · ${t('localLaunch.stopCommand')}`, `ms-local-launch-pick-stop-${item.provider}`, () => void chooseShared(item, 'stopCommand'))}</span>
                  )}
                  <SettingsReveal open={showSharedCmd}>
                    {field(
                      t('localLaunch.sharedCommand'),
                      <Input size="sm" placeholder={t('localLaunch.sharedCommandPlaceholder')} value={valueOf(item, 'command')} disabled={!!busy} onValueChange={(value) => setDraft(item, 'command', value)} />,
                      <span key="pick">{pickButton(`${t('localLaunch.pick')} · ${t('localLaunch.sharedCommand')}`, `ms-local-launch-pick-${item.provider}`, () => void chooseShared(item, 'command'))}</span>,
                      <span key="detect">{detectButton(`${t('localLaunch.detect')} · ${t('localLaunch.sharedCommand')}`, busy === `${item.provider}:detect`, `ms-local-launch-detect-${item.provider}`, () => void detectShared(item))}</span>
                    )}
                  </SettingsReveal>
                  <div className="flex items-center gap-2">
                    {!item.command ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="-ms-2 text-muted-foreground"
                        aria-expanded={showSharedCmd}
                        onClick={() => setSharedOpen((current) => ({ ...current, [item.provider]: !showSharedCmd }))}
                      >
                        <ChevronRight className={showSharedCmd ? 'size-3.5 rotate-90 transition-transform motion-reduce:transition-none' : 'size-3.5 transition-transform motion-reduce:transition-none'} aria-hidden="true" />
                        {showSharedCmd ? t('localLaunch.hideSharedCommand') : t('localLaunch.showSharedCommand')}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      className="ms-auto"
                      disabled={!!busy || !sharedDirty(item)}
                      aria-label={`${t('localLaunch.save')} · ${t('localLaunch.sharedTitle')}`}
                      data-testid={`ms-local-launch-save-${item.provider}`}
                      onClick={() => void saveShared(item)}
                    >
                      {t('localLaunch.save')}
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-foreground text-sm">{t('localLaunch.idleUnload')}</span>
                    <span className="text-muted-foreground text-xs">{t(autoStart ? (item.stopCommand ? 'localLaunch.idleHintStop' : 'localLaunch.idleHintKill') : 'localLaunch.idleNeedsCommand')}</span>
                  </div>
                  <SettingsSwitch
                    label={t('localLaunch.idleUnload')}
                    checked={autoStart && item.idleUnload}
                    disabled={!!busy || !autoStart}
                    testId={`ms-local-launch-idle-${item.provider}`}
                    onChange={(value) => void saveShared(item, { idleUnload: value })}
                  />
                </div>
              </>
            }
          />
        )
      })}
      {msg ? (
        <div className="px-4 py-3">
          <SettingsAlert tone={msg.kind === 'ok' ? 'success' : msg.kind === 'stall' ? 'warning' : 'error'} testId="ms-local-launch-msg">
            {msg.text}
          </SettingsAlert>
        </div>
      ) : null}
      {pendingRemove ? (
        <SettingsConfirm
          isOpen
          onOpenChange={(open) => {
            if (!open) setPendingRemove(null)
          }}
          title={t('localLaunch.removeTitle')}
          description={t('localLaunch.removeBody')}
          tone="danger"
          cancelLabel={t('ui.cancel')}
          confirmLabel={t('localLaunch.removeModel')}
          confirmTestId="ms-local-remove-confirm"
          isConfirmDisabled={!!busy}
          closeOnConfirm={false}
          onConfirm={() => void confirmRemove()}
        >
          <p className="m-0 text-sm text-foreground [overflow-wrap:anywhere]">{modelLabel(pendingRemove.model)} ({pendingRemove.model.id})</p>
        </SettingsConfirm>
      ) : null}
    </SettingsCard>
  )
}
