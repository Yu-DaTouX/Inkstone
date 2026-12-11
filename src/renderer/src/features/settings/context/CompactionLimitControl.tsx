import { useId, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { Slider } from '@base-ui/react/slider'
import { AUTO_COMPACT_RANGE } from '../../../../../shared/context-limits'
import { useT } from '../../../i18n'
import { Button, Input } from '../coss/kit'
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

  const at = (stop: number): CSSProperties => ({ '--at': `${((stop - min) / (max - min)) * 100}%` }) as CSSProperties

  // 上限滑块：coss 的 4px 圆头轨道和 16px 圆形滑块柄，轨道下方标出常用刻度（点刻度直接跳过去）。
  // 点轨道或拖动时只预览并吸附到刻度，松手才保存；方向键每按一次就保存。
  return (
    <div className="grid w-full grid-cols-[minmax(0,1fr)_8ch] items-start gap-x-3" data-no-peek data-coss="">
      <Slider.Root
        className="pb-5"
        min={min}
        max={max}
        step={step}
        value={shown}
        data-testid="v3-ctx-compact-slider"
        onValueChange={(next) => {
          if (typeof next !== 'number') return
          if (pressTrack.current) setPreview(snapCompactionLimit(next))
          else save(next)
        }}
        onValueCommitted={(next) => {
          if (!pressTrack.current || typeof next !== 'number') return
          pressTrack.current = false
          setPreview(null)
          save(snapCompactionLimit(next))
        }}
        onKeyDownCapture={() => { pressTrack.current = false }}
      >
        <Slider.Control
          className="flex h-8 touch-none select-none items-center"
          data-slot="slider-control"
          onPointerDownCapture={(event) => {
            if (event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey) pressTrack.current = true
          }}
          onPointerCancelCapture={() => { pressTrack.current = false; setPreview(null) }}
          onPointerEnter={(event) => { if (event.buttons === 0) setReplay((n) => n + 1) }}
        >
          <Slider.Track className="group/track relative h-1 w-full rounded-full bg-input" data-testid="v3-ctx-compact-track">
            <Slider.Indicator className="rounded-full bg-primary transition-[width] duration-(--dur-base) ease-(--ease-spring) data-dragging:transition-none" />
            {COMPACTION_LIMIT_MINOR_STOPS.map((stop) => (
              <span
                key={stop}
                className="pointer-events-none absolute top-[calc(100%+2px)] left-(--at) h-0.5 w-px bg-(--fg3) opacity-60"
                aria-hidden="true"
                data-stop={stop}
                style={at(stop)}
              />
            ))}
            {COMPACTION_LIMIT_STOPS.map((stop) => (
              <span
                key={stop}
                className="pointer-events-none absolute top-[calc(100%+--spacing(2))] left-(--at) -translate-x-1/2 text-(--fg3) text-(length:--t-caption) leading-(--t-caption-lh) tabular-nums before:absolute before:-top-1.5 before:left-1/2 before:h-1 before:w-px before:bg-(--fg3) data-current:text-foreground data-end:-translate-x-full data-end:before:left-full"
                aria-hidden="true"
                data-current={shown === stop || undefined}
                data-stop={stop}
                data-end={stop === max || undefined}
                style={at(stop)}
              >
                {formatCompactionLimit(stop)}
              </span>
            ))}
            <span
              key={`${saved}:${replay}`}
              className="pointer-events-none absolute inset-0 group-data-dragging/track:hidden"
              aria-hidden="true"
              data-play={demoPlays || undefined}
              style={at(saved)}
            >
              <span className="absolute top-1/2 left-0 -mt-[3px] h-1.5 w-0 rounded-full bg-info opacity-0 in-data-play:animate-[settings-compact-demo-fill_var(--dur-breathe)_var(--ease-inout)_both] motion-reduce:animate-none!" />
              <span className="absolute top-1/2 left-(--at) -mt-2 -ml-2 size-4 rounded-full border-2 border-info opacity-0 in-data-play:animate-[settings-compact-demo-hit_var(--dur-breathe)_var(--ease)_both] motion-reduce:animate-none!" />
            </span>
            <Slider.Thumb
              aria-label={label}
              aria-describedby={describedBy}
              className="block size-4 shrink-0 cursor-grab select-none rounded-full border border-input bg-popover not-dark:bg-clip-padding shadow-xs/5 outline-none transition-[inset-inline-start,scale,box-shadow] duration-(--dur-base) ease-(--ease-spring) before:absolute before:inset-0 before:rounded-full before:shadow-(--shadow-bevel) has-focus-visible:ring-[3px] has-focus-visible:ring-ring/24 data-dragging:scale-120 data-dragging:cursor-grabbing data-dragging:transition-[scale,box-shadow] dark:border-background dark:bg-(--ink) dark:has-focus-visible:ring-ring/48 [:has(*:focus-visible),[data-dragging]]:shadow-none"
            />
          </Slider.Track>
        </Slider.Control>
      </Slider.Root>
      <div className="flex h-8 items-center">
        {input === null ? (
          <Button
            ref={button}
            variant="outline"
            size="sm"
            className="w-full tabular-nums"
            aria-label={`${editLabel} · ${formatCompactionLimit(shown)}`}
            data-testid="v3-ctx-compact-edit"
            onClick={() => setInput(formatCompactionLimit(shown))}
          >
            {formatCompactionLimit(shown)}
            <Pencil className="size-3" aria-hidden="true" />
          </Button>
        ) : (
          <Input
            size="sm"
            autoFocus
            className="tabular-nums"
            aria-label={editLabel}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
            data-testid="v3-ctx-compact-input"
            value={input}
            onFocus={(event) => event.currentTarget.select()}
            onValueChange={(next) => { setInput(next); setInvalid(false) }}
            onBlur={() => commitEdit(false)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
              event.preventDefault()
              event.stopPropagation()
              if (event.key === 'Escape') closeEdit(true)
              else commitEdit(true)
            }}
          />
        )}
      </div>
      {invalid ? (
        <p id={errorId} className="col-span-2 m-0 text-destructive-foreground text-xs" role="alert">
          {t('ctx.limitInputError', { min: formatCompactionLimit(min), max: formatCompactionLimit(max) })}
        </p>
      ) : null}
    </div>
  )
}
