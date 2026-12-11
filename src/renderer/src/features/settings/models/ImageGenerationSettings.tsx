import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { IMAGE_SERVICES, type ImageComplexity, type ImageConfigView, type ImageKeyService, type ImageModelService, type ImageProviderChoice, type ImageService } from '../../../../../shared/image-config'
import { useI18n, useT } from '../../../i18n'
import { ChevronRight, Trash2 } from '../../../ui/icons'
import { Badge, Button, Input, SettingsAlert, SettingsCard, SettingsFold, SettingsLine, SettingsSegmented, SettingsSelect, SettingsSubLine, SettingsText, type ChoiceOption } from '../coss/kit'
import { requestSettingReveal } from '../search/search-model'
import { useStore } from '../../../state/store'
import { imageText } from './image-text'

const KEY_SERVICES: readonly ImageKeyService[] = ['compatible', 'openai', 'google', 'doubao']
const hasKeyField = (service: ImageService): service is ImageKeyService => (KEY_SERVICES as readonly string[]).includes(service)
const hasModelField = (service: ImageService): service is ImageModelService => service !== 'local' && service !== 'codex'

export function ImageGenerationSettings(): ReactElement {
  const { lang } = useI18n()
  const text = imageText(lang)
  const t = useT()
  const [view, setView] = useState<ImageConfigView | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const toggleCard = (service: string): void => setOpened((current) => { const next = new Set(current); if (next.has(service)) next.delete(service); else next.add(service); return next })
  const [msg, setMsg] = useState<{ kind: 'ok' | 'fail'; text: string } | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const reload = useCallback(async (): Promise<void> => {
    try {
      const next = await window.yan.image.config()
      if (alive.current) setView(next)
    } catch (error) {
      if (alive.current) setMsg({ kind: 'fail', text: error instanceof Error ? error.message : String(error) })
    }
  }, [])
  const authProviders = useStore((s) => s.authProviders)
  useEffect(() => {
    void reload()
  }, [reload, authProviders])
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void reload()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [reload])

  const run = async (action: Promise<{ ok: boolean; error?: string }>, done?: string): Promise<boolean> => {
    const result = await action.catch((error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    if (!alive.current) return false
    setMsg(result.ok ? (done ? { kind: 'ok', text: done } : null) : { kind: 'fail', text: result.error ?? text.failed })
    if (result.ok) await reload()
    return result.ok
  }
  const draft = (field: string, fallback: string): string => drafts[field] ?? fallback
  const setDraft = (field: string, value: string): void => setDrafts((current) => ({ ...current, [field]: value }))
  const clearDraft = (field: string): void =>
    setDrafts((current) => {
      const { [field]: _removed, ...rest } = current
      return rest
    })

  if (!view) return <SettingsFold label={text.title} settingId="models-image-generation" testId="ms-image-generation-toggle">{msg ? <SettingsAlert>{msg.text}</SettingsAlert> : <span />}</SettingsFold>

  const labelOf = (service: ImageProviderChoice | 'unavailable' | 'mock'): string => (service === 'auto' ? text.auto : service === 'unavailable' ? text.unavailable : service === 'mock' ? text.mock : text.service[service])
  const status = (service: ImageService): { ready: boolean; label: string } => {
    if (service === 'codex') return view.codex ? { ready: true, label: text.signedIn } : { ready: false, label: text.notSignedIn }
    if (service === 'local') return view.local ? { ready: true, label: text.detected } : { ready: false, label: text.notDetected }
    const source = view.keys[service as ImageKeyService]
    if (source === 'file') return { ready: true, label: text.keySaved }
    if (source === 'other') return { ready: true, label: text.keyElsewhere }
    return { ready: false, label: text.noKey }
  }
  const options: ChoiceOption<string>[] = [{ value: 'auto', label: text.auto }, ...IMAGE_SERVICES.map((service) => ({ value: service, label: text.service[service] }))]

  return (
    <SettingsFold label={text.title} summary={text.current.replace('{name}', labelOf(view.provider === 'auto' ? view.resolved : view.provider))} settingId="models-image-generation" testId="ms-image-generation-toggle">
      <SettingsCard description={text.description}>
        <SettingsLine
          label={text.defaultService}
          description={view.provider === 'auto' ? text.autoHint.replace('{name}', labelOf(view.resolved)) : undefined}
          fill
          control={<SettingsSelect label={text.defaultService} value={view.provider} options={options} testId="ms-image-provider" onChange={(value) => void run(window.yan.image.update({ provider: value as ImageProviderChoice }))} />}
        />
        <SettingsLine
          label={text.complexity}
          description={text.complexityDesc}
          fill
          control={
            <SettingsSegmented
              label={text.complexity}
              value={view.complexity}
              options={[
                { value: 'default', label: text.complexityDefault, testId: 'ms-image-complexity-default' },
                { value: 'low', label: text.complexityLow, testId: 'ms-image-complexity-low' },
                { value: 'medium', label: text.complexityMedium, testId: 'ms-image-complexity-medium' },
                { value: 'high', label: text.complexityHigh, testId: 'ms-image-complexity-high' }
              ]}
              onChange={(value) => void run(window.yan.image.update({ complexity: value as ImageComplexity | 'default' }))}
            />
          }
        />
      </SettingsCard>
      <SettingsCard>
        {IMAGE_SERVICES.map((service) => {
          const state = status(service)
          const modelField = `model:${service}`
          const keyField = `key:${service}`
          const baseField = 'baseUrl'
          const cardOpen = opened.has(service)
          const savedModel = hasModelField(service) ? view.models[service] ?? '' : ''
          const keySource = hasKeyField(service) ? view.keys[service] : undefined
          const configurable = hasModelField(service) || hasKeyField(service)
          const note = service === 'codex' ? (
            <span data-testid="ms-image-codex-source" data-source={view.codexSource ?? 'none'}>
              {view.codexSource ? t(view.codexSource === 'yan' ? 'set.imageCodexYan' : 'set.imageCodexCli') : text.note.codex}
            </span>
          ) : text.note[service]
          return (
            <SettingsLine
              key={service}
              testId={`ms-image-${service}`}
              label={
                <span className="flex items-center gap-2">
                  <span className={state.ready ? 'size-1.5 rounded-full bg-success' : 'size-1.5 rounded-full bg-input'} aria-hidden="true" />
                  {text.service[service]}
                  {view.provider === service ? <Badge variant="info" size="sm">{text.inUse}</Badge> : null}
                </span>
              }
              description={
                <>
                  <span className="sr-only">{state.label}。</span>
                  {note}
                </>
              }
              control={
                service === 'codex' && !view.codexSource ? (
                  <Button variant="outline" size="sm" onClick={() => requestSettingReveal({ section: 'models', id: 'models-subscriptions' })} data-testid="ms-image-codex-signin">
                    {t('set.imageCodexSignIn')}
                  </Button>
                ) : configurable ? (
                  <Button variant="ghost" size="icon-sm" aria-expanded={cardOpen} aria-label={text.service[service]} title={state.label} onClick={() => toggleCard(service)} data-testid={`ms-image-toggle-${service}`}>
                    <ChevronRight className={cardOpen ? 'size-3.5 rotate-90 transition-transform motion-reduce:transition-none' : 'size-3.5 transition-transform motion-reduce:transition-none'} aria-hidden="true" />
                  </Button>
                ) : (
                  <span className="text-muted-foreground text-xs">{state.label}</span>
                )
              }
              subOpen={cardOpen}
              sub={
                configurable ? (
                  <>
                    {service === 'compatible' ? (
                      <SettingsSubLine
                        label={text.baseUrl}
                        fill
                        control={
                          <SettingsText
                            label={text.baseUrl}
                            placeholder="https://api.example.com/v1"
                            value={draft(baseField, view.baseUrl)}
                            testId="ms-image-base-url"
                            onChange={(value) => setDraft(baseField, value)}
                            onCommit={() => {
                              const value = draft(baseField, view.baseUrl).trim()
                              if (value === view.baseUrl) return clearDraft(baseField)
                              void run(window.yan.image.update({ baseUrl: value })).then((ok) => { if (ok) clearDraft(baseField) })
                            }}
                          />
                        }
                      />
                    ) : null}
                    {hasModelField(service) ? (
                      <SettingsSubLine
                        label={text.model}
                        fill
                        control={
                          <SettingsText
                            label={text.model}
                            placeholder={view.defaults[service]}
                            value={draft(modelField, savedModel)}
                            testId={`ms-image-model-${service}`}
                            onChange={(value) => setDraft(modelField, value)}
                            onCommit={() => {
                              const value = draft(modelField, savedModel).trim()
                              if (value === savedModel) return clearDraft(modelField)
                              void run(window.yan.image.update({ model: { service, value } })).then((ok) => { if (ok) clearDraft(modelField) })
                            }}
                          />
                        }
                      />
                    ) : null}
                    {hasKeyField(service) ? (
                      <SettingsSubLine
                        label="API Key"
                        description={state.label}
                        fill
                        control={
                          <form
                            className="flex items-center gap-1"
                            onSubmit={(event) => {
                              event.preventDefault()
                              const value = draft(keyField, '')
                              if (!value.trim()) return
                              void run(window.yan.image.setKey(service, value), text.keySavedMsg).then((ok) => { if (ok) clearDraft(keyField) })
                            }}
                          >
                            <Input
                              size="sm"
                              className="min-w-0 flex-1"
                              type="password"
                              autoComplete="off"
                              aria-label="API Key"
                              placeholder={keySource === 'file' ? text.keyReplace : keySource === 'other' ? text.keyOverride : text.keyPlaceholder}
                              value={draft(keyField, '')}
                              onValueChange={(value) => setDraft(keyField, value)}
                              data-testid={`ms-image-key-${service}`}
                            />
                            <Button variant="outline" size="sm" type="submit" disabled={!draft(keyField, '').trim()} data-testid={`ms-image-key-save-${service}`}>
                              {text.save}
                            </Button>
                            {keySource === 'file' ? (
                              <Button variant="ghost" size="icon-sm" aria-label={text.clear} title={text.clear} onClick={() => void run(window.yan.image.clearKey(service), text.keyClearedMsg)} data-testid={`ms-image-key-clear-${service}`}>
                                <Trash2 className="size-3.5" aria-hidden="true" />
                              </Button>
                            ) : null}
                          </form>
                        }
                      />
                    ) : null}
                  </>
                ) : undefined
              }
            />
          )
        })}
      </SettingsCard>
      {msg ? (
        <SettingsAlert tone={msg.kind === 'ok' ? 'success' : 'error'} testId="ms-image-msg">
          {msg.text}
        </SettingsAlert>
      ) : null}
    </SettingsFold>
  )
}
