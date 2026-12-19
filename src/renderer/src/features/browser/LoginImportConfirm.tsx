import type { JSX } from 'react'
import { ConfirmDialog } from '../../ui-coss/form-dialogs'
import type { BrowserText } from './browser-text'
import type { LoginImport } from './use-login-import'

/** 一键导入登录态前的二次确认：默认焦点在取消上 */
export function LoginImportConfirm({ text, login }: { text: BrowserText; login: Pick<LoginImport, 'pendingSource' | 'confirmImport' | 'cancelImport'> }): JSX.Element {
  return (
    <ConfirmDialog
      isOpen={login.pendingSource !== null}
      onOpenChange={(open) => {
        if (!open) login.cancelImport()
      }}
      title={text.importConfirmTitle}
      description={text.importConfirmBody}
      cancelLabel={text.cancel}
      confirmLabel={text.importConfirmAction}
      tone="danger"
      onConfirm={() => void login.confirmImport()}
      confirmTestId="browser-import-confirm-ok"
      cancelTestId="browser-import-confirm-cancel"
      data-testid="browser-import-confirm"
    />
  )
}
