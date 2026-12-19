import { useState, type DragEvent, type ReactElement } from 'react'
import { FolderOpen } from '../../ui/icons'
import { Button } from '../../ui'
import { useT } from '../../i18n'
import { useUiV3 } from '../../state/ui-v3'
import { newSessionInFolder, newSessionInPickedFolder } from '../../lib/new-session-in-folder'

function draggingFiles(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

export function SidebarOpenFolder(): ReactElement {
  const t = useT()
  const [over, setOver] = useState(false)
  const opened = (created: boolean): void => {
    if (created) useUiV3.getState().navigate({ name: 'chat' })
  }
  const onDragOver = (event: DragEvent<HTMLElement>): void => {
    if (!draggingFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setOver(true)
  }
  const onDrop = (event: DragEvent<HTMLElement>): void => {
    setOver(false)
    const file = event.dataTransfer.files[0]
    const path = file ? window.yan.pathForFile(file) : ''
    if (!path) return
    event.preventDefault()
    event.stopPropagation()
    void newSessionInFolder(path, t).then(opened)
  }
  return (
    <div
      className="t3-sidebar-shell__open-folder"
      data-over={over || undefined}
      data-testid="sidebar-open-folder"
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={onDrop}
    >
      <Button variant="secondary" icon={<FolderOpen size={16} />} onPress={() => void newSessionInPickedFolder(t).then(opened)} data-testid="sidebar-open-folder-button">
        {t('rail.openFolder')}
      </Button>
      <p className="t3-sidebar-shell__empty">{t('rail.openFolderHint')}</p>
    </div>
  )
}
