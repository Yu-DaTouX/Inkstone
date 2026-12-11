import { useEffect, useSyncExternalStore, type ReactElement } from 'react'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { MiddleTruncate } from '../../ui'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter, FormDialogText } from '../../ui-coss/form-dialogs'
import { answerStopConfirm, stopConfirmSummary, subscribeStopConfirm } from './stop-with-background'

export function StopBackgroundDialog(): ReactElement | null {
  const t = useT()
  const summary = useSyncExternalStore(subscribeStopConfirm, stopConfirmSummary)
  const acquireOverlayBlocker = useStore((s) => s.acquireOverlayBlocker)

  useEffect(() => {
    if (!summary) return undefined
    return acquireOverlayBlocker('stop-background-confirm')
  }, [summary, acquireOverlayBlocker])

  if (!summary) return null

  return (
    <FormDialog
      dismissible
      size="sm"
      title={t('stopBg.title')}
      description={t('stopBg.desc', { count: summary.count })}
      onClose={() => answerStopConfirm('cancel')}
      testId="stop-background-confirm"
    >
      <FormDialogBody data-testid="stop-background-list">
        {summary.commands.map((command, index) => (
          <FormDialogText key={index} mono>
            <MiddleTruncate value={command} />
          </FormDialogText>
        ))}
        {summary.more > 0 ? <FormDialogText>{t('stopBg.more', { count: summary.more })}</FormDialogText> : null}
      </FormDialogBody>
      <FormDialogFooter>
        <Button variant="outline" data-testid="stop-background-turn-only" onClick={() => answerStopConfirm('turn')}>
          {t('stopBg.turnOnly')}
        </Button>
        <Button variant="destructive-outline" data-testid="stop-background-together" onClick={() => answerStopConfirm('together')}>
          {t('stopBg.together')}
        </Button>
      </FormDialogFooter>
    </FormDialog>
  )
}
