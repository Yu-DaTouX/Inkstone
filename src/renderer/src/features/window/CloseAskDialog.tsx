import type { ReactElement } from 'react'
import { useT } from '../../i18n'
import { useStore } from '../../state/store'
import { FormDialog, FormDialogBody } from '../../ui-coss/form-dialogs'
import { CloseChoices } from './CloseChoices'
import { useCloseAsk } from './close-ask'
import type { CloseAction } from './CloseChoice'

export function CloseAskDialog(): ReactElement | null {
  const open = useCloseAsk((s) => s.open)
  return open ? <CloseAskForm /> : null
}

function CloseAskForm(): ReactElement {
  const t = useT()
  const hide = useCloseAsk((s) => s.hide)
  const choose = (action: CloseAction): void => {
    hide()
    void useStore.getState().patchSettings({ closeAction: action }).then(() => window.yan.win.close()).catch(() => undefined)
  }
  return (
    <FormDialog title={t('window.close.title')} size="sm" dismissible onClose={hide} closeLabel={t('ui.cancel')} testId="close-ask-dialog">
      <FormDialogBody>
        <CloseChoices onPick={choose} />
        <p className="cc-hint">{t('window.close.hint')}</p>
      </FormDialogBody>
    </FormDialog>
  )
}
