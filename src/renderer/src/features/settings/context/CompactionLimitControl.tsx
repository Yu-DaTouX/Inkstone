import { useId, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { Label, SliderFill, SliderThumb, SliderTrack } from 'react-aria-components'
import { AUTO_COMPACT_RANGE } from '../../../../../shared/context-limits'
import { useT } from '../../../i18n'
import { Button, Slider, TextField } from '../../../ui'
import { Pencil } from '../../../ui/icons'
import { COMPACTION_LIMIT_MINOR_STOPS, COMPACTION_LIMIT_STOPS, formatCompactionLimit, parseCompactionLimit, snapCompactionLimit } from './compaction-limit-control'

const { min, max, step } = AUTO_COMPACT_RANGE

export function CompactionLimitControl({ label, describedBy, value, onSave }: {
  label: string
  describedBy?: string
  value: number
  onSave: (next: number) => Promise<void>
}): ReactElement {
  const t = useT()
  const [preview, setPreview] = useState<number | null>(null)
  const [pending, setPending] = useState<number | null>(null)
  const [input, setInput] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const pressTrack = useRef(false)
  const saveId = useRef(0)
  const button = useRef<HTMLButtonElement>(null)
  const errorId = useId()
  const saved = pending ?? value
  const shown = preview ?? saved
  // 演示：上下文沿轨道涨到滑块处就被压缩、掉回去。改上限或鼠标移到滑块上时播一遍
  const [firstSaved] = useState(saved)
  const [replay, setReplay] = useState(0)
  const demoPlays = replay > 0 || saved !== firstSaved
  const editLabel = t('ctx.limitEdit')

  const save = (next: number): void => {
    if (next === saved) return
    const id = ++saveId.current
    setPending(next)
    void onSave(next).catch(() => undefined).finally(() => {
      if (id === saveId.current) setPending(null)
    })
  }
  const closeEdit = (restoreFocus: boolean): void => {
    setInput(null)
    setInvalid(false)
    if (restoreFocus) requestAnimationFrame(() => button.current?.focus())
  }
  const commitEdit = (viaKeyboard: boolean): void => {
    if (input === null) return
    const next = parseCompactionLimit(input)
    if (next === null && viaKeyboard) {
      setInvalid(true)
      return
    }
    if (next !== null) save(next)
    closeEdit(viaKeyboard)
  }

  return (
    <div className="settings-compact-limit" data-no-peek>
      <div onKeyDownCapture={() => { pressTrack.current = false }}>
        <Slider
          minValue={min}
          maxValue={max}
          step={step}
          value={shown}
          data-testid="v3-ctx-compact-slider"
          onChange={(next) => {
            if (typeof next !== 'number') return
            if (pressTrack.current) setPreview(snapCompactionLimit(next))
            else save(next)
          }}
          onChangeEnd={(next) => {
            if (!pressTrack.current || typeof next !== 'number') return
            pressTrack.current = false
            setPreview(null)
            save(snapCompactionLimit(next))
          }}
        >
          <Label className="sr-only">{label}</Label>
          <div
            className="ui-slider__row settings-compact-limit__track-row"
            onPointerDownCapture={(event) => {
              const hitTrack = event.target instanceof Element && event.target.closest('.settings-compact-limit__track')
              if (hitTrack && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey) pressTrack.current = true
            }}
            onPointerCancelCapture={() => { pressTrack.current = false; setPreview(null) }}
            onPointerEnter={(event) => { if (event.buttons === 0) setReplay((n) => n + 1) }}
          >
            <SliderTrack className="ui-slider__track settings-compact-limit__track" data-testid="v3-ctx-compact-track">
              <SliderFill className="ui-slider__fill" />
              {COMPACTION_LIMIT_MINOR_STOPS.map((stop) => (
                <span
                  key={stop}
                  className="settings-compact-limit__tick"
                  aria-hidden="true"
                  data-stop={stop}
                  style={{ '--at': `${((stop - min) / (max - min)) * 100}%` } as CSSProperties}
                />
              ))}
              {COMPACTION_LIMIT_STOPS.map((stop) => (
                <span
                  key={stop}
                  className="settings-compact-limit__mark"
                  aria-hidden="true"
                  data-current={shown === stop || undefined}
                  data-stop={stop}
                  data-end={stop === max || undefined}
                  style={{ '--at': `${((stop - min) / (max - min)) * 100}%` } as CSSProperties}
                >
                  {formatCompactionLimit(stop)}
                </span>
              ))}
              <span
                key={`${saved}:${replay}`}
                className="settings-compact-limit__demo"
                aria-hidden="true"
                data-play={demoPlays || undefined}
                style={{ '--at': `${((saved - min) / (max - min)) * 100}%` } as CSSProperties}
              >
                <span className="settings-compact-limit__demo-fill" />
                <span className="settings-compact-limit__demo-hit" />
              </span>
              <SliderThumb className="ui-slider__thumb" aria-describedby={describedBy} />
            </SliderTrack>
          </div>
        </Slider>
      </div>
      {input === null ? (
        <Button
          ref={button}
          size="sm"
          variant="secondary"
          className="ui-num"
          trailingIcon={<Pencil size={12} aria-hidden="true" />}
          aria-label={`${editLabel} · ${formatCompactionLimit(shown)}`}
          data-testid="v3-ctx-compact-edit"
          onPress={() => setInput(formatCompactionLimit(shown))}
        >
          {formatCompactionLimit(shown)}
        </Button>
      ) : (
        <div onKeyDownCapture={(event) => {
          if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Escape') closeEdit(true)
          else commitEdit(true)
        }}>
          <TextField
            size="sm"
            autoFocus
            aria-label={editLabel}
            aria-describedby={invalid ? errorId : undefined}
            data-testid="v3-ctx-compact-input"
            value={input}
            isInvalid={invalid}
            onFocus={(event) => event.target.select()}
            onChange={(next) => { setInput(next); setInvalid(false) }}
            onBlur={() => commitEdit(false)}
          />
        </div>
      )}
      {invalid ? (
        <p id={errorId} className="ui-field__error settings-compact-limit__error" role="alert">
          {t('ctx.limitInputError', { min: formatCompactionLimit(min), max: formatCompactionLimit(max) })}
        </p>
      ) : null}
    </div>
  )
}
