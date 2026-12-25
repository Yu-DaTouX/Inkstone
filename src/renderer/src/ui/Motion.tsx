import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type UIEvent
} from 'react'
import { cx } from './cx'
import { usePresence } from './motion-hooks'
import { compensatedScrollTop, condenseStep } from './motion-model'
import './Motion.css'

export interface ExpandProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  open: boolean
  children?: ReactNode
  keepMounted?: boolean
  // 开合由运行状态驱动（不是用户点的）时为 true，高度与透明度按 dur-3 线性滑过；用户点击的开合用 dur-2，两者都进出对称
  glide?: boolean
}

export const Expand = forwardRef<HTMLDivElement, ExpandProps>(function Expand({ open, keepMounted = false, glide = false, className, children, ...rest }, ref) {
  const presence = usePresence(open, { exit: glide ? '3' : '2' })
  const kept = useRef<ReactNode>(children)
  if (open) kept.current = children
  const content = open ? children : presence.present || keepMounted ? kept.current : null
  return (
    <div {...rest} ref={ref} className={cx('ui-expand', className)} data-open={open ? '' : undefined} data-glide={glide ? '' : undefined} inert={!open}>
      <div className="ui-expand__clip">{content}</div>
    </div>
  )
})

export interface CondensingHeaderState {
  condensed: boolean
  scopeKey: string
  foldRef: (node: HTMLDivElement | null) => void
  compactRef: (node: HTMLDivElement | null) => void
  onScrollCapture: (event: UIEvent<HTMLElement>) => void
  reset: (key?: string) => void
}

export interface CondensingHeaderOptions {
  enterSlack?: number
  exitAt?: number
  accept?: (scroller: HTMLElement) => boolean
}

export function useCondensingHeader(scopeKey: string, { enterSlack, exitAt, accept }: CondensingHeaderOptions = {}): CondensingHeaderState {
  const [memory, setMemory] = useState<Readonly<Record<string, boolean>>>({})
  const condensed = memory[scopeKey] ?? false
  const fold = useRef<HTMLDivElement | null>(null)
  const compact = useRef<HTMLDivElement | null>(null)
  const lastTop = useRef(new WeakMap<HTMLElement, number>())
  const compensation = useRef<{ key: string; scroller: HTMLElement; top: number; anchor: number } | null>(null)

  useLayoutEffect(() => {
    const pending = compensation.current
    if (!pending) return
    compensation.current = null
    if (!condensed || pending.key !== scopeKey || !pending.scroller.isConnected) return
    const target = compensatedScrollTop(pending.top, pending.anchor, pending.scroller.getBoundingClientRect().top)
    pending.scroller.scrollTop = target
    lastTop.current.set(pending.scroller, pending.scroller.scrollTop)
  }, [condensed, scopeKey])

  const foldRef = useCallback((node: HTMLDivElement | null) => {
    fold.current = node
  }, [])
  const compactRef = useCallback((node: HTMLDivElement | null) => {
    compact.current = node
  }, [])

  const onScrollCapture = (event: UIEvent<HTMLElement>): void => {
    const scroller = event.target
    if (!(scroller instanceof HTMLElement)) return
    if (fold.current?.contains(scroller) || compact.current?.contains(scroller)) return
    if (accept && !accept(scroller)) return
    const top = scroller.scrollTop
    const before = lastTop.current.get(scroller)
    lastTop.current.set(scroller, top)
    if (before === top) return
    const step = condenseStep({
      condensed,
      top,
      foldHeight: fold.current?.scrollHeight ?? 0,
      compactHeight: compact.current?.scrollHeight ?? 0,
      enterSlack,
      exitAt
    })
    if (step.condensed === condensed) return
    compensation.current = step.scrollTo === null ? null : { key: scopeKey, scroller, top, anchor: scroller.getBoundingClientRect().top }
    setMemory((current) => ({ ...current, [scopeKey]: step.condensed }))
  }

  const reset = (key = scopeKey): void => {
    setMemory((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  return { condensed, scopeKey, foldRef, compactRef, onScrollCapture, reset }
}

export interface CondensingHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  state: CondensingHeaderState
  compact: ReactNode
  children: ReactNode
}

export function CondensingHeader({ state, compact, className, children, ...rest }: CondensingHeaderProps): ReactElement {
  return (
    <div {...rest} className={cx('ui-condense', className)} data-condensed={state.condensed ? '' : undefined}>
      <div className="ui-condense__row" data-part="compact">
        <div ref={state.compactRef} className="ui-condense__clip" inert={!state.condensed}>
          {compact}
        </div>
      </div>
      <div className="ui-condense__row" data-part="full">
        <div ref={state.foldRef} className="ui-condense__clip" inert={state.condensed}>
          {children}
        </div>
      </div>
    </div>
  )
}
