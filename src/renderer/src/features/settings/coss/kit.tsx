import '../../../ui-coss/coss.css'
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { Button } from '../../../ui-coss/button'
import { Frame, FramePanel } from '../../../ui-coss/frame'
import { Input } from '../../../ui-coss/input'
import { SegmentedControl, SegmentedControlItem } from '../../../ui-coss/segmented-control'
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '../../../ui-coss/select'
import { Slider } from '../../../ui-coss/slider'
import { Switch } from '../../../ui-coss/switch'
import { cn } from '../../../ui-coss/cn'
import { ChevronRight } from '../../../ui/icons'
import { getSettingReveal, settingSelector, subscribeSettingReveal } from '../search/search-model'

// 设置页统一版式（coss ui）：一组设置 = 一个 Frame；一行 = 左侧标签和说明 + 右侧固定 240px 控件列。
// 开关和按钮靠右；下拉、分段、输入框、滑块占满控件列。子选项跟在父行里，父项关闭时收起（inert，搜索仍能定位）。

export { Button }

export function SettingsCard({
  title,
  description,
  settingId,
  testId,
  children
}: {
  title?: ReactNode
  description?: ReactNode
  settingId?: string
  testId?: string
  children: ReactNode
}): ReactElement {
  return (
    <section className="flex flex-col gap-2" data-coss="" data-setting-id={settingId} data-testid={testId}>
      {title != null || description != null ? (
        <header className="flex flex-col gap-0.5 px-1">
          {title != null ? <h3 className="m-0 font-semibold text-foreground text-sm">{title}</h3> : null}
          {description != null ? <p className="m-0 text-muted-foreground text-xs">{description}</p> : null}
        </header>
      ) : null}
      <Frame>
        <FramePanel className="divide-y divide-border p-0">{children}</FramePanel>
      </Frame>
    </section>
  )
}

function Reveal({ open, children }: { open: boolean; children: ReactNode }): ReactElement {
  return (
    <div
      className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-200 data-open:grid-rows-[1fr] motion-reduce:transition-none"
      data-open={open ? '' : undefined}
      data-setting-rows-continue=""
      inert={!open}
      aria-hidden={!open}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  )
}

export function SettingsLine({
  label,
  description,
  settingId,
  control,
  fill,
  block,
  sub,
  subOpen = true,
  demo
}: {
  label: ReactNode
  description?: ReactNode
  settingId?: string
  control?: ReactNode
  fill?: boolean
  block?: boolean
  sub?: ReactNode
  subOpen?: boolean
  /** 演示这个选项效果的小动画（coss/demos.tsx），鼠标移进这一行时重播 */
  demo?: ReactNode
}): ReactElement {
  const [replay, setReplay] = useState(0)
  return (
    <div
      className="px-4 py-3 transition-[background-color] duration-500 first:rounded-t-[inherit] last:rounded-b-[inherit] data-flash:bg-accent"
      data-setting-id={settingId}
      onPointerEnter={demo != null ? () => setReplay((n) => n + 1) : undefined}
    >
      <div className={cn('grid items-center gap-x-6 gap-y-2', block ? 'grid-cols-1' : 'grid-cols-[minmax(0,1fr)_240px]')}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="font-medium text-foreground text-sm">{label}</div>
          {description != null ? <div className="text-muted-foreground text-xs">{description}</div> : null}
          {demo != null ? <div key={replay}>{demo}</div> : null}
        </div>
        {control != null ? <div className={cn('flex min-w-0 items-center', fill || block ? '*:w-full' : 'justify-end gap-2')}>{control}</div> : null}
      </div>
      {sub != null ? (
        <Reveal open={subOpen}>
          <div className="ms-0.5 mt-3 flex flex-col gap-3 border-border border-s-2 ps-4">{sub}</div>
        </Reveal>
      ) : null}
    </div>
  )
}

export function SettingsSubLine({
  label,
  description,
  settingId,
  control,
  fill
}: {
  label: ReactNode
  description?: ReactNode
  settingId?: string
  control: ReactNode
  fill?: boolean
}): ReactElement {
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)_222px] items-center gap-x-6 rounded-md transition-[background-color] duration-500 data-flash:bg-accent"
      data-setting-id={settingId}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="text-foreground text-sm">{label}</div>
        {description != null ? <div className="text-muted-foreground text-xs">{description}</div> : null}
      </div>
      <div className={cn('flex min-w-0 items-center', fill ? '*:w-full' : 'justify-end gap-2')}>{control}</div>
    </div>
  )
}

export function SettingsBlockSubLine({ label, settingId, children }: { label: ReactNode; settingId?: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col gap-2 rounded-md transition-[background-color] duration-500 data-flash:bg-accent" data-setting-id={settingId}>
      <div className="flex items-baseline gap-2 text-foreground text-sm">{label}</div>
      {children}
    </div>
  )
}

export function SettingsFold({ label, summary, testId, children }: { label: ReactNode; summary?: ReactNode; testId?: string; children: ReactNode }): ReactElement {
  const [open, setOpen] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const bodyId = useId()
  const reveal = useSyncExternalStore(subscribeSettingReveal, getSettingReveal, getSettingReveal)
  useEffect(() => {
    if (reveal && body.current?.querySelector(settingSelector(reveal.id))) setOpen(true)
  }, [reveal])
  return (
    <div className="flex flex-col gap-2" data-coss="">
      <Button
        variant="ghost"
        size="sm"
        className="-ms-2 self-start text-muted-foreground hover:text-foreground"
        aria-expanded={open}
        aria-controls={bodyId}
        data-testid={testId}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden="true" />
        <span className="font-semibold">{label}</span>
        {summary != null ? <span className="font-normal">{summary}</span> : null}
      </Button>
      <Reveal open={open}>
        <div className="flex flex-col gap-6 pt-1" id={bodyId} ref={body}>
          {children}
        </div>
      </Reveal>
    </div>
  )
}

export function SettingsSwitch({
  label,
  checked,
  disabled,
  testId,
  onChange
}: {
  label: string
  checked: boolean
  disabled?: boolean
  testId?: string
  onChange: (on: boolean) => void
}): ReactElement {
  return (
    <span className="inline-flex" data-testid={testId}>
      <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={(on) => onChange(on)} />
    </span>
  )
}

export interface ChoiceOption<T extends string = string> {
  value: T
  label: string
  testId?: string
}

// 2–3 个短选项用分段控件；4 个以上或文字长的用 SettingsSelect
export function SettingsSegmented<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange
}: {
  label: string
  value: T
  options: readonly ChoiceOption<T>[]
  disabled?: boolean
  onChange: (value: T) => void
}): ReactElement {
  return (
    <SegmentedControl
      aria-label={label}
      className="w-full"
      size="sm"
      render={<RadioGroup value={value} disabled={disabled} onValueChange={(next) => onChange(next as T)} />}
    >
      {options.map((option) => (
        <SegmentedControlItem key={option.value} className="grow" render={<Radio.Root value={option.value} data-testid={option.testId} />}>
          {option.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  )
}

export function SettingsSelect<T extends string>({
  label,
  value,
  options,
  disabled,
  testId,
  onChange
}: {
  label: string
  value: T
  options: readonly ChoiceOption<T>[]
  disabled?: boolean
  testId?: string
  onChange: (value: T) => void
}): ReactElement {
  return (
    <Select items={options} value={value} disabled={disabled} onValueChange={(next) => { if (next != null) onChange(next as T) }}>
      <SelectTrigger aria-label={label} size="sm" data-testid={testId}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} data-testid={option.testId}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  )
}

export function SettingsText({
  label,
  value,
  placeholder,
  maxLength,
  disabled,
  testId,
  onChange,
  onCommit
}: {
  label: string
  value: string
  placeholder?: string
  maxLength?: number
  disabled?: boolean
  testId?: string
  onChange: (value: string) => void
  onCommit: () => void
}): ReactElement {
  return (
    <span className="inline-flex" data-testid={testId}>
      <Input
        size="sm"
        aria-label={label}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={disabled}
        onValueChange={(next) => onChange(next)}
        onBlur={(_event: FocusEvent<HTMLInputElement>) => onCommit()}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
        }}
      />
    </span>
  )
}

export function SettingsSlider({
  label,
  value,
  min,
  max,
  step,
  disabled,
  testId,
  format,
  onChange,
  onChangeEnd
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  disabled?: boolean
  testId?: string
  format: (value: number) => string
  onChange: (value: number) => void
  onChangeEnd: (value: number) => void
}): ReactElement {
  const first = (next: number | readonly number[]): number => (typeof next === 'number' ? next : next[0] ?? 0)
  return (
    <div className="flex items-center gap-3" data-testid={testId} data-no-peek>
      <Slider
        className="min-w-0 flex-1"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onValueChange={(next) => onChange(first(next))}
        onValueCommitted={(next) => onChangeEnd(first(next))}
      />
      <output className="w-10 shrink-0 text-right text-muted-foreground text-xs tabular-nums">{format(value)}</output>
    </div>
  )
}

// Mentha 三种提醒之一：行内提示，挂在出问题的那一行下面
export function SettingsInlineAlert({ children }: { children: ReactNode }): ReactElement {
  return (
    <span role="alert" className="mt-1 flex items-center gap-1.5 text-destructive-foreground text-xs">
      <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
      {children}
    </span>
  )
}
