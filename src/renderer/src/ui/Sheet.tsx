import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { popModal, pushModal } from '../lib/modalLayer'
import { cx } from './cx'
import './PanelTabs.css'

export interface SheetProps {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  label: string
  className?: string
  overlayClassName?: string
  testId?: string
  keepMounted?: boolean
  transitionMs?: number
  children: ReactNode
}

const AUTOFOCUS_SELECTORS = [
  '[data-autofocus]',
  '[role="tab"][aria-selected="true"]',
  'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), a[href]:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
]

function autofocusTarget(root: HTMLElement): HTMLElement | null {
  for (const selector of AUTOFOCUS_SELECTORS) {
    const found = root.querySelector<HTMLElement>(selector)
    if (found) return found
  }
  return null
}

function SheetModalToken() {
  const token = useRef(Symbol('ui-sheet'))
  useEffect(() => {
    const current = token.current
    pushModal(current)
    return () => popModal(current)
  }, [])
  return null
}

// 右侧滑出面板：底层是 coss（Base UI）对话框。keepMounted 时收起后内容留在页面里（预览、终端不重载），
// 只靠 data-open 切换显隐和滑动；打开时焦点落到 data-autofocus、选中的页签或第一个可聚焦元素，关上后回到原处。
export function Sheet({ isOpen, onOpenChange, label, className, overlayClassName, testId, keepMounted = false, transitionMs, children }: SheetProps) {
  const popupRef = useRef<HTMLDivElement | null>(null)
  // Base UI 收起后会加 hidden，而全局 [hidden] 是最早一层的 !important，后面的样式盖不过，会整块不排版、打开时没有滑入起点
  const retained = keepMounted ? { hidden: false } : undefined
  const style = transitionMs === undefined ? undefined : ({ '--ui-sheet-ms': `${transitionMs}ms` } as CSSProperties)
  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => onOpenChange(open)}>
      <DialogPrimitive.Portal keepMounted={keepMounted} data-react-aria-top-layer="">
        <DialogPrimitive.Viewport
          className={cx('ui-sheet-overlay', keepMounted && 'ui-sheet-overlay--retained', overlayClassName)}
          aria-hidden={keepMounted && !isOpen ? true : undefined}
          style={style}
          {...retained}
        >
          <DialogPrimitive.Popup
            {...retained}
            ref={popupRef}
            aria-label={label}
            aria-modal={isOpen ? true : undefined}
            data-testid={testId}
            className={cx('ui-sheet', keepMounted && 'ui-sheet--retained', className)}
            initialFocus={() => {
              const root = popupRef.current
              if (!root) return true
              const active = document.activeElement
              if (active instanceof HTMLElement && root.contains(active)) return active
              return autofocusTarget(root) ?? root
            }}
          >
            {isOpen ? <SheetModalToken /> : null}
            <div className="ui-sheet__dialog">{children}</div>
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
