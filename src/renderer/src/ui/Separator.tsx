import type { ComponentProps, ReactElement } from 'react'
import { Separator as CossSeparator } from '../ui-coss/separator'
import { cx } from './cx'

export interface SeparatorProps extends Omit<ComponentProps<typeof CossSeparator>, 'orientation' | 'className'> {
  orientation?: 'horizontal' | 'vertical'
  className?: string
}

// 分隔线：coss Separator（Base UI，role=separator）。
export function Separator({ orientation = 'horizontal', className, ...props }: SeparatorProps): ReactElement {
  return <CossSeparator {...props} orientation={orientation} className={cx('ui-separator', orientation === 'vertical' && 'ui-separator--vertical', className)} />
}
