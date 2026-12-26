import type { ReactElement } from 'react'
import { useCapsText } from './text'
import { PackagesPanel } from './PackagesPanel'
import { LocalExtensionsWorkbench } from './LocalExtensionsWorkbench'
import { Panel } from './rows'

export function ExtensionsSection(): ReactElement {
  const text = useCapsText()
  return (
    <Panel label={text('extensions')}>
      <div className="flex flex-col gap-6">
        <PackagesPanel mode="installed" />
        <LocalExtensionsWorkbench />
      </div>
    </Panel>
  )
}
