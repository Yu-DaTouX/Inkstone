import { useEffect, useRef, useSyncExternalStore } from 'react'
import { ZapIcon } from '../../../ui/icons'
import type { SpeedMode } from '../../../../../shared/fast-mode'
import type { PermissionMode } from '../../../../../shared/approval'
import { useT } from '../../../i18n'
import { FluidEffortSlider } from '../../../ui/FluidEffortSlider'
import { SegmentedControl } from '../../../ui/SegmentedControl'
import { VerticalEffortSlider } from '../../../ui/VerticalEffortSlider'
import type { ComposerTraitsAdapter } from '../../adapters/composer-thinking'
import { cx } from '../../../ui/cx'
import { levelFallbackLabel } from './EffortSlider'
import { runtimeModeIcons, runtimeModeOrder } from './runtimeModeConfig'

const WHEEL_STEP_INTERVAL_MS = 130
const WHEEL_STEP_DELTA = 4
const NARROW_MENU_QUERY = '(max-width: 720px)'

function subscribeNarrow(listener: () => void): () => void {
  const query = window.matchMedia(NARROW_MENU_QUERY)
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

function narrowSnapshot(): boolean {
  return window.matchMedia(NARROW_MENU_QUERY).matches
}

export function useNarrowModelMenu(): boolean {
  return useSyncExternalStore(subscribeNarrow, narrowSnapshot)
}

export function FastBolt(props: { className?: string; label?: string; ultra?: boolean; inactive?: boolean }) {
  return (
    <span
      className={cx('composer-fast-bolt', props.className)}
      data-composer-fast-badge={props.inactive ? undefined : 'true'}
      data-ultra={props.ultra || undefined}
      title={props.label}
      role={props.label ? 'img' : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : true}
    >
      <ZapIcon weight="fill" className="composer-fast-bolt__icon" aria-hidden="true" />
      <span className="composer-fast-bolt__flash" aria-hidden="true" />
    </span>
  )
}

export function ComposerReasoningPanel({ traits }: { traits: ComposerTraitsAdapter }) {
  const narrow = useNarrowModelMenu()
  const { descriptor, levels } = traits
  const current = descriptor.currentValue ?? 'off'
  const labelOf = (level: string) =>
    descriptor.options.find((option) => option.id === level)?.label ?? levelFallbackLabel(level)
  const blocked = traits.busy || traits.unsupportedReason !== null
  const panelRef = useRef<HTMLDivElement>(null)
  const stateRef = useRef({ levels, current, blocked, select: traits.select })
  stateRef.current = { levels, current, blocked, select: traits.select }

  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    let lastStepAt = 0
    const onWheel = (event: WheelEvent) => {
      const state = stateRef.current
      if (state.blocked || state.levels.length < 2) return
      if (Math.abs(event.deltaY) < WHEEL_STEP_DELTA) return
      event.preventDefault()
      const now = event.timeStamp || Date.now()
      if (now - lastStepAt < WHEEL_STEP_INTERVAL_MS) return
      lastStepAt = now
      const count = state.levels.length
      const index = Math.max(0, state.levels.indexOf(state.current))
      const next = state.levels[(index + (event.deltaY < 0 ? 1 : -1) + count) % count]
      if (next && next !== state.current) state.select(next)
    }
    panel.addEventListener('wheel', onWheel, { passive: false })
    return () => panel.removeEventListener('wheel', onWheel)
  }, [])

  const sliderProps = {
    label: descriptor.label,
    title: descriptor.label,
    levels,
    value: current,
    labelOf,
    disabled: blocked,
    onChange: (level: string) => {
      if (!blocked && level !== current) traits.select(level)
    }
  }

  return (
    <div
      ref={panelRef}
      className="composer-model-menu__reasoning"
      data-composer-effort-panel="true"
      data-orientation={narrow ? 'horizontal' : 'vertical'}
    >
      {narrow ? <FluidEffortSlider {...sliderProps} /> : <VerticalEffortSlider {...sliderProps} />}
      {traits.unsupportedReason ?? traits.busyReason ? <p className="composer-model-menu__note">{traits.unsupportedReason ?? traits.busyReason}</p> : null}
    </div>
  )
}

export type ComposerSpeed = {
  value: SpeedMode
  ultrafastSupported: boolean
  cacheResetHint?: string
  onChange: (value: SpeedMode) => void
}

export function ComposerAccessFooter(props: {
  speed: ComposerSpeed | null
  mode: PermissionMode
  onModeChange: (mode: PermissionMode) => void
}) {
  const t = useT()
  return (
    <>
      <div className="composer-model-menu__access-row" data-composer-permissions data-permission-mode={props.mode}>
          {props.speed ? (
            <SegmentedControl<SpeedMode>
              className="composer-model-menu__speed"
              label={t('picker.speed.label')}
              value={props.speed.value}
              onChange={(value) => props.speed?.onChange(value)}
              options={[
                { value: 'standard', label: t('picker.speed.standard'), testId: 'speed-standard' },
                {
                  value: 'fast',
                  label: t('picker.speed.fast'),
                  testId: 'speed-fast',
                  icon: <FastBolt inactive={props.speed.value !== 'fast'} />
                },
                {
                  value: 'ultrafast',
                  label: t('picker.speed.ultrafast'),
                  testId: 'speed-ultrafast',
                  disabled: !props.speed.ultrafastSupported,
                  title: t(props.speed.ultrafastSupported ? 'picker.speed.ultraCost' : 'picker.speed.ultraUnavailable'),
                  icon: <FastBolt ultra inactive={props.speed.value !== 'ultrafast'} />
                }
              ]}
            />
          ) : (
            <span />
          )}
          <SegmentedControl<PermissionMode>
            className="composer-model-menu__permission"
            label={t('permission.title')}
            value={props.mode}
            onChange={props.onModeChange}
            options={runtimeModeOrder.map((mode) => {
              const ModeIcon = runtimeModeIcons[mode]
              return { value: mode, label: t(`permission.label.${mode}`), title: t(`permission.hint.${mode}`), testId: `permission-${mode}`, icon: <ModeIcon data-mode={mode} /> }
            })}
          />
      </div>
      {props.speed?.cacheResetHint ? <p className="composer-model-menu__note">{props.speed.cacheResetHint}</p> : null}
    </>
  )
}
