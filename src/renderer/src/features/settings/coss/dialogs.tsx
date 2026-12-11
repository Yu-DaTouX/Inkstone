import type { ComponentProps, ReactElement } from 'react'
import { ConfirmDialog, FormDialog } from '../../../ui-coss/form-dialogs'

// 设置里的对话框：组件在 ui-coss/form-dialogs，主界面共用；设置窗口自己会变模糊，所以这里遮罩透明。

export function SettingsConfirm(props: Omit<ComponentProps<typeof ConfirmDialog>, 'scrim'>): ReactElement {
  return <ConfirmDialog {...props} scrim={false} />
}

export function SettingsFormDialog(props: Omit<ComponentProps<typeof FormDialog>, 'scrim'>): ReactElement {
  return <FormDialog {...props} scrim={false} />
}

export {
  CheckboxField as SettingsCheckbox,
  FormDialogBody as SettingsDialogBody,
  FormDialogFooter as SettingsDialogFooter,
  FormField as SettingsField
} from '../../../ui-coss/form-dialogs'
