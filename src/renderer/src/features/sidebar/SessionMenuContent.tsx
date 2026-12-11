import type { JSX } from 'react'
import { Eye, FileCode, FileText, FolderInput, FolderOpen, Globe, Mail, MailOpen, Package, Pencil, Pin, PinOff, Archive, ArchiveRestore, Sparkles, Trash2, Upload, Users } from '../../ui/icons'
import { watchText } from '../watch/watch-text'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger } from '../../ui-coss/menu'
import { v3Text } from '../../app/v3-text'
import { shortProject } from './sidebar-model'
import { useTranscriptViews } from '../../state/transcript-view'
import { effectiveView, TRANSCRIPT_VIEWS, type TranscriptView } from '../session/transcript-view-model'
import { transcriptViewText } from '../session/transcript-view-text'
import type { MenuKey, SessionMenuProps } from './SessionMenu'

export function SessionMenuContent({ item, anchor, pointAnchor, isCurrent, onOpenChange, onAction }: SessionMenuProps & { onAction: (key: MenuKey) => void }): JSX.Element {
  const t = useT()
  const { lang } = useI18n()
  const text = v3Text(lang)
  const projects = useStore((s) => s.settings?.projects)
  const moveTargets = (projects ?? []).filter((project) => !project.archived && project.id !== item.projectId)
  const viewText = transcriptViewText(lang)
  const currentView = useTranscriptViews((s) => effectiveView(s, item.id))
  const defaultView = useTranscriptViews((s) => s.defaultView)

  const act = (key: MenuKey): void => {
    onOpenChange(false)
    onAction(key)
  }

  return (
    <MenuPopup
      anchor={pointAnchor ?? anchor}
      align={pointAnchor ? 'start' : 'end'}
      sideOffset={pointAnchor ? 0 : 4}
      aria-label={text.sessionMenu}
      testId="v3-session-menu"
    >
      <MenuItem id="reveal" data-testid="v3-session-reveal" icon={<FolderOpen size={14} />} onClick={() => act('reveal')}>
        {t('rail.reveal')}
      </MenuItem>
      <MenuSub>
        <MenuSubTrigger id="transcript-view" data-testid="v3-session-transcript-view" icon={<Eye size={14} />} trailingValue={viewText.views[currentView]}>
          {viewText.menu}
        </MenuSubTrigger>
        <MenuSubPopup aria-label={viewText.menu} testId="v3-session-transcript-view-menu">
          <MenuRadioGroup
            value={currentView}
            onValueChange={(value: TranscriptView) => {
              onOpenChange(false)
              useTranscriptViews.getState().setSessionView(item.id, value)
            }}
          >
            {TRANSCRIPT_VIEWS.map((view) => (
              <MenuRadioItem key={view} id={view} value={view}>
                {viewText.views[view]}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          {currentView !== defaultView ? (
            <MenuItem
              id="make-default"
              onClick={() => {
                onOpenChange(false)
                useTranscriptViews.getState().setDefaultView(currentView)
              }}
            >
              {viewText.makeDefault(viewText.views[currentView])}
            </MenuItem>
          ) : null}
        </MenuSubPopup>
      </MenuSub>
      <MenuSub>
        <MenuSubTrigger id="transfer" data-testid="v3-session-transfer" icon={<Upload size={14} />}>
          {t('rail.transfer')}
        </MenuSubTrigger>
        <MenuSubPopup aria-label={t('rail.transfer')} testId="v3-session-transfer-menu">
          <MenuItem id="export:markdown" icon={<FileText size={14} />} onClick={() => act('export:markdown')}>
            {t('rail.exportMarkdown')}
          </MenuItem>
          <MenuItem id="export:html" icon={<FileCode size={14} />} onClick={() => act('export:html')}>
            {t('rail.exportHtml')}
          </MenuItem>
          <MenuItem id="export:bundle" icon={<Package size={14} />} onClick={() => act('export:bundle')}>
            {t('rail.exportBundle')}
          </MenuItem>
        </MenuSubPopup>
      </MenuSub>
      <MenuItem id="share" data-testid="v3-session-share" icon={<Users size={14} />} onClick={() => act('share')}>
        {watchText(lang).menuShare}
      </MenuItem>
      <MenuSeparator />
      <MenuItem id="rename" icon={<Pencil size={14} />} onClick={() => act('rename')}>
        {t('rail.rename')}
      </MenuItem>
      <MenuItem id="pin" icon={item.pinned ? <PinOff size={14} /> : <Pin size={14} />} onClick={() => act('pin')}>
        {item.pinned ? t('rail.unpin') : t('rail.pin')}
      </MenuItem>
      <MenuItem id="unread" data-testid="v3-session-mark-unread" icon={item.markedUnread ? <MailOpen size={14} /> : <Mail size={14} />} onClick={() => act('unread')}>
        {item.markedUnread ? t('rail.markRead') : t('rail.markUnread')}
      </MenuItem>
      {item.scope !== 'global' || moveTargets.length > 0 ? (
        <MenuSub>
          <MenuSubTrigger id="move" data-testid="v3-session-move" icon={<FolderInput size={14} />}>
            {t('rail.moveTo')}
          </MenuSubTrigger>
          <MenuSubPopup aria-label={t('rail.moveTo')} testId="v3-session-move-menu">
            {item.scope !== 'global' ? (
              <MenuItem id="move:global" icon={<Globe size={14} />} onClick={() => act('move:global')}>
                {t('rail.global')}
              </MenuItem>
            ) : null}
            {moveTargets.map((project) => (
              <MenuItem key={project.id} id={`move:${project.id}`} icon={<FolderInput size={14} />} onClick={() => act(`move:${project.id}`)}>
                {project.name || shortProject(project.cwd)}
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
      ) : null}
      <MenuItem id="title" icon={<Sparkles size={14} />} onClick={() => act('title')}>
        {t('rail.regenerateTitle')}
      </MenuItem>
      <MenuSeparator />
      <MenuItem id="archive" icon={item.archivedAt ? <ArchiveRestore size={14} /> : <Archive size={14} />} onClick={() => act('archive')}>
        {t(item.archivedAt ? 'rail.unarchive' : 'rail.archive')}
      </MenuItem>
      <MenuItem
        id="delete"
        tone="danger"
        icon={<Trash2 size={14} />}
        disabled={isCurrent}
        disabledReason={isCurrent ? t('rail.cantDeleteCurrent') : undefined}
        onClick={() => act('delete')}
      >
        {t('rail.delete')}
      </MenuItem>
    </MenuPopup>
  )
}
