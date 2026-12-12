import type { HTMLAttributes } from 'react'
import { cx } from './cx'

/* 对话框底部按钮区：只排按钮。对话框本身已换成 coss（ui-coss/dialog、ui-coss/form-dialogs），这里只留旧样式类给分支树这类内联面板用。 */
export interface DialogFooterProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'bar' | 'bare'
  align?: 'end' | 'between'
}

export function DialogFooter({ variant = 'bare', align = 'end', className, ...rest }: DialogFooterProps) {
  return (
    <div
      {...rest}
      className={cx('ui-dialog__footer', `ui-dialog__footer--${variant}`, className)}
      data-align={align === 'between' ? 'between' : undefined}
    />
  )
}
