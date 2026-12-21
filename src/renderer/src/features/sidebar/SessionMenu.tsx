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
import { usePresence } from '../../ui/motion-hooks'

interface PendingAction {
  kind: 'rename' | 'delete'
  id: string
  generation: number
  row: HTMLElement | null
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
  // 菜单内容等退场播完再卸载；每行都有一个菜单，关着时不挂载内容
  const menuPresence = usePresence(open, { exit: '2' })
  // 菜单（含子菜单）退场播完、内容卸载后才弹确认框或进入改名：否则菜单收起时的焦点归还会夺走它们的焦点
  const menuSettled = !open && !menuPresence.present
  // 改名与删除互斥，只留一个待执行动作；每次打开菜单换代，旧一代的动作和焦点目标一并作废
  const generation = useRef(0)
  const [pending, setPending] = useState<PendingAction | null>(null)
  useEffect(() => {
    if (!open) return
    generation.current += 1
    setPending(null)
  }, [open])
  const live = (action: PendingAction | null): action is PendingAction => !!action && action.generation === generation.current && action.id === item.id
  const renameRef = useRef(onRename)
  renameRef.current = onRename
  useEffect(() => {
    if (!menuSettled || pending?.kind !== 'rename') return
    // 等一帧让底座把焦点还完；卸载、重开菜单或换了会话就作废
    const action = pending
    const frame = requestAnimationFrame(() => {
      setPending(null)
      if (live(action)) renameRef.current()
    })
    return () => cancelAnimationFrame(frame)
  }, [menuSettled, pending])
  const deleting = live(pending) && pending.kind === 'delete' ? pending : null
  // 确认框关闭动画结束后把焦点交回这一代菜单对应的会话行（删掉了、或期间又开过菜单就不还）
  const closingDelete = useRef<PendingAction | null>(null)
  const closeDelete = (next: boolean): void => {
    if (next) return
    closingDelete.current = deleting
    setPending(null)
  }
  const restoreFocus = (): void => {
    const action = closingDelete.current
    closingDelete.current = null
    if (!action || action.generation !== generation.current) return
    const row = action.row
    if (row?.isConnected && row.closest('[data-sidebar-row]') === row) row.focus({ preventScroll: true })
  }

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
        setPending({ kind: 'rename', id: item.id, generation: generation.current, row: null })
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
        setPending({ kind: 'delete', id: item.id, generation: generation.current, row: anchor.current?.closest<HTMLElement>('[data-sidebar-row]') ?? null })
    }
  }

  return (
    <>
      <Menu open={open} onOpenChange={onOpenChange}>
        {menuPresence.present ? <SessionMenuContent item={item} title={title} isCurrent={isCurrent} anchor={anchor} pointAnchor={pointAnchor} open={open} onOpenChange={onOpenChange} onRename={onRename} onAction={run} /> : null}
      </Menu>

      <ConfirmDialog
        isOpen={!!deleting && menuSettled}
        onOpenChange={closeDelete}
        onCloseComplete={restoreFocus}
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
