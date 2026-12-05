import { useEffect, useMemo, useState, useSyncExternalStore, type Key, type ReactElement, type RefObject } from 'react'
import { ArrowLeft, Folder } from '../../ui/icons'
import { FileTypeIcon } from '../../ui/FileTypeIcon'
import { Menu, MenuItem, Popover, Separator } from '../../ui'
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

  const onAction = (key: Key): void => {
    const id = String(key)
    if (id === PARENT_KEY) {
      const parent = breadcrumbParent(view.dir)
      if (parent !== null) setView({ dir: parent, current: view.dir })
      return
    }
    if (!id.startsWith(ENTRY_PREFIX)) return
    const entry = entries.find((item) => item.path === id.slice(ENTRY_PREFIX.length))
    if (!entry || entry.blocked) return
    if (entry.dir) {
      setView({ dir: entry.path, current: '' })
      return
    }
    onClose()
    onOpenFile(entry.path)
  }

  const state = (id: string, message: string): ReactElement => (
    <MenuItem key={id} id={id} isDisabled textValue={message}>
      {message}
    </MenuItem>
  )

  return (
    <Popover
      triggerRef={anchorRef}
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      placement="bottom start"
      offset={4}
      className="v3-crumb-siblings-popover"
    >
      <Menu
        key={view.dir}
        aria-label={label}
        autoFocus
        selectionMode="single"
        selectedKeys={view.current ? [`${ENTRY_PREFIX}${view.current}`] : []}
        disallowEmptySelection={false}
        onAction={onAction}
        onClose={onClose}
        className="v3-crumb-siblings"
        data-testid="v3-files-crumb-siblings"
      >
        {view.dir === '' ? null : (
          <MenuItem id={PARENT_KEY} textValue={text.backToParent} icon={<ArrowLeft size={14} />}>
            {text.backToParent}
          </MenuItem>
        )}
        {view.dir === '' ? null : <Separator />}
        {listing === undefined
          ? state('state:loading', text.loading)
          : listing === null
            ? state('state:failed', text.error)
            : entries.length === 0
              ? state('state:empty', text.empty)
              : entries.map((entry) => (
                  <MenuItem
                    key={entry.path}
                    id={`${ENTRY_PREFIX}${entry.path}`}
                    textValue={entry.label}
                    isDisabled={entry.blocked}
                    icon={entry.dir ? <Folder size={14} /> : <FileTypeIcon name={entry.label} size={14} />}
                  >
                    <span className="v3-crumb-siblings-label" title={entry.path}>
                      {entry.label}
                    </span>
                  </MenuItem>
                ))}
      </Menu>
    </Popover>
  )
}
