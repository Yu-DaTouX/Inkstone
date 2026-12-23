import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { ConfirmDialog } from '../../ui-coss/form-dialogs'
import { generalText } from '../settings/general/general-text'
import { pendingPermissionMode, subscribePermissionConfirm } from './permission-change'
import { cancelPendingPermissionMode, confirmPendingPermissionMode } from './request-permission'

export function PermissionAllConfirm(): ReactElement {
  const { lang } = useI18n()
  const text = generalText(lang)
  const pending = useSyncExternalStore(subscribePermissionConfirm, pendingPermissionMode)
  // 设置窗口自己会变模糊，叠在它上面时不再加遮罩
  const settingsOpen = useStore((s) => s.settingsOpen)
  const acquireOverlayBlocker = useStore((s) => s.acquireOverlayBlocker)
  const open = pending === 'all' || pending === 'open'
  // 关闭动画期间 pending 已清空，沿用刚才那一档的文字
  const [target, setTarget] = useState<'all' | 'open'>('all')
  if (open && pending !== target) setTarget(pending)

  useEffect(() => (open ? acquireOverlayBlocker('permission-all-confirm') : undefined), [open, acquireOverlayBlocker])

  return (
    <ConfirmDialog
      isOpen={open}
      onOpenChange={(next) => {
        if (!next) cancelPendingPermissionMode()
      }}
      title={target === 'open' ? text.securityOpenConfirmTitle : text.securityAllConfirmTitle}
      description={target === 'open' ? text.securityOpenConfirmBody : text.securityAllConfirmBody}
      tone="danger"
      scrim={!settingsOpen}
      cancelLabel={text.cancel}
      confirmLabel={text.securityAllConfirmContinue}
      confirmTestId="v3-security-all-confirm"
      cancelTestId="permission-all-cancel"
      data-testid="permission-all-confirm"
      onConfirm={confirmPendingPermissionMode}
    />
  )
}
