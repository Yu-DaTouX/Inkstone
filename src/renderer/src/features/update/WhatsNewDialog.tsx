import { useEffect, useState, type ReactElement } from 'react'
import type { AppUpdateWhatsNew } from '../../../../shared/app-update'
import { displayVersion } from '../../../../shared/app-version'
import { useT } from '../../i18n'
import { showToast } from '../../ui/Toast'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter } from '../../ui-coss/form-dialogs'
import { Markdown } from '../session/Markdown'
import { whenWindowSeen } from './update-watch'

const TOAST_MS = 20_000

export function WhatsNewDialog({ onDone }: { onDone: () => void }): ReactElement | null {
  const t = useT()
  const [release, setRelease] = useState<AppUpdateWhatsNew | null>(null)
  const [seen, setSeen] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let alive = true
    void window.yan.appUpdate.whatsNew().catch(() => null).then((next) => {
      if (!alive) return
      if (next) setRelease(next)
      else onDone()
    })
    return () => { alive = false }
  }, [onDone])
  // 静默更新后窗口可能还在托盘里，等用户真的看到窗口再提醒
  useEffect(() => release ? whenWindowSeen(() => setSeen(true)) : undefined, [release])
  useEffect(() => {
    if (!release || !seen) return
    let opened = false
    showToast(t('update.updatedTo', { v: displayVersion(release.version) }), {
      tone: 'success',
      timeout: TOAST_MS,
      detail: { label: t('update.whatsNewOpen'), onOpen: () => { opened = true; setOpen(true) } },
      onClose: () => { if (!opened) onDone() }
    })
    void window.yan.appUpdate.whatsNewSeen(release.version).catch(() => undefined)
    // 切换语言不该再弹一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [release, seen, onDone])
  if (!release || !open) return null
  const close = (): void => {
    setOpen(false)
    onDone()
  }
  return (
    <FormDialog dismissible title={t('update.whatsNewTitle', { v: displayVersion(release.version) })} onClose={close} testId="whats-new">
      <FormDialogBody>
        <Markdown text={release.notes} />
      </FormDialogBody>
      <FormDialogFooter>
        <Button onClick={close} data-testid="whats-new-done">{t('update.whatsNewDone')}</Button>
      </FormDialogFooter>
    </FormDialog>
  )
}
