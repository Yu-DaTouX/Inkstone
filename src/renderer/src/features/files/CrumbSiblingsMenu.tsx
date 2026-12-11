import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement, type RefObject } from 'react'
import { ArrowLeft, Folder } from '../../ui/icons'
import { FileTypeIcon } from '../../ui/FileTypeIcon'
import { Menu, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator } from '../../ui-coss/menu'
import type { DirEntry } from '../../../../shared/ipc'
import { breadcrumbMenuEntries, breadcrumbParent, type BreadcrumbMenuTarget } from './breadcrumb-model'
import { filesHiddenStore } from './files-hidden'
import type { FilesText } from './files-text'

export interface CrumbSiblingsMenuProps {
  anchorRef: RefObject<HTMLElement | null>
  target: BreadcrumbMenuTarget
  cwd: string
  generation: number
  text: FilesText
  label: string
  onOpenFile: (path: string) => void
  onClose: () => void
}

const PARENT_KEY = 'go:parent'
const ENTRY_PREFIX = 'entry:'

type Listing = DirEntry[] | null

export function CrumbSiblingsMenu({ anchorRef, target, cwd, generation, text, label, onOpenFile, onClose }: CrumbSiblingsMenuProps): ReactElement {
  const hidden = filesHiddenStore()
  const showHidden = useSyncExternalStore(hidden.subscribe, hidden.getSnapshot, hidden.getSnapshot)
  const [view, setView] = useState<BreadcrumbMenuTarget>(target)
  const [loaded, setLoaded] = useState<{ dir: string; listing: Listing } | null>(null)

  useEffect(() => {
    let live = true
    window.yan.listDir(view.dir, showHidden, { cwd, generation }).then(
      (result) => {
        if (!live) return
        const ok = result.status === undefined || result.status === 'ok' || result.status === 'empty'
        setLoaded({ dir: view.dir, listing: ok ? result.entries : null })
      },
      () => live && setLoaded({ dir: view.dir, listing: null })
    )
    return () => {
      live = false
    }
  }, [view.dir, showHidden, cwd, generation])

  const listing = loaded && loaded.dir === view.dir ? loaded.listing : undefined
  const entries = useMemo(() => breadcrumbMenuEntries(listing, view.dir), [listing, view.dir])

  const goParent = (): void => {
    const parent = breadcrumbParent(view.dir)
    if (parent !== null) setView({ dir: parent, current: view.dir })
  }

  const pick = (path: string): void => {
    const entry = entries.find((item) => item.path === path)
    if (!entry || entry.blocked) return
    if (entry.dir) {
      setView({ dir: entry.path, current: '' })
      return
    }
    onClose()
    onOpenFile(entry.path)
  }

  const state = (id: string, message: string): ReactElement => (
    <MenuItem key={id} id={id} disabled>
      {message}
    </MenuItem>
  )

  // 进目录、回上级都留在菜单里换一层；只有打开文件才收起
  return (
    <Menu
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <MenuPopup anchor={anchorRef} align="start" aria-label={label} testId="v3-files-crumb-siblings">
        {view.dir === '' ? null : (
          <MenuItem id={PARENT_KEY} icon={<ArrowLeft size={14} />} closeOnClick={false} onClick={goParent}>
            {text.backToParent}
          </MenuItem>
        )}
        {view.dir === '' ? null : <MenuSeparator />}
        {listing === undefined ? (
          state('state:loading', text.loading)
        ) : listing === null ? (
          state('state:failed', text.error)
        ) : entries.length === 0 ? (
          state('state:empty', text.empty)
        ) : (
          <MenuRadioGroup key={view.dir} value={view.current ? view.current : null}>
            {entries.map((entry) => (
              <MenuRadioItem
                key={entry.path}
                id={`${ENTRY_PREFIX}${entry.path}`}
                value={entry.path}
                disabled={entry.blocked}
                closeOnClick={false}
                icon={entry.dir ? <Folder size={14} /> : <FileTypeIcon name={entry.label} size={14} />}
                title={entry.path}
                onClick={() => pick(entry.path)}
              >
                {entry.label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        )}
      </MenuPopup>
    </Menu>
  )
}
