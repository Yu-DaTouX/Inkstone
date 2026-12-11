import { useId, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { useCompactionInfo } from './use-compaction-info'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { contextUsageSummary, shortTokens } from '../../workbench/context-pane-view'
import { AUTO_COMPACT_RANGE, autoCompactAt, DEFAULT_AUTO_COMPACT_TOKENS } from '../../../../../shared/context-limits'
import { settingsText } from '../settings-text'
import { Button, SettingsBlockSubLine, SettingsCard, SettingsLine, SettingsSwitch } from '../coss/kit'
import { CompactionLimitControl } from './CompactionLimitControl'
import { CompactDemo, DemoFrame } from '../coss/demos'
import { useTweenedNumber } from '../root/use-tweened-number'
import type { PiNativeSettingsState } from '../general/PiNativeSettings'

const kTokens = (n: number): string => `${Math.round(n / 1000)}k`

const percentOf = (value: number, total: number): number => Math.max(0, Math.min(100, (value / total) * 100))

interface UsageMarker {
  key: string
  at: number
  label: string
}

function ContextUsageMeter({
  tokens,
  estimated,
  windowSize,
  windowText,
  usedLabel,
  unknownText,
  markers,
  warnAt,
  action
}: {
  tokens: number | null
  estimated: boolean
  windowSize: number
  windowText: string
  usedLabel: string
  unknownText: string
  markers: UsageMarker[]
  warnAt: number | null
  action?: ReactNode
}): ReactElement {
  const shown = useTweenedNumber(tokens ?? 0)
  const measurable = windowSize > 0 && tokens !== null
  const percent = measurable ? percentOf(tokens, windowSize) : 0
  const level = measurable && warnAt !== null && tokens >= warnAt ? 'ask' : 'ok'

  return (
    <div className="settings-usage" data-level={level}>
      <div className="settings-usage__head">
        <span className="settings-usage__value" data-testid="v3-ctx-used">
          {tokens !== null ? `${estimated ? '≈' : ''}${shortTokens(Math.round(shown))}` : unknownText}
        </span>
        <span className="settings-usage__window" data-testid="v3-ctx-window">
          / {windowText}
        </span>
        {measurable ? <span className="settings-usage__pct">{estimated ? '≈' : ''}{Math.round(percent)}%</span> : null}
        {action}
      </div>
      {windowSize > 0 ? (
        <div
          className="settings-usage__track"
          role="meter"
          aria-label={usedLabel}
          aria-valuemin={0}
          aria-valuemax={windowSize}
          aria-valuenow={tokens ?? 0}
          aria-valuetext={tokens !== null ? `${estimated ? '≈' : ''}${shortTokens(tokens)} / ${windowText}` : unknownText}
        >
          <span className="settings-usage__fill" style={{ width: `${percent}%` }} />
          {markers.map((marker) => (
            <span
              key={marker.key}
              className="settings-usage__mark"
              data-mark={marker.key}
              style={{ '--at': `${percentOf(marker.at, windowSize)}%` } as CSSProperties}
              title={`${marker.label} · ${kTokens(marker.at)}`}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function ContextSettings({ piNative, lede }: { piNative: PiNativeSettingsState; lede?: string }): ReactElement {
  const { lang } = useI18n()
  const text = settingsText(lang)
  const session = useStore((s) => s.session)
  const settings = useStore((s) => s.settings)
  const patchSettings = useStore((s) => s.patchSettings)
  const stats = useStore((s) => s.stats)
  const usage = contextUsageSummary(session, stats)
  const contextWindow = usage.windowSize
  const contextTokens = usage.known ? usage.tokens : null
  const compact = useStore((s) => s.compact)
  const setAutoCompaction = useStore((s) => s.setAutoCompaction)

  const busy = !!session?.isAgentRunning || !!session?.isStreaming || !!session?.isCompacting
  const available = !!session?.sessionId
  const sessionAuto = available ? session?.autoCompactionEnabled : undefined
  const globalAuto = piNative.settings?.compactionEnabled
  const autoEnabled = (sessionAuto ?? globalAuto) === true
  const autoKnown = (sessionAuto ?? globalAuto) !== undefined
  const toggleAutoCompaction = (on: boolean): void => {
    if (sessionAuto !== undefined) void setAutoCompaction(on)
    else void piNative.patch({ compactionEnabled: on })
  }

  const compactAtValue = settings?.autoCompactTokens ?? DEFAULT_AUTO_COMPACT_TOKENS
  const effective = autoCompactAt(compactAtValue, contextWindow)
  const info = useCompactionInfo(session?.cwd ?? '', contextWindow, compactAtValue)
  const actualAt = info?.cappedByInkstone ? Math.min(effective, info.threshold) : effective
  const actualId = useId()
  const actualLabel = contextWindow > 0 && actualAt < compactAtValue
    ? text.contextCompactAtActual.replace('{e}', kTokens(actualAt))
    : undefined

  const windowText = contextWindow > 0 ? `${usage.windowAssumed ? '~' : ''}${kTokens(contextWindow)}` : text.contextUnknown

  const markers: UsageMarker[] = []
  if (autoEnabled) markers.push({ key: 'compact', at: actualAt, label: text.contextCompactAt })

  return (
    <SettingsCard title={text.groupSessionContext} description={lede} testId="v3-context-settings">
      <SettingsLine
        block
        settingId="session-compact-now"
        label={text.contextUsed}
        control={
          <ContextUsageMeter
            tokens={contextTokens}
            estimated={usage.estimated}
            windowSize={contextWindow}
            windowText={windowText}
            usedLabel={text.contextUsed}
            unknownText={text.contextUnknown}
            markers={markers}
            warnAt={autoEnabled ? actualAt : null}
            action={
              <Button
                variant="outline"
                size="sm"
                disabled={!available || busy || contextTokens === 0}
                data-testid="v3-ctx-compact-now"
                onClick={() => void compact()}
              >
                {text.contextCompactNow}
              </Button>
            }
          />
        }
      />
      <SettingsLine
        settingId="session-auto-compact"
        label={text.contextAutoCompact}
        description={info?.projectIgnored ? text.contextProjectIgnored : undefined}
        demo={
          <DemoFrame playKey={`${autoEnabled ? 'on' : 'off'}:${actualAt}`} label={text.demoLabel} replayLabel={text.demoReplay} testId="v3-ctx-compact-demo">
            <CompactDemo
              on={autoEnabled}
              at={contextWindow > 0 ? actualAt / contextWindow : compactAtValue / AUTO_COMPACT_RANGE.max}
              atLabel={text.demoCompactLine.replace('{k}', kTokens(contextWindow > 0 ? actualAt : compactAtValue))}
              doneLabel={text.demoCompacted}
              offLabel={text.demoNoCompact}
            />
          </DemoFrame>
        }
        control={
          <SettingsSwitch
            label={text.contextAutoCompact}
            checked={autoEnabled}
            disabled={!autoKnown}
            onChange={toggleAutoCompaction}
            testId="v3-ctx-auto-compact"
          />
        }
        subOpen={autoEnabled}
        sub={
          <SettingsBlockSubLine
            settingId="session-compact-at"
            label={
              <>
                {text.contextCompactAt}
                {actualLabel ? (
                  <span id={actualId} className="settings-compact-limit__actual" data-testid="v3-ctx-compact-actual">
                    {actualLabel}
                  </span>
                ) : null}
              </>
            }
          >
            <CompactionLimitControl
              label={text.contextCompactAt}
              describedBy={actualLabel ? actualId : undefined}
              value={compactAtValue}
              onSave={(value) => patchSettings({ autoCompactTokens: value })}
            />
          </SettingsBlockSubLine>
        }
      />
    </SettingsCard>
  )
}
