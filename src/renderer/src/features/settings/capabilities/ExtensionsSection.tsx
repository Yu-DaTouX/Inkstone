import type { ReactElement } from 'react'
import { useCapsText } from './text'
import { PackagesPanel } from './PackagesPanel'
import { Panel } from './rows'

export function ExtensionsSection(): ReactElement {
  const text = useCapsText()
  return (
    <Panel label={text('extensions')}>
      <PackagesPanel mode="installed" />
    </Panel>
  )
}
