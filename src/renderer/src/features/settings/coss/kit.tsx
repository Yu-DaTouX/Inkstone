import '../../../ui-coss/coss.css'
import './kit.css'
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { Button } from '../../../ui-coss/button'
import { Frame, FramePanel } from '../../../ui-coss/frame'
import { Input } from '../../../ui-coss/input'
import { Alert } from '../../../ui-coss/alert'
import { Badge } from '../../../ui-coss/badge'
import { Kbd, KbdGroup } from '../../../ui-coss/kbd'
import { Progress, ProgressIndicator, ProgressTrack } from '../../../ui-coss/progress'
import { SegmentedControl, SegmentedControlItem } from '../../../ui-coss/segmented-control'
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '../../../ui-coss/select'
import { Slider } from '../../../ui-coss/slider'
import { Switch } from '../../../ui-coss/switch'
import { cn } from '../../../ui-coss/cn'
import { ChevronRight, RotateCcw } from '../../../ui/icons'
import { getSettingReveal, isSettingRevealPending, settingSelector, subscribeSettingReveal } from '../search/search-model'

// 设置页统一版式（coss ui）：一组设置 = 一个 Frame；一行 = 左侧标签和说明 + 右侧控件列（列宽规则见 kit.css）。
// 开关和按钮靠右；下拉、分段、输入框、滑块占满控件列。子选项跟在父行里，父项关闭时收起（inert，搜索仍能定位）。

export { Badge, Button, Input }

export function SettingsCard({
  title,
  description,
  actions,
  settingId,
  testId,
  children
}: {
  title?: ReactNode
  description?: ReactNode
  /** 标题右侧的整组操作（如「全部恢复默认」） */
  actions?: ReactNode
  settingId?: string
  testId?: string
  children: ReactNode
}): ReactElement {
  return (
    <section className="flex flex-col gap-2" data-coss="" data-setting-id={settingId} data-testid={testId}>
      {title != null || description != null || actions != null ? (
        <header className="flex items-end gap-4 px-1">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {title != null ? <h3 className="m-0 font-semibold text-foreground text-sm">{title}</h3> : null}
            {description != null ? <p className="m-0 text-muted-foreground text-xs">{description}</p> : null}
          </div>
          {actions != null ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      <Frame>
        <FramePanel className="divide-y divide-border p-0">{children}</FramePanel>
      </Frame>
    </section>
  )
}

/** 展开收起的容器：高度与内容透明度同步线性变化、进出对称；收起时 inert；展开完才放开裁剪，搜索高亮能伸出子选项一点。
 *  搜索定位到里面的设置项时临时展开（不改父开关），换一次搜索或父项开合后照常收起。 */
export function SettingsReveal({ open, children }: { open: boolean; children: ReactNode }): ReactElement {
  const inner = useRef<HTMLDivElement>(null)
  const [peekRevision, setPeekRevision] = useState(0)
  const reveal = useSyncExternalStore(subscribeSettingReveal, getSettingReveal, getSettingReveal)
  useEffect(() => {
    setPeekRevision(0)
  }, [open])
  useEffect(() => {
    if (!open && reveal && isSettingRevealPending(reveal) && inner.current?.querySelector(settingSelector(reveal.id))) setPeekRevision(reveal.revision)
  }, [reveal, open])
  const shown = open || (peekRevision > 0 && reveal?.revision === peekRevision)
  return (
    <div
      className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-(--dur-2) ease-linear data-open:grid-rows-[1fr] [&>*]:opacity-0 [&>*]:transition-opacity [&>*]:duration-(--dur-2) [&>*]:ease-linear [&[data-open]>*]:opacity-100 [&[data-open]>*]:overflow-visible [&[data-open]>*]:[transition:opacity_var(--dur-2)_linear,overflow_0s_var(--dur-2)_allow-discrete]"
      data-open={shown ? '' : undefined}
      data-setting-rows-continue=""
      inert={!shown}
      aria-hidden={!shown}
    >
      <div className="min-h-0 overflow-hidden in-data-peek:overflow-visible" ref={inner}>
        {children}
      </div>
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
  demo,
  actions,
  body,
  testId,
  data
}: {
  label: ReactNode
  description?: ReactNode
  settingId?: string
  control?: ReactNode
  fill?: boolean
  block?: boolean
  sub?: ReactNode
  subOpen?: boolean
  /** 演示块（如回复详细度、字体预览），占满整行宽度，放在子选项下面 */
  demo?: ReactNode
  /** 一行里有两个以上一次性按钮时放这里：排在说明下方、左对齐，不挤进 240px 控件列 */
  actions?: ReactNode
  /** 占满整行宽度的内容（如配对二维码面板），放在说明和操作按钮下面 */
  body?: ReactNode
  testId?: string
  /** 额外的 data-* 属性（不带 data- 前缀），供测试读取行状态 */
  data?: Record<string, string>
}): ReactElement {
  const dataAttrs = data ? Object.fromEntries(Object.entries(data).map(([key, value]) => [`data-${key}`, value])) : undefined
  return (
    <div
      {...dataAttrs}
      data-testid={testId}
      className="px-4 py-3 first:rounded-t-[inherit] last:rounded-b-[inherit] data-peek:visible data-peek:rounded-(--r-box) data-peek:border-transparent data-peek:bg-card data-peek:shadow-(--shadow-pop-drop)"
      data-setting-id={settingId}
      data-setting-row=""
    >
      <div className={cn('min-h-9.5 items-center gap-x-6 gap-y-2', block ? 'grid grid-cols-1' : 'settings-line__grid')}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="font-medium text-foreground text-sm text-balance">{label}</div>
          {description != null ? <div className="text-muted-foreground text-xs text-balance">{description}</div> : null}
        </div>
        {control != null ? <div className={cn('flex min-w-0 items-center', fill || block ? '*:w-full' : 'justify-end gap-2')} data-setting-control="" data-fill={fill || undefined}>{control}</div> : null}
      </div>
      {actions != null ? <div className="mt-2.5 flex flex-wrap items-center gap-2">{actions}</div> : null}
      {body != null ? <div className="mt-3 flex flex-col gap-3">{body}</div> : null}
      {sub != null ? (
        <SettingsReveal open={subOpen}>
          <div className="ms-0.5 mt-3 flex flex-col gap-3 border-border border-s-2 ps-4">{sub}</div>
        </SettingsReveal>
      ) : null}
      {demo}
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
      className="settings-subline__grid min-h-9.5 items-center gap-x-6 gap-y-2 rounded-md data-peek:visible data-peek:-mx-3 data-peek:-my-2 data-peek:rounded-(--r-box) data-peek:bg-card data-peek:px-3 data-peek:py-2 data-peek:shadow-(--shadow-pop-drop)"
      data-setting-id={settingId}
      data-setting-row=""
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="text-foreground text-sm">{label}</div>
        {description != null ? <div className="text-muted-foreground text-xs">{description}</div> : null}
      </div>
      <div className={cn('flex min-w-0 items-center', fill ? '*:w-full' : 'justify-end gap-2')} data-setting-control="" data-fill={fill || undefined}>{control}</div>
    </div>
  )
}

export function SettingsBlockSubLine({ label, settingId, children }: { label: ReactNode; settingId?: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col gap-2 rounded-md" data-setting-id={settingId}>
      <div className="flex items-baseline gap-2 text-foreground text-sm">{label}</div>
      {children}
    </div>
  )
}

export function SettingsFold({ label, summary, settingId, testId, children }: { label: ReactNode; summary?: ReactNode; settingId?: string; testId?: string; children: ReactNode }): ReactElement {
  const [open, setOpen] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const bodyId = useId()
  const reveal = useSyncExternalStore(subscribeSettingReveal, getSettingReveal, getSettingReveal)
  useEffect(() => {
    if (reveal && (reveal.id === settingId || body.current?.querySelector(settingSelector(reveal.id)))) setOpen(true)
  }, [reveal, settingId])
  return (
    <div className="flex flex-col gap-2" data-coss="" data-setting-id={settingId}>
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
      <SettingsReveal open={open}>
        <div className="flex flex-col gap-6 pt-1" id={bodyId} ref={body}>
          {children}
        </div>
      </SettingsReveal>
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
    <span className="inline-flex" data-testid={testId} data-disabled={disabled ? 'true' : undefined}>
      <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={(on) => onChange(on)} />
    </span>
  )
}

export interface ChoiceOption<T extends string = string> {
  value: T
  label: string
  testId?: string
  /** 只在下拉列表里显示的前置图形（如色块） */
  icon?: ReactNode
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
            {option.icon != null ? <span className="flex items-center gap-2">{option.icon}{option.label}</span> : option.label}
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

export interface SettingsSliderReset {
  label: string
  onPress: () => void
  disabled?: boolean
  /** 已是默认值：按钮不显示但保留位置，拖动时滑轨不会变宽变窄 */
  hidden?: boolean
  testId?: string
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
  peek,
  reset,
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
  /** 拖动时设置窗口只留这一行，方便看外观的实时效果 */
  peek?: boolean
  reset?: SettingsSliderReset
  onChange: (value: number) => void
  onChangeEnd?: (value: number) => void
}): ReactElement {
  const first = (next: number | readonly number[]): number => (typeof next === 'number' ? next : next[0] ?? 0)
  return (
    <div className="flex items-center gap-3" data-testid={testId} data-no-peek={peek ? undefined : ''}>
      <Slider
        className="min-w-0 flex-1 **:data-[slot=slider-control]:min-w-0"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onValueChange={(next) => onChange(first(next))}
        onValueCommitted={(next) => onChangeEnd?.(first(next))}
      />
      {/* 数值列按最宽的「0.85 秒」「160ms」留宽，同列滑轨右缘才对齐 */}
      <output className="min-w-12 shrink-0 whitespace-nowrap text-right text-muted-foreground text-xs tabular-nums">{format(value)}</output>
      {reset ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn('-ms-1.5 shrink-0', reset.hidden && 'invisible')}
          aria-label={reset.label}
          aria-hidden={reset.hidden || undefined}
          tabIndex={reset.hidden ? -1 : undefined}
          disabled={reset.disabled || reset.hidden}
          data-testid={reset.hidden ? undefined : reset.testId}
          onClick={reset.onPress}
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  )
}

// Mentha 三种提醒之一：行内提示，挂在出问题的那一行下面
export function SettingsInlineAlert({ children, testId }: { children: ReactNode; testId?: string }): ReactElement {
  return (
    <span role="alert" className="mt-1 flex items-center gap-1.5 text-destructive-foreground text-xs" data-testid={testId}>
      <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
      {children}
    </span>
  )
}

// 只读的短值（版本号、连接状态），放在控件列右侧；长文本放进说明里
export function SettingsValue({ children, testId, status, count }: { children: ReactNode; testId?: string; status?: string; count?: number }): ReactElement {
  return (
    <span className="min-w-0 truncate text-muted-foreground text-sm tabular-nums" data-testid={testId} data-status={status} data-count={count}>
      {children}
    </span>
  )
}

// 路径、网址：等宽小字，可整段选中
export function SettingsPath({ children, testId }: { children: ReactNode; testId?: string }): ReactElement {
  return (
    <span className="block break-all font-mono text-xs select-text" data-testid={testId}>
      {children}
    </span>
  )
}

/** value 为 null 时是不确定进度 */
export function SettingsProgress({
  label,
  value,
  testId,
  stage,
  className
}: {
  label: string
  value: number | null
  testId?: string
  stage?: string
  className?: string
}): ReactElement {
  return (
    <Progress aria-label={label} value={value} className={cn('mt-2', className)} data-testid={testId} data-stage={stage}>
      <ProgressTrack className="h-1">
        <ProgressIndicator className="data-indeterminate:w-2/5 data-indeterminate:animate-progress-indeterminate motion-reduce:data-indeterminate:animate-none" />
      </ProgressTrack>
    </Progress>
  )
}

// Mentha 三种提醒之二：页面顶部的横幅，只用于整页的错误
export function SettingsAlert({ tone = 'error', testId, children }: { tone?: 'error' | 'warning' | 'info' | 'success'; testId?: string; children: ReactNode }): ReactElement {
  return (
    <div data-coss="">
      <Alert variant={tone} data-testid={testId}>
        <div className="text-foreground">{children}</div>
      </Alert>
    </div>
  )
}

export function SettingsEmpty({ children, testId }: { children: ReactNode; testId?: string }): ReactElement {
  return (
    <p className="m-0 text-muted-foreground text-sm" data-testid={testId}>
      {children}
    </p>
  )
}

// 同一类对象的列表（如允许目录）：每项一行，操作按钮常显在右侧
export function SettingsList({ testId, children }: { testId?: string; children: ReactNode }): ReactElement {
  return (
    <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-lg border p-0" data-testid={testId}>
      {children}
    </ul>
  )
}

export function SettingsListItem({ label, action, testId }: { label: ReactNode; action?: ReactNode; testId?: string }): ReactElement {
  return (
    <li className="flex min-h-10 items-center gap-3 py-1.5 ps-3 pe-1.5" data-testid={testId}>
      <span className="min-w-0 flex-1 break-all font-mono text-xs">{label}</span>
      {action}
    </li>
  )
}

/** inButton：放在按钮里时去掉底色，跟随按钮文字色 */
export function SettingsKeys({ keys, inButton, className }: { keys: readonly string[]; inButton?: boolean; className?: string }): ReactElement {
  return (
    <KbdGroup className={className}>
      {keys.map((key, index) => (
        <Kbd key={`${key}-${index}`} className={inButton ? 'bg-transparent px-0.5 text-inherit' : undefined}>{key}</Kbd>
      ))}
    </KbdGroup>
  )
}
