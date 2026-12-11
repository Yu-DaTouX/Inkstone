import { useEffect, useState, type ReactElement } from 'react'
import type { AppUpdateWhatsNew } from '../../../../shared/app-update'
import { useT } from '../../i18n'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter } from '../../ui-coss/form-dialogs'
import { Markdown } from '../session/Markdown'

export function WhatsNewDialog(): ReactElement | null {
  const t = useT()
  const [release, setRelease] = useState<AppUpdateWhatsNew | null>(null)
  useEffect(() => {
    let alive = true
    void window.yan.appUpdate.whatsNew().then((next) => { if (alive) setRelease(next) }).catch(() => undefined)
    return () => { alive = false }
  }, [])
  if (!release) return null
  const close = (): void => {
    setRelease(null)
    void window.yan.appUpdate.whatsNewSeen(release.version).catch(() => undefined)
  }
  return (
    <FormDialog dismissible title={t('update.whatsNewTitle', { v: release.version })} onClose={close} testId="whats-new">
      <FormDialogBody>
        <Markdown text={release.notes} />
      </FormDialogBody>
      <FormDialogFooter>
        <Button onClick={close} data-testid="whats-new-done">{t('update.whatsNewDone')}</Button>
      </FormDialogFooter>
    </FormDialog>
  )
}
