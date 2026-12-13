import { useEffect, useRef, useState, type JSX, type RefObject } from 'react'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { Menu } from '../../ui-coss/menu'
import { ConfirmDialog } from '../../ui-coss/form-dialogs'
import { leaveSessionAfter } from './session-advance'
import { deleteSessionWithUndo } from './session-undo-toast'
import { v3Text } from '../../app/v3-text'
import type { SessionSummary } from '../../../../shared/ipc'
import { markSessionRunsSeen } from '../../state/use-current-runs-seen'
import { SessionMenuContent } from './SessionMenuContent'
import { exportSessionFromMenu } from './session-transfer-actions'
import { isSessionExportFormat } from '../../../../shared/session-transfer'
import { useSessionWatch } from '../../state/session-watch'

// 菜单和子菜单收起动画结束前不弹确认框、不还焦点
const MENU_LAYERS = '.ui-popover, [data-slot="menu-popup"]'

// 菜单收起时会把焦点还给会话行；改名框若先拿到焦点会被立刻夺走并按失焦提交
function afterMenuLayers(run: () => void): void {
  let idle = 0
  const settle = (): void => {
    idle = document.querySelector(MENU_LAYERS) ? 0 : idle + 1
    if (idle < 2) {
      requestAnimationFrame(settle)
      return
    }
    run()
  }
  requestAnimationFrame(settle)
}

export type MenuKey = `move:${string}` | `export:${string}` | 'rename' | 'pin' | 'archive' | 'title' | 'reveal' | 'delete' | 'unread' | 'share'

export interface SessionMenuProps {
  item: SessionSummary
  title: string
  isCurrent: boolean
  anchor: RefObject<HTMLElement | null>
  pointAnchor?: RefObject<HTMLElement | null> | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
  onRename: () => void
}

export function SessionMenu({ item, title, isCurrent, anchor, pointAnchor, open, onOpenChange, onRename }: SessionMenuProps): JSX.Element {
  const { lang } = useI18n()
  const text = v3Text(lang)
  const t = useT()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const dialogOpen = confirmDelete
  const [dialogReady, setDialogReady] = useState(false)
  useEffect(() => {
    setDialogReady(false)
    if (!dialogOpen || open) return
    let frame = 0
    let idle = 0
    const settle = (): void => {
      idle = document.querySelector(MENU_LAYERS) ? 0 : idle + 1
      if (idle < 2) {
        frame = requestAnimationFrame(settle)
        return
      }
      setDialogReady(true)
    }
    frame = requestAnimationFrame(settle)
    return () => cancelAnimationFrame(frame)
  }, [dialogOpen, open])
  const hadDialog = useRef(false)
  useEffect(() => {
    const restore = hadDialog.current && !dialogOpen
    hadDialog.current = dialogOpen
    if (!restore) return
    let frame = 0
    let idle = 0
    const focus = (): void => {
      idle = document.querySelector(`[role="dialog"], ${MENU_LAYERS}`) ? 0 : idle + 1
      if (idle < 2) {
        frame = requestAnimationFrame(focus)
        return
      }
      anchor.current?.querySelector<HTMLElement>('.v3-row')?.focus()
    }
    frame = requestAnimationFrame(focus)
    return () => cancelAnimationFrame(frame)
  }, [dialogOpen, anchor])

  const run = (key: MenuKey): void => {
    const store = useStore.getState()
    if (key.startsWith('move:')) {
      const target = key.slice('move:'.length)
      void store.moveSession(item.id, target === 'global' ? null : target)
      return
    }
    if (key.startsWith('export:')) {
      const format = key.slice('export:'.length)
      if (isSessionExportFormat(format)) void exportSessionFromMenu(item.path, format, title, lang, t)
      return
    }
    switch (key) {
      case 'unread':
        if (item.markedUnread) {
          markSessionRunsSeen({ id: item.id, path: item.path })
          void store.setSessionMarkedUnread(item.id, false)
        } else {
          void store.setSessionMarkedUnread(item.id, true)
        }
        return
      case 'rename':
        afterMenuLayers(onRename)
        return
      case 'pin':
        void store.setSessionPinned(item.id, !item.pinned)
        return
      case 'archive':
        if (item.archivedAt) void store.setSessionArchived(item.id, false)
        else void leaveSessionAfter(item.path, () => store.setSessionArchived(item.id, true))
        return
      case 'title':
        void store.regenerateTitle(item.id)
        return
      case 'reveal':
        void window.yan.revealPath(item.path)
        return
      case 'share':
        useSessionWatch.getState().openShare(item.id, title)
        return
      case 'delete':
        setConfirmDelete(true)
    }
  }

  return (
    <>
      <Menu open={open} onOpenChange={onOpenChange}>
        {open ? <SessionMenuContent item={item} title={title} isCurrent={isCurrent} anchor={anchor} pointAnchor={pointAnchor} open={open} onOpenChange={onOpenChange} onRename={onRename} onAction={run} /> : null}
      </Menu>

      <ConfirmDialog
        isOpen={confirmDelete && dialogReady}
        onOpenChange={setConfirmDelete}
        title={text.deleteConfirmTitle}
        description={text.deleteConfirmBody.replace('{name}', title)}
        cancelLabel={text.cancel}
        confirmLabel={text.deleteConfirm}
        tone="danger"
        onConfirm={() => void deleteSessionWithUndo(item.path, title, t)}
        confirmTestId="v3-session-delete-confirm"
        data-testid="v3-session-delete"
      />
    </>
  )
}
