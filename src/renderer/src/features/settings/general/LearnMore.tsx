import { useState, type ReactElement, type ReactNode } from 'react'
import { useT } from '../../../i18n'
import { Button } from '../coss/kit'

/** 说明只留一句，细节点开再看；只用 span，能放进卡片标题下的说明段落里 */
export function LearnMore({ children, testId }: { children: ReactNode; testId?: string }): ReactElement {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="ghost" size="2xs" className="-my-1 ms-1 align-baseline" aria-expanded={open} data-testid={testId} onClick={() => setOpen((value) => !value)}>
        {open ? t('devices.learnLess') : t('devices.learnMore')}
      </Button>
      {open ? <span className="mt-1 block text-muted-foreground text-xs">{children}</span> : null}
    </>
  )
}
