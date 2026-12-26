import { useLayoutEffect, useRef, useState } from 'react'
import type { Attachment } from '../../../../shared/ipc'
import { useI18n, useT } from '../../i18n'
import { composerSubmitIdentity, sameComposerView } from '../../state/composer-recovery'
import { queueImagesToAttachments } from '../../state/queue-images'
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, writeDraftAttachments } from '../../state/slices/queue-recovery'
import { useStore } from '../../state/store'
import type { QueueRow } from '../../t3/adapters/composer-queue'
import { composerPayload } from '../../t3/adapters/composer-submit'
import { stripImageLegend } from './image-refs'

type Edit = {
  id: string
  key: string
  identity: ReturnType<typeof composerSubmitIdentity>
  attachments: Attachment[]
}

function restoreAttachments(edit: Edit): void {
  useStore.setState((state) => ({
    ...(sameComposerView(state, edit.identity) ? { attachments: edit.attachments } : {}),
    ...(edit.key && state.sessionRuntimes[edit.key] ? { sessionRuntimes: writeDraftAttachments(state, edit.key, edit.attachments) } : {})
  }))
}

export function useQueueEditor(key: string, value: string, replace: (text: string) => void) {
  const t = useT()
  const { lang } = useI18n()
  const active = useRef<Edit | null>(null)
  const draftText = useRef('')
  const [edit, setEdit] = useState<Edit | null>(null)
  const [saving, setSaving] = useState(false)
  const latest = useRef(value)
  useLayoutEffect(() => { latest.current = value }, [value])
  useLayoutEffect(() => {
    setEdit(null)
    setSaving(false)
    return () => {
      if (active.current) restoreAttachments(active.current)
      active.current = null
    }
  }, [key])

  function start(row: QueueRow): void {
    if (active.current || row.kind === 'pending') return
    const state = useStore.getState()
    draftText.current = value
    const original = { id: row.id, key, identity: composerSubmitIdentity(state), attachments: state.attachments }
    active.current = original
    setEdit(original)
    useStore.setState({ attachments: queueImagesToAttachments([...row.images], { maxCount: MAX_ATTACHMENTS, maxImageBytes: MAX_IMAGE_BYTES }, 'queue-edit') })
    replace(stripImageLegend(row.text))
  }

  function cancel(): void {
    if (!edit || active.current !== edit) return
    active.current = null
    setEdit(null)
    restoreAttachments(edit)
    replace(draftText.current)
  }

  async function save(): Promise<void> {
    const state = useStore.getState()
    if (!edit || active.current !== edit || saving || !sameComposerView(state, edit.identity)) return
    const { outgoing, images } = composerPayload(value.trim(), state.attachments, lang, t)
    if (!outgoing && !images.length) return
    setSaving(true)
    try {
      const ok = await state.applyQueueOp({ op: 'edit', id: edit.id, text: outgoing, images })
      // 保存期间新输入的内容不能被旧请求清掉。
      if (ok && latest.current === value && useStore.getState().attachments === state.attachments) cancel()
    } finally {
      if (active.current === edit || !active.current) setSaving(false)
    }
  }

  return { edit, start, cancel, save, saving, draftText }
}
