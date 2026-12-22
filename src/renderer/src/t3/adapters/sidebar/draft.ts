import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../../../state/store'
import { composerDraftKey } from '../../../state/composer-recovery'
import { hasDraftContent } from '../../../state/session-runtime'
import { writeDraftAttachments } from '../../../state/slices/queue-recovery'
import { loadDraft, restoreDraft, saveDraft } from '../../../features/composer/draft-store'
import { useI18n } from '../../../i18n'
import type { Attachment } from '../../../../../shared/ipc'
import { shortProject } from '../../../features/sidebar/sidebar-model'

export interface SidebarDraft {
  draftId: string
  projectDisplayName: string | null
  preview: string
  active: boolean
  discard(): void
}

type Translate = ReturnType<typeof useI18n>['t']

function attachmentLabel(attachments: readonly Attachment[], t: Translate): string {
  const files = attachments.filter((item) => item.kind === 'file').length
  const images = attachments.length - files
  return [
    images === 0 ? '' : images === 1 ? t('stash.imageOne') : t('stash.images', { n: images }),
    files === 0 ? '' : files === 1 ? t('stash.fileOne') : t('stash.files', { n: files })
  ].filter(Boolean).join(' \u00b7 ')
}

function previewOf(text: string, attachments: readonly Attachment[], t: Translate): string {
  const line = text.split('\n').map((part) => part.trim()).find(Boolean) ?? attachmentLabel(attachments, t)
  return line.length > 120 ? `${line.slice(0, 120)}\u2026` : line
}

export function discardSidebarDraft(draftId: string): void {
  saveDraft(draftId, { text: '' })
  useStore.getState().setSessionDraft('', draftId)
  useStore.setState((state) => ({
    sessionRuntimes: writeDraftAttachments(state, draftId, []),
    ...(composerDraftKey(state) === draftId ? { attachments: [], editorInject: { text: '', mode: 'replace' as const } } : {})
  }))
}

export async function reopenDraftInNewSession(draftId: string, cwd: string | undefined): Promise<void> {
  const state = useStore.getState()
  const draft = restoreDraft(state.sessionRuntimes[draftId], loadDraft(draftId))
  const created = await state.newSession(cwd ? { cwd } : undefined)
  // 建会话期间又切走了：别把草稿塞进当前正在看的会话，原草稿留在左栏。
  if (!created.ok || (created.sessionId && useStore.getState().session?.sessionId && useStore.getState().session?.sessionId !== created.sessionId)) return
  if (draft.text) useStore.setState({ editorInject: { text: draft.text, mode: 'replace' } })
  useStore.getState().addAttachments(draft.attachments)
  if (composerDraftKey(useStore.getState()) !== draftId) discardSidebarDraft(draftId)
}

export function useSidebarDraftIds(): string[] {
  return useStore(useShallow((s) => Object.entries(s.sessionRuntimes).flatMap(([id, entry]) => (hasDraftContent(entry) ? [id] : []))))
}

export function useSidebarDrafts(only?: readonly string[]): SidebarDraft[] {
  const { t } = useI18n()
  const entries = useStore(
    useShallow((s) =>
      Object.entries(s.sessionRuntimes).flatMap(([id, entry]) =>
        hasDraftContent(entry) && (!only || only.includes(id)) ? [id, previewOf(entry.draft ?? '', entry.draftAttachments ?? [], t)] : []
      )
    )
  )
  const sessions = useStore((s) => s.sessions)
  const projectNames = useStore((s) => s.settings?.projectNames)
  const currentDraftKey = useStore(composerDraftKey)
  return useMemo(() => {
    const out: SidebarDraft[] = []
    const byId = new Map(sessions.map((item) => [item.id, item]))
    for (let index = 0; index < entries.length; index += 2) {
      const draftId = entries[index]
      const preview = entries[index + 1]
      const session = byId.get(draftId)
      const cwd = session?.cwd ?? ''
      out.push({
        draftId,
        projectDisplayName: cwd ? ((projectNames ?? {})[cwd] ?? shortProject(cwd)) : null,
        preview,
        active: draftId === currentDraftKey,
        discard: () => discardSidebarDraft(draftId)
      })
    }
    return out
  }, [entries, sessions, projectNames, currentDraftKey])
}
