import './TimePicker.css'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement, type Ref } from 'react'
import { hourCycleOption } from '../lib/time-format'
import { prefersReducedMotion } from '../lib/reduced-motion'
import { Popover, PopoverPopup, PopoverTrigger } from '../ui-coss/popover'
import { selectTriggerVariants } from '../ui-coss/select'
import { cn } from '../ui-coss/cn'
import {
  ITEM_HEIGHT, SLOT_ANGLE, FLING_TAU, STEP_TAU, clampTarget, decay, flingTarget, formatClock, gestureVelocity, mod, nearestTarget, parseClock, resist, typeDigit
} from './time-wheel-model'

const REACH = 4
const SLOTS = Array.from({ length: REACH * 2 + 1 }, (_, index) => index - REACH)
const RADIUS = ITEM_HEIGHT / 2 / Math.tan((SLOT_ANGLE / 2) * Math.PI / 180)

interface WheelProps {
  label: string
  value: number
  count: number
  cyclic?: boolean
  format: (value: number) => string
  onChange: (value: number) => void
  /** 直接键入数字；返回 true 表示这一列填满了，焦点移到下一列 */
  onDigit?: (digit: string) => boolean
  columnRef?: Ref<HTMLDivElement>
}

function Wheel({ label, value, count, cyclic = true, format, onChange, onDigit, columnRef }: WheelProps): ReactElement {
  const drum = useRef<HTMLDivElement>(null)
  const position = useRef(value)
  const motion = useRef<{ start: number; target: number; at: number; tau: number; frame: number } | null>(null)
  const drag = useRef<{ y: number; from: number; moved: boolean; slot: number | null; samples: { at: number; position: number }[] } | null>(null)
  const wheelRest = useRef(0)
  const latest = useRef({ value, format, onChange })
  latest.current = { value, format, onChange }

  // 只有 9 个槽位，滚动时换文字和角度，不为每个数字建节点
  const paint = useCallback((): void => {
    const slots = drum.current?.children
    if (!slots) return
    const base = Math.round(position.current)
    SLOTS.forEach((offset, index) => {
      const slot = slots[index] as HTMLElement
      const at = base + offset
      const angle = (at - position.current) * SLOT_ANGLE
      const shown = (cyclic || (at >= 0 && at < count)) && Math.abs(angle) < 90
      slot.textContent = shown ? latest.current.format(mod(at, count)) : ''
      slot.style.transform = `rotateX(${-angle}deg) translateZ(${RADIUS}px)`
      slot.style.opacity = String(shown ? Math.cos(angle * Math.PI / 180) ** 1.5 : 0)
      slot.toggleAttribute('data-selected', offset === 0)
    })
  }, [count, cyclic])

  const stop = useCallback((): void => {
    if (motion.current) cancelAnimationFrame(motion.current.frame)
    motion.current = null
  }, [])

  const moveTo = useCallback((target: number, tau: number): void => {
    stop()
    const settle = (): void => {
      position.current = cyclic ? mod(target, count) : target
      motion.current = null
      paint()
    }
    if (prefersReducedMotion()) settle()
    else {
      const run = { start: position.current, target, at: performance.now(), tau, frame: 0 }
      motion.current = run
      const step = (now: number): void => {
        position.current = decay(run.start, run.target, Math.max(0, now - run.at), tau)
        if (Math.abs(run.target - position.current) < 0.004) return settle()
        paint()
        run.frame = requestAnimationFrame(step)
      }
      run.frame = requestAnimationFrame(step)
    }
    const next = mod(target, count)
    if (next !== latest.current.value) latest.current.onChange(next)
  }, [count, cyclic, paint, stop])

  const stepBy = useCallback((steps: number): void => {
    const from = motion.current?.target ?? Math.round(position.current)
    moveTo(clampTarget(from + steps, count, cyclic), STEP_TAU)
  }, [count, cyclic, moveTo])

  useLayoutEffect(() => {
    if (drag.current) return
    const target = motion.current?.target ?? position.current
    if (mod(Math.round(target), count) === value) {
      paint()
      return
    }
    // 12 小时制切上午/下午时数字不变，原地换值，不让小时列空转半圈
    if (format(value) === format(mod(Math.round(target), count))) {
      stop()
      position.current = value
      paint()
    } else moveTo(nearestTarget(position.current, value, count, cyclic), STEP_TAU)
  }, [value, count, cyclic, format, moveTo, paint, stop])

  useEffect(() => stop, [stop])

  const column = useRef<HTMLDivElement | null>(null)
  const setColumn = useCallback((element: HTMLDivElement | null): void => {
    column.current = element
    if (typeof columnRef === 'function') columnRef(element)
    else if (columnRef) columnRef.current = element
  }, [columnRef])

  useEffect(() => {
    const element = column.current
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const pixels = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : event.deltaY * ITEM_HEIGHT
      if (Math.sign(pixels) !== Math.sign(wheelRest.current)) wheelRest.current = 0
      // 鼠标滚轮一格只走一个数，触控板按像素累积
      wheelRest.current += Math.max(-1, Math.min(1, pixels / ITEM_HEIGHT))
      const steps = Math.trunc(wheelRest.current)
      if (!steps) return
      wheelRest.current -= steps
      stepBy(steps)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [stepBy])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const hit = drum.current ? Array.prototype.indexOf.call(drum.current.children, event.target) : -1
    // 转动中按下只是停住转盘，不当成点选
    const slot = hit >= 0 && !motion.current ? Math.round(position.current) + SLOTS[hit] : null
    stop()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { y: event.clientY, from: position.current, moved: false, slot, samples: [{ at: event.timeStamp, position: position.current }] }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const active = drag.current
    if (!active) return
    const travel = active.y - event.clientY
    if (!active.moved && Math.abs(travel) < 4) return
    active.moved = true
    position.current = resist(active.from + travel / ITEM_HEIGHT, count, cyclic)
    active.samples.push({ at: event.timeStamp, position: position.current })
    if (active.samples.length > 20) active.samples.shift()
    paint()
  }
  const endDrag = (event: PointerEvent<HTMLDivElement>): void => {
    const active = drag.current
    if (!active) return
    drag.current = null
    if (active.moved) moveTo(flingTarget(position.current, gestureVelocity(active.samples, event.timeStamp), count, cyclic), FLING_TAU)
    else moveTo(clampTarget(active.slot ?? Math.round(position.current), count, cyclic), STEP_TAU * 1.5)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.altKey || event.metaKey) return
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 }
    if (event.key in steps) stepBy(steps[event.key])
    else if (event.key === 'Home') moveTo(nearestTarget(position.current, 0, count, cyclic), STEP_TAU)
    else if (event.key === 'End') moveTo(nearestTarget(position.current, count - 1, count, cyclic), STEP_TAU)
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      focusColumn(event.currentTarget, event.key === 'ArrowRight' ? 1 : -1)
    } else if (/^\d$/.test(event.key) && onDigit) {
      if (onDigit(event.key)) focusColumn(event.currentTarget, 1)
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div
      ref={setColumn}
      className="ui-time-wheel__column"
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={count - 1}
      aria-valuenow={value}
      aria-valuetext={format(value)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      <div className="ui-time-wheel__drum" ref={drum} aria-hidden="true">
        {SLOTS.map((offset) => <span key={offset} className="ui-time-wheel__slot" />)}
      </div>
    </div>
  )
}

function focusColumn(from: HTMLElement, step: number): void {
  const columns = Array.from(from.parentElement?.querySelectorAll<HTMLElement>('[role=spinbutton]') ?? [])
  columns[columns.indexOf(from) + step]?.focus()
}

const minuteText = (value: number): string => String(value).padStart(2, '0')
const hour24Text = minuteText
const hour12Text = (value: number): string => String((value + 11) % 12 + 1)

/** iOS 样式的滚轮选时间：点外面或回车保存，Esc 放弃。value 固定是 24 小时制的 HH:MM，显示跟随 12/24 小时设置 */
export function TimePicker({ label, value, lang, testId, onCommit }: {
  label: string
  value: string
  lang: string
  testId?: string
  onCommit: (value: string) => void
}): ReactElement {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const hourColumn = useRef<HTMLDivElement>(null)
  const typed = useRef({ column: '', buffer: '', at: 0 })
  useEffect(() => setDraft(value), [value])

  const en = lang === 'en-US'
  const clock = new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit', ...hourCycleOption() })
  const twelve = clock.resolvedOptions().hour12 === true
  const time = parseClock(draft)
  const parts = clock.formatToParts(new Date(2000, 0, 1, time.hour, time.minute))
  const periodFirst = parts.findIndex((part) => part.type === 'dayPeriod') < parts.findIndex((part) => part.type === 'hour')
  const periodText = useCallback((period: number): string => new Intl.DateTimeFormat(lang, { hour: 'numeric', hourCycle: 'h12' })
    .formatToParts(new Date(2000, 0, 1, period ? 15 : 9)).find((part) => part.type === 'dayPeriod')?.value ?? (period ? 'PM' : 'AM'), [lang])

  const patch = (next: Partial<typeof time>): void => setDraft((current) => formatClock({ ...parseClock(current), ...next }))
  const typeInto = (column: 'hour' | 'minute', digit: string): boolean => {
    const now = Date.now()
    const buffer = typed.current.column === column && now - typed.current.at < 1200 ? typed.current.buffer : ''
    const result = typeDigit(buffer, digit, column === 'minute' ? 59 : twelve ? 12 : 23)
    typed.current = { column, buffer: result.full ? '' : result.buffer, at: now }
    if (column === 'minute') patch({ minute: result.value })
    else if (!twelve) patch({ hour: result.value })
    else if (result.value) patch({ hour: result.value % 12 + (time.hour >= 12 ? 12 : 0) })
    return result.full
  }
  const finish = (save: boolean): void => {
    setOpen(false)
    if (!save) setDraft(value)
    else if (draft !== value) onCommit(draft)
  }

  const period = twelve ? (
    <Wheel key="period" label={en ? 'AM/PM' : '上午/下午'} count={2} cyclic={false} value={time.hour >= 12 ? 1 : 0} format={periodText}
      onChange={(next) => patch({ hour: time.hour % 12 + next * 12 })} />
  ) : null
  return (
    <Popover open={open} onOpenChange={(next, details) => { if (next) setOpen(true); else finish(details.reason !== 'escape-key') }}>
      <PopoverTrigger
        className={cn(selectTriggerVariants({ size: 'sm' }), 'w-auto min-w-16 justify-center tabular-nums')}
        aria-label={`${label} ${clock.format(new Date(2000, 0, 1, time.hour, time.minute))}`}
        data-testid={testId}
        data-value={draft}
      >
        {twelve ? clock.format(new Date(2000, 0, 1, time.hour, time.minute)) : formatClock(time)}
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        padding="none"
        aria-label={label}
        testId={testId ? `${testId}-wheel` : undefined}
        initialFocus={hourColumn}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          event.stopPropagation()
          finish(true)
        }}
      >
        <div className="ui-time-wheel" data-twelve={twelve || undefined}>
          {periodFirst ? period : null}
          <Wheel label={en ? 'Hour' : '时'} count={24} value={time.hour} format={twelve ? hour12Text : hour24Text} columnRef={hourColumn}
            onChange={(hour) => patch({ hour })} onDigit={(digit) => typeInto('hour', digit)} />
          <span className="ui-time-wheel__colon" aria-hidden="true">:</span>
          <Wheel label={en ? 'Minute' : '分'} count={60} value={time.minute} format={minuteText}
            onChange={(minute) => patch({ minute })} onDigit={(digit) => typeInto('minute', digit)} />
          {periodFirst ? null : period}
        </div>
      </PopoverPopup>
    </Popover>
  )
}
