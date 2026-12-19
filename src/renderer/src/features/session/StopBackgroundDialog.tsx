import { useEffect, useSyncExternalStore, type ReactElement } from 'react'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { MiddleTruncate } from '../../ui'
import { Square, SquareTerminal } from '../../ui/icons'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogText } from '../../ui-coss/form-dialogs'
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

  const choice = 'h-auto w-full justify-start gap-3 whitespace-normal py-2 text-start sm:h-auto'
  return (
    <FormDialog
      dismissible
      size="sm"
      title={t('stopBg.title', { count: summary.count })}
      description={t('stopBg.desc')}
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
        <div className="mt-2 flex flex-col gap-2">
          <Button variant="default" className={choice} autoFocus data-testid="stop-background-together" onClick={() => answerStopConfirm('together')}>
            <Square aria-hidden="true" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span>{t('stopBg.together')}</span>
              <span className="text-xs font-normal opacity-80">{t('stopBg.togetherHint')}</span>
            </span>
          </Button>
          <Button variant="outline" className={choice} data-testid="stop-background-turn-only" onClick={() => answerStopConfirm('turn')}>
            <SquareTerminal aria-hidden="true" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span>{t('stopBg.turnOnly')}</span>
              <span className="text-xs font-normal text-muted-foreground">{t('stopBg.turnOnlyHint')}</span>
            </span>
          </Button>
        </div>
      </FormDialogBody>
    </FormDialog>
  )
}
