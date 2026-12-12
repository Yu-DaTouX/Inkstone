import { useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { popModal, pushModal } from '../lib/modalLayer'
import { cx } from './cx'
import { InputGroupVariantProvider } from './InputGroup'

export interface CommandSurfaceProps {
  isOpen?: boolean
  onOpenChange?: (isOpen: boolean) => void
  'aria-label': string
  width?: 'md' | 'lg'
  isDismissable?: boolean
  className?: string
  children: ReactNode
  'data-testid'?: string
}

function ModalToken() {
  const token = useRef(Symbol('ui-command'))
  useEffect(() => {
    const current = token.current
    pushModal(current)
    return () => popModal(current)
  }, [])
  return null
}

// 命令面板一类的浮层：底层是 coss（Base UI）的对话框，样式沿用 ui-command。
// 打开时焦点：里面有 autoFocus 的输入框就留在它上面，否则落在浮层本身（和以前一样，不落在第一个按钮上）。
export function CommandSurface({
  isOpen = true,
  onOpenChange,
  'aria-label': ariaLabel,
  width = 'md',
  isDismissable = true,
  className,
  children,
  'data-testid': testId
}: CommandSurfaceProps) {
  const popupRef = useRef<HTMLDivElement>(null)
  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => onOpenChange?.(open)} disablePointerDismissal={!isDismissable}>
      <DialogPrimitive.Portal data-react-aria-top-layer="">
        <DialogPrimitive.Viewport className="ui-command-overlay">
          <DialogPrimitive.Popup
            ref={popupRef}
            aria-label={ariaLabel}
            className={cx('ui-command', `ui-command--${width}`, className)}
            data-testid={testId}
            initialFocus={() => {
              const popup = popupRef.current
              const active = document.activeElement
              return popup && active instanceof HTMLElement && popup.contains(active) ? active : popup
            }}
          >
            <ModalToken />
            <div className="ui-command__dialog">{children}</div>
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

export function CommandSurfacePanel({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('ui-command', 'ui-command--inline', className)} />
}

export function CommandSurfaceHeader({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  // 表头里的搜索框和面板连成一体，不要输入框自己的边框
  return (
    <div {...rest} className={cx('ui-command__head', className)}>
      <InputGroupVariantProvider variant="bare">{children}</InputGroupVariantProvider>
    </div>
  )
}

export function CommandSurfaceBody({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('ui-command__body', className)} />
}

export function CommandSurfaceFooter({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('ui-command__foot', className)} />
}
