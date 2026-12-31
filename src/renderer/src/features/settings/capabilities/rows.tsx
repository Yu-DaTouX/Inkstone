import { Children, Fragment, type ComponentType, type ReactElement, type ReactNode } from 'react'
import { Badge, Button, SettingsAlert, SettingsCard, SettingsEmpty, SettingsLine } from '../coss/kit'
import { cn } from '../../../ui-coss/cn'
import { ExternalLink } from '../../../ui/icons'

// 能力页（技能、扩展、插件市场）的 coss 版式：一组 = SettingsCard，一项 = SettingsLine。
// 每项最多两行：名称（加状态徽标）+ 一行说明，说明过长时截断，悬停看全文。
// 行内操作用带提示的图标按钮，只有主操作（安装、选用）保留文字。

export function Panel({ children, label }: { children: ReactNode; label: string }): ReactElement {
  return (
    <section className="flex flex-col gap-6" aria-label={label} data-coss="">
      {children}
    </section>
  )
}

export function Group({
  title,
  desc,
  actions,
  settingId,
  testId,
  children
}: {
  title: string
  desc?: ReactNode
  actions?: ReactNode
  settingId?: string
  testId?: string
  children: ReactNode
}): ReactElement {
  return (
    <SettingsCard title={title} description={desc} actions={actions} settingId={settingId} testId={testId}>
      {children}
    </SettingsCard>
  )
}

/** 卡片里的一个分组（如技能来源）：一条浅色标题带 + 若干行 */
export function SubGroup({ title, testId, children }: { title: string; testId?: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col divide-y divide-border" data-testid={testId}>
      <h4 className="m-0 bg-muted/40 px-4 py-1.5 font-medium text-muted-foreground text-xs">{title}</h4>
      {children}
    </div>
  )
}

export type EntryMetaPart = ReactNode | false | null | undefined

function trimSentenceEnd(part: string): string {
  return part.replace(/[。.]\s*$/, '')
}

function joinsWithoutSeparator(part: ReactNode): boolean {
  return typeof part === 'string' && /^[（(]/.test(part)
}

export function Entry({
  name,
  nameTitle,
  href,
  hrefTestId,
  badge,
  control,
  meta,
  metaTitle,
  actions,
  children,
  testId,
  settingId,
  full
}: {
  name: ReactNode
  nameTitle?: string
  /** 名称本身做成外链（源码、主页），省掉单独的「源码」按钮 */
  href?: string
  hrefTestId?: string
  badge?: ReactNode
  control?: ReactNode
  meta?: readonly EntryMetaPart[]
  metaTitle?: string
  actions?: ReactNode
  children?: ReactNode
  testId?: string
  settingId?: string
  /** 下载确认、权限、隐私、落盘路径等必须读完的说明：完整显示，长路径可断行 */
  full?: boolean
}): ReactElement {
  const parts = (meta ?? []).filter((part) => part !== false && part !== null && part !== undefined && part !== '')
  const title = metaTitle ?? (parts.every((part) => typeof part === 'string')
    ? parts.map((part, index) => (index < parts.length - 1 ? trimSentenceEnd(part as string) : part)).join(' · ')
    : undefined)
  const description = parts.length > 0 ? (
    <span className={full ? 'block text-balance [overflow-wrap:anywhere]' : 'line-clamp-2 text-balance'} title={title}>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && !joinsWithoutSeparator(part) ? <span aria-hidden="true"> · </span> : null}
          {index < parts.length - 1 && typeof part === 'string' ? trimSentenceEnd(part) : part}
        </Fragment>
      ))}
    </span>
  ) : undefined
  // 状态标识放在右侧控件列的最左边：整页每一行的标识都从同一条竖线开始，和名字长短无关
  const hasBadge = badge != null && badge !== false
  const side = hasBadge || actions != null || control != null ? (
    <span className="flex w-full min-w-0 items-center gap-1">
      {hasBadge ? <span className="flex min-w-0 items-center gap-1" data-entry-badge="">{badge}</span> : null}
      <span className="ms-auto flex shrink-0 items-center gap-1">
        {actions}
        {control != null ? <span className="ms-1 inline-flex">{control}</span> : null}
      </span>
    </span>
  ) : undefined
  const body = Children.toArray(children).length > 0 ? children : undefined
  return (
    <SettingsLine
      testId={testId}
      settingId={settingId}
      label={
        <span className="flex min-w-0 items-center gap-2">
          {href ? (
            <a
              href={href}
              className="group/link inline-flex min-w-0 items-center gap-1 text-foreground no-underline hover:underline focus-visible:underline"
              title={nameTitle ?? href}
              data-testid={hrefTestId}
              onClick={(event) => {
                event.preventDefault()
                void window.yan.browser.openExternal(href)
              }}
            >
              <span className="truncate">{name}</span>
              <ExternalLink className="size-3 shrink-0 opacity-0 transition-opacity group-hover/link:opacity-60 group-focus-visible/link:opacity-60 motion-reduce:transition-none" aria-hidden="true" />
            </a>
          ) : (
            <span className="truncate" title={nameTitle}>{name}</span>
          )}
        </span>
      }
      description={description}
      control={side}
      fill={hasBadge}
      body={body}
      data={{ meta: parts.length > 0 ? '1' : '0' }}
    />
  )
}

/** 一行里放不下说明和控件时用：整行一块内容（如路径、结果） */
export function Item({ children, testId, settingId }: { children: ReactNode; testId?: string; settingId?: string }): ReactElement {
  return (
    <div className="flex flex-col gap-2 px-4 py-3" data-testid={testId} data-setting-id={settingId} data-setting-row="">
      {children}
    </div>
  )
}

export function Actions({ children }: { children: ReactNode }): ReactElement {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>
}

export function Meta({ children, title, clamp, testId }: { children: ReactNode; title?: string; clamp?: boolean; testId?: string }): ReactElement {
  return (
    <p className={cn('m-0 text-muted-foreground text-xs', clamp ? 'line-clamp-2' : 'break-words')} title={title} data-testid={testId}>
      {children}
    </p>
  )
}

/** 提醒：caution 是黄色提示框，其余是一行灰字 */
export function Note({ children, tone }: { children: ReactNode; tone?: 'caution' }): ReactElement {
  if (tone === 'caution') return <SettingsAlert tone="warning">{children}</SettingsAlert>
  return (
    <p className="m-0 text-muted-foreground text-xs" role="note">
      {children}
    </p>
  )
}

export function Warn({ children, testId }: { children: ReactNode; testId?: string }): ReactElement {
  return <SettingsAlert tone="error" testId={testId}>{children}</SettingsAlert>
}

/** 操作成功后的一行结果，绿色圆点 + 文字 */
export function Done({ children, testId }: { children: ReactNode; testId?: string }): ReactElement {
  return (
    <p className="m-0 flex items-center gap-1.5 text-muted-foreground text-xs" role="status" data-testid={testId}>
      <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
      {children}
    </p>
  )
}

/** 卡片里的空状态，和行一样有内边距 */
export function Empty({ children, testId }: { children: ReactNode; testId?: string }): ReactElement {
  return (
    <div className="px-4 py-3">
      <SettingsEmpty testId={testId}>{children}</SettingsEmpty>
    </div>
  )
}

export type StatusTone = 'ok' | 'warn' | 'fail' | 'neutral'

const BADGE_VARIANT = { ok: 'success', warn: 'warning', fail: 'error', neutral: 'secondary' } as const

export function StatusBadge({ tone, children, testId }: { tone: StatusTone; children: ReactNode; testId?: string }): ReactElement {
  return (
    <Badge variant={BADGE_VARIANT[tone]} size="sm" data-testid={testId}>
      {children}
    </Badge>
  )
}

type IconComponent = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>

/** 行内图标按钮：名称写进 aria-label 和悬停提示；busy 时图标转圈（减少动态效果时不转） */
export function IconAction({
  label,
  icon: Icon,
  onClick,
  disabled,
  busy,
  pressed,
  expanded,
  danger,
  escCancel,
  testId
}: {
  label: string
  icon: IconComponent
  onClick: () => void
  disabled?: boolean
  busy?: boolean
  pressed?: boolean
  expanded?: boolean
  danger?: boolean
  /** 表单的「取消」：按 Esc 等于点它 */
  escCancel?: boolean
  testId?: string
}): ReactElement {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-busy={busy || undefined}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      data-esc-cancel={escCancel ? '' : undefined}
      className={danger ? 'hover:text-destructive-foreground' : undefined}
    >
      <Icon className={busy ? 'size-3.5 animate-spin motion-reduce:animate-none' : 'size-3.5'} aria-hidden="true" />
    </Button>
  )
}

/** 行的主操作（安装、选用），保留文字 */
export function MainAction({
  children,
  onClick,
  disabled,
  loading,
  testId,
  icon: Icon
}: {
  children: ReactNode
  onClick: () => void
  disabled?: boolean
  loading?: boolean
  testId?: string
  icon?: IconComponent
}): ReactElement {
  return (
    <Button variant="outline" size="sm" disabled={disabled} loading={loading} onClick={onClick} data-testid={testId}>
      {Icon ? <Icon className="size-3.5" aria-hidden="true" /> : null}
      {children}
    </Button>
  )
}

export function ListSkeleton({ rows = 3 }: { rows?: number }): ReactElement {
  return (
    <div className="flex flex-col divide-y divide-border" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div className="flex flex-col gap-2 px-4 py-3" key={index}>
          <span className="h-3.5 w-40 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <span className="h-3 w-64 animate-pulse rounded bg-muted/70 motion-reduce:animate-none" />
        </div>
      ))}
    </div>
  )
}

/** 原始输出（日志、命令输出），等宽小字，可滚动 */
export function Raw({ children, testId }: { children: ReactNode; testId?: string }): ReactElement {
  return (
    <pre className="m-0 max-h-60 overflow-auto rounded-lg bg-muted/50 p-3 font-mono text-xs select-text whitespace-pre-wrap break-all" data-testid={testId}>
      {children}
    </pre>
  )
}

/** 多行输入（启动参数、环境变量）：外观同 coss 输入框，等宽字 */
export function TextBox({
  label,
  value,
  onChange,
  disabled,
  rows = 3,
  placeholder,
  testId
}: {
  label: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  rows?: number
  placeholder?: string
  testId?: string
}): ReactElement {
  return (
    <textarea
      aria-label={label}
      value={value}
      rows={rows}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
      onChange={(event) => onChange(event.target.value)}
      data-testid={testId}
      className="w-full min-w-0 resize-y rounded-lg border border-input bg-background px-2.5 py-1.5 font-mono text-foreground text-xs outline-none transition-shadow placeholder:text-muted-foreground/72 focus-visible:border-ring focus-visible:shadow-(--ring-focus) forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-offset-1 forced-colors:focus-visible:outline-[Highlight] disabled:opacity-64 motion-reduce:transition-none dark:bg-input/32"
    />
  )
}
