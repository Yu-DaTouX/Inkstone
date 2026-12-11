import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type {
  PiCacheWarming,
  PiNativeSettings,
  PiProjectTrustDefault,
  PiShareDestination
} from '../../../../../shared/ipc'
import { THINKING_LEVELS } from '../../../../../shared/thinking-levels'
import { useI18n, useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { levelLabel } from '../../../patterns/ThinkingBadge'
import { Notice } from '../../../ui'
import { Trash2 } from '../../../ui/icons'
import type { SegmentedOption } from '../root/controls'
import { Button, SettingsCard, SettingsInlineAlert, SettingsLine, SettingsSegmented, SettingsSelect, SettingsSubLine, SettingsSwitch, type ChoiceOption } from '../coss/kit'
import { piNativeText, type PiNativeText } from './pi-native-text'

const RETRY_COUNTS = [1, 3, 5, 10]
const RETRY_DELAYS = [1000, 2000, 5000, 10_000]
const IDLE_TIMEOUTS = [30_000, 60_000, 120_000, 300_000, 0]

export interface PiNativeSettingsState {
  settings: PiNativeSettings | null
  error: string
  patch: (patch: Partial<PiNativeSettings>) => Promise<boolean>
}

export function usePiNativeSettings(text: PiNativeText): PiNativeSettingsState {
  const [settings, setSettings] = useState<PiNativeSettings | null>(null)
  const [error, setError] = useState('')
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    void window.yan
      .piNativeSettings()
      .then((result) => {
        if (!alive.current) return
        if (result.settings) setSettings(result.settings)
        setError(result.ok ? '' : result.error || text.loadFailed)
      })
      .catch(() => {
        if (alive.current) setError(text.loadFailed)
      })
    return () => {
      alive.current = false
    }
  }, [text.loadFailed])

  const patch = useCallback(
    async (next: Partial<PiNativeSettings>): Promise<boolean> => {
      try {
        const result = await window.yan.setPiNativeSettings(next)
        if (!alive.current) return false
        if (result.ok) {
          setSettings(result.settings)
          setError('')
          return true
        }
        setError(result.error || text.saveFailed)
        return false
      } catch {
        if (alive.current) setError(text.saveFailed)
        return false
      }
    },
    [text.saveFailed]
  )

  return { settings, error, patch }
}

function withCurrent(values: number[], current: number): number[] {
  return values.includes(current) ? values : [...values, current].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b))
}

function durationLabel(text: PiNativeText, ms: number): string {
  if (ms === 0) return text.idleOff
  if (ms >= 60_000 && ms % 60_000 === 0) return text.minutes(ms / 60_000)
  return text.seconds(Math.round(ms / 100) / 10)
}

function numberOptions(values: number[], label: (n: number) => string, prefix: string): SegmentedOption<string>[] {
  return values.map((value) => ({ value: String(value), label: label(value), testId: `${prefix}-${value}` }))
}

function PiNativeError({ error }: { error: string }): ReactElement | null {
  return error ? (
    <Notice tone="fail" compact className="settings-pi-error">
      {error}
    </Notice>
  ) : null
}

function PiNativeInlineError({ error }: { error: string }): ReactElement | null {
  return error ? <SettingsInlineAlert>{error}</SettingsInlineAlert> : null
}

// 重试次数、首次等待各有 4 个以上取值，按版式规则用下拉
export function PiRetryDetailRows({
  state,
  text,
  disabled
}: {
  state: PiNativeSettingsState
  text: PiNativeText
  disabled: boolean
}): ReactElement | null {
  const settings = state.settings
  if (!settings) return null
  return (
    <>
      <SettingsSubLine
        settingId="session-retry-count"
        label={text.retryCount}
        description={text.effectNote}
        fill
        control={
          <SettingsSelect
            label={text.retryCount}
            value={String(settings.retryMaxRetries)}
            disabled={disabled}
            options={numberOptions(withCurrent(RETRY_COUNTS, settings.retryMaxRetries), text.retryTimes, 'v3-pi-retry-count')}
            testId="v3-pi-retry-count"
            onChange={(value) => void state.patch({ retryMaxRetries: Number(value) })}
          />
        }
      />
      <SettingsSubLine
        settingId="session-retry-delay"
        label={text.retryDelay}
        description={text.retryDelayDesc}
        fill
        control={
          <SettingsSelect
            label={text.retryDelay}
            value={String(settings.retryBaseDelayMs)}
            disabled={disabled}
            options={numberOptions(withCurrent(RETRY_DELAYS, settings.retryBaseDelayMs), (ms) => durationLabel(text, ms), 'v3-pi-retry-delay')}
            testId="v3-pi-retry-delay"
            onChange={(value) => void state.patch({ retryBaseDelayMs: Number(value) })}
          />
        }
      />
    </>
  )
}

function ModelThinkingLevels({ state, text }: { state: PiNativeSettingsState; text: PiNativeText }): ReactElement {
  const t = useT()
  const { lang } = useI18n()
  const models = useStore((s) => s.models)
  const levels = useMemo(() => state.settings?.modelThinkingLevels ?? {}, [state.settings])
  const levelsRef = useRef(levels)
  levelsRef.current = levels
  const nameOf = (key: string): string => {
    const hit = models.find((m) => `${m.provider}/${m.id}` === key)
    return hit?.name || key
  }
  const choices = models.filter((m) => !levels[`${m.provider}/${m.id}`])
  const write = (mutate: (current: Record<string, string>) => Record<string, string>): Promise<boolean> => {
    const next = mutate(levelsRef.current)
    levelsRef.current = next
    return state.patch({ modelThinkingLevels: next })
  }
  const entries = Object.entries(levels).sort(([a], [b]) => a.localeCompare(b))

  const levelOptions: ChoiceOption<string>[] = THINKING_LEVELS.map((item) => ({ value: item, label: levelLabel(t, item) }))
  const addOptions: ChoiceOption<string>[] = [{ value: '', label: text.thinkingAddPick }, ...choices.map((m) => ({ value: `${m.provider}/${m.id}`, label: m.name || m.id }))]

  return (
    <SettingsCard title={text.thinking} description={`${text.thinkingDesc}${lang === 'en-US' ? ' ' : ''}${text.effectNote}`} settingId="models-thinking-levels">
      {entries.map(([key, value]) => (
        <SettingsLine
          key={key}
          label={nameOf(key)}
          description={key}
          control={
            <>
              <span className="w-36" data-testid="v3-pi-thinking-level">
                <SettingsSelect label={`${text.thinkingLevel} · ${nameOf(key)}`} value={value} options={levelOptions} onChange={(next) => void write((cur) => ({ ...cur, [key]: next }))} />
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${text.thinkingRemove} · ${nameOf(key)}`}
                title={text.thinkingRemove}
                data-testid="v3-pi-thinking-remove"
                onClick={() => {
                  void write((cur) => {
                    const next = { ...cur }
                    delete next[key]
                    return next
                  })
                }}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
              </Button>
            </>
          }
        />
      ))}
      <SettingsLine
        label={text.thinkingAdd}
        description={models.length ? (entries.length ? undefined : text.thinkingEmpty) : text.thinkingNoModels}
        fill
        control={
          models.length ? (
            <SettingsSelect
              label={text.thinkingModel}
              value=""
              options={addOptions}
              disabled={!choices.length}
              testId="v3-pi-thinking-model"
              onChange={(picked) => {
                if (picked) void write((cur) => ({ ...cur, [picked]: 'high' }))
              }}
            />
          ) : undefined
        }
      />
    </SettingsCard>
  )
}

export function PiSessionGroups({ state, text }: { state: PiNativeSettingsState; text: PiNativeText }): ReactElement | null {
  const settings = state.settings
  if (!settings) return <PiNativeInlineError error={state.error} />
  const cacheOptions: ChoiceOption<PiCacheWarming>[] = [
    { value: 'off', label: text.cacheOff, testId: 'v3-pi-cache-off' },
    { value: 'streaming', label: text.cacheStreaming, testId: 'v3-pi-cache-streaming' },
    { value: 'idle', label: text.cacheIdle, testId: 'v3-pi-cache-idle' }
  ]
  return (
    <>
      <SettingsCard title={text.requests} description={text.effectNote}>
        <SettingsLine
          settingId="session-idle-timeout"
          label={text.idleTimeout}
          description={text.idleTimeoutDesc}
          fill
          control={
            <SettingsSelect
              label={text.idleTimeout}
              value={String(settings.httpIdleTimeoutMs)}
              options={numberOptions(withCurrent(IDLE_TIMEOUTS, settings.httpIdleTimeoutMs), (ms) => durationLabel(text, ms), 'v3-pi-idle')}
              testId="v3-pi-idle"
              onChange={(value) => void state.patch({ httpIdleTimeoutMs: Number(value) })}
            />
          }
        />
        <SettingsLine
          settingId="session-cache-warming"
          label={text.cacheWarming}
          description={text.cacheWarmingDesc}
          fill
          control={
            <SettingsSegmented
              label={text.cacheWarming}
              value={settings.cacheWarming}
              options={cacheOptions}
              onChange={(value) => void state.patch({ cacheWarming: value })}
            />
          }
        />
      </SettingsCard>

      <SettingsCard title={text.images} description={text.effectNote}>
        <SettingsLine
          settingId="session-images-resize"
          label={text.imagesAutoResize}
          control={
            <SettingsSwitch
              label={text.imagesAutoResize}
              checked={settings.imagesAutoResize}
              onChange={(on) => void state.patch({ imagesAutoResize: on })}
              testId="v3-pi-images-resize"
            />
          }
        />
        <SettingsLine
          settingId="session-images-block"
          label={text.imagesBlock}
          description={text.imagesBlockDesc}
          control={
            <SettingsSwitch
              label={text.imagesBlock}
              checked={settings.imagesBlockImages}
              onChange={(on) => void state.patch({ imagesBlockImages: on })}
              testId="v3-pi-images-block"
            />
          }
        />
      </SettingsCard>

      <PiNativeInlineError error={state.error} />
    </>
  )
}

export function PiThinkingLevelsGroup(): ReactElement | null {
  const { lang } = useI18n()
  const text = piNativeText(lang)
  const state = usePiNativeSettings(text)
  if (!state.settings) return <PiNativeError error={state.error} />
  return (
    <>
      <ModelThinkingLevels state={state} text={text} />
      <PiNativeError error={state.error} />
    </>
  )
}

export function PiProjectTrustGroup({ title }: { title?: string }): ReactElement | null {
  const { lang } = useI18n()
  const text = piNativeText(lang)
  const state = usePiNativeSettings(text)
  if (!state.settings) return <PiNativeError error={state.error} />
  const options: ChoiceOption<PiProjectTrustDefault>[] = [
    { value: 'ask', label: text.trustAsk, testId: 'v3-pi-trust-ask' },
    { value: 'always', label: text.trustAlways, testId: 'v3-pi-trust-always' },
    { value: 'never', label: text.trustNever, testId: 'v3-pi-trust-never' }
  ]
  return (
    <SettingsCard title={title ?? text.trust}>
      <SettingsLine
        settingId="security-project-trust"
        label={text.trust}
        description={
          <>
            {`${text.trustDesc}${lang === 'en-US' ? ' ' : ''}${text.effectNote}`}
            <PiNativeInlineError error={state.error} />
          </>
        }
        fill
        control={
          <SettingsSegmented
            label={text.trust}
            value={state.settings.defaultProjectTrust}
            options={options}
            onChange={(value) => void state.patch({ defaultProjectTrust: value })}
          />
        }
      />
    </SettingsCard>
  )
}

export function PiShareDestinationGroup({ title }: { title?: string }): ReactElement | null {
  const { lang } = useI18n()
  const text = piNativeText(lang)
  const state = usePiNativeSettings(text)
  if (!state.settings) return <PiNativeInlineError error={state.error} />
  const options: ChoiceOption<PiShareDestination>[] = [
    { value: 'auto', label: text.shareAuto, testId: 'v3-pi-share-auto' },
    { value: 'gist', label: text.shareGist, testId: 'v3-pi-share-gist' },
    { value: 'radius', label: text.shareRadius, testId: 'v3-pi-share-radius' }
  ]
  return (
    <SettingsCard title={title ?? text.share}>
      <SettingsLine
        settingId="data-share-destination"
        label={text.share}
        description={
          <>
            {text.shareDesc}
            <PiNativeInlineError error={state.error} />
          </>
        }
        fill
        control={
          <SettingsSegmented
            label={text.share}
            value={state.settings.sessionShareDestination}
            options={options}
            onChange={(value) => void state.patch({ sessionShareDestination: value })}
          />
        }
      />
    </SettingsCard>
  )
}
