import type { ReactElement, RefObject } from 'react'
import { Menu, MenuGroup, MenuItem, MenuPopup, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger } from '../../ui-coss/menu'
import { toAbsolutePath } from './files-model'
import { attachablePaths, copyTextFor, filesMenuModel, type FilesCopyKind, type FilesMenuTarget } from './files-menu'
import type { FilesText } from './files-text'

export interface FilesRowMenuProps {
  targets: readonly FilesMenuTarget[]
  text: FilesText
  cwd: string
  canAdd: boolean
  canTerminal: boolean
  anchor: RefObject<HTMLElement | null>
  open: boolean
  onOpenChange: (open: boolean) => void
  onAttach: (paths: string[]) => void
  onPreview: (path: string) => void
  onTerminal: (path: string) => void
}

type MenuKey = 'attach' | 'copy:absolute' | 'copy:relative' | 'copy:name' | 'open:default' | 'open:preview' | 'reveal' | 'terminal'

export function FilesRowMenu({
  targets,
  text,
  cwd,
  canAdd,
  canTerminal,
  anchor,
  open,
  onOpenChange,
  onAttach,
  onPreview,
  onTerminal
}: FilesRowMenuProps): ReactElement | null {
  const first = targets[0]
  if (!first) return null
  const model = filesMenuModel(targets, { canAdd, canTerminal })
  const run = (key: MenuKey): void => {
    switch (key) {
      case 'attach':
        onAttach(attachablePaths(targets))
        return
      case 'copy:absolute':
      case 'copy:relative':
      case 'copy:name':
        void navigator.clipboard.writeText(copyTextFor(targets, cwd, key.slice(5) as FilesCopyKind))
        return
      case 'open:default':
        void window.yan.openPath(toAbsolutePath(cwd, first.path))
        return
      case 'open:preview':
        onPreview(first.path)
        return
      case 'reveal':
        void window.yan.revealPath(toAbsolutePath(cwd, first.path))
        return
      case 'terminal':
        onTerminal(first.path)
    }
  }
  const act = (key: MenuKey): void => {
    run(key)
    onOpenChange(false)
  }
  const label = model.plural ? text.selectedCount.replace('{n}', String(model.count)) : first.name
  const hasOpen = model.openDefault || model.openPreview

  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuPopup anchor={anchor} align="start" testId="v3-files-menu" aria-label={label}>
        <MenuGroup aria-label={label}>
          {model.attach ? (
            <MenuItem id="attach" onClick={() => act('attach')}>
              {text.attach}
            </MenuItem>
          ) : null}
          <MenuSub>
            <MenuSubTrigger id="copy">{text.copy}</MenuSubTrigger>
            <MenuSubPopup testId="v3-files-menu-copy" aria-label={text.copy}>
              <MenuItem id="copy:absolute" onClick={() => act('copy:absolute')}>
                {model.plural ? text.copyAbsolutePlural : text.copyAbsolute}
              </MenuItem>
              <MenuItem id="copy:relative" onClick={() => act('copy:relative')}>
                {model.plural ? text.copyRelativePlural : text.copyRelative}
              </MenuItem>
              <MenuItem id="copy:name" onClick={() => act('copy:name')}>
                {model.plural ? text.copyNamePlural : text.copyName}
              </MenuItem>
            </MenuSubPopup>
          </MenuSub>
        </MenuGroup>
        {hasOpen ? <MenuSeparator /> : null}
        {hasOpen ? (
          <MenuGroup aria-label={text.openIn}>
            <MenuSub>
              <MenuSubTrigger id="open">{text.openIn}</MenuSubTrigger>
              <MenuSubPopup testId="v3-files-menu-open" aria-label={text.openIn}>
                {model.openPreview ? (
                  <MenuItem id="open:preview" onClick={() => act('open:preview')}>
                    {text.openPreview}
                  </MenuItem>
                ) : null}
                {model.openDefault ? (
                  <MenuItem id="open:default" onClick={() => act('open:default')}>
                    {text.openDefault}
                  </MenuItem>
                ) : null}
              </MenuSubPopup>
            </MenuSub>
          </MenuGroup>
        ) : null}
        {model.reveal && !hasOpen ? <MenuSeparator /> : null}
        {model.reveal ? (
          <MenuItem id="reveal" onClick={() => act('reveal')}>
            {text.reveal}
          </MenuItem>
        ) : null}
        {model.terminal ? <MenuSeparator /> : null}
        {model.terminal ? (
          <MenuItem id="terminal" onClick={() => act('terminal')}>
            {text.openTerminal}
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  )
}
