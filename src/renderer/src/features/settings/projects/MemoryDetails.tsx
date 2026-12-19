import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { MemoryItem, MemoryOrigin, ProjectMemoryAction } from '../../../../../shared/project-memory'
import { useStore } from '../../../state/store'
import { locateMessageInView } from '../../../state/message-locator'
import { Badge, Button, Input } from '../coss/kit'
import type { MemoryText } from './memory-text'

interface ItemProps {
  item: MemoryItem
  text: MemoryText
  disabled: boolean
}

async function showOrigin(sessionId: string, origin: MemoryOrigin, text: MemoryText): Promise<void> {
  const state = useStore.getState
  const current = () => state().peekedPath ? state().peekedSessionId : state().session?.sessionId
  state().closeSettings()
  try {
    if (current() !== sessionId) await state().switchSession(origin.file)
    if (current() !== sessionId) return
    if (!origin.entryId) return
    for (let frame = 0; frame < 24; frame++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      if (current() !== sessionId) return
      const message = state().messages.find(m => m.entryId === origin.entryId && m.role === 'user')
      if (!message || state().switchLoading) continue
      if (await locateMessageInView(message.id, undefined, { sessionId, sessionFile: origin.file })) return
      if (frame > 2) break
    }
    if (current() === sessionId) state().notify('info', text.missed)
  } catch { state().notify('error', text.evidenceError) }
}

export function MemoryDetails({ item, text, disabled, sourceCwd, sessionTitle, change }: ItemProps & {
  sourceCwd: string
  sessionTitle?: string
  change: (action: Extract<ProjectMemoryAction, { action: 'forget' | 'edit' }>) => Promise<boolean>
}): ReactElement {
  const [confirm, setConfirm] = useState(false)
  const [quotes, setQuotes] = useState<string[]>([])
  const [origin, setOrigin] = useState<MemoryOrigin | null>()
  const [gone, setGone] = useState(false)
  const { id, version, kind } = item
  const saved = kind === 'note' || kind === 'preference' || kind === 'correction'
  useEffect(() => {
    let cancelled = false
    void window.yan.projectMemory({ action: 'inspect', id, version }).then(
      result => {
        if (cancelled) return
        setQuotes(result.statements ?? [])
        setGone(!!result.sourceMissing)
        setOrigin(result.origin ?? (result.sourceMissing ? undefined : null))
      },
      () => { if (!cancelled) setOrigin(null) }
    )
    return () => { cancelled = true }
  }, [id, version])
  const title = sessionTitle || origin?.sessionTitle
  return (
    <div className="ms-6 mt-2 flex min-w-0 flex-col gap-3 text-sm" data-testid="memory-details">
      <p className="m-0 select-text whitespace-pre-wrap break-words leading-relaxed text-foreground">{item.text}</p>
      {!!item.anchors.length && <div className="flex flex-wrap gap-1.5" aria-label={text.keywords}>
        {item.anchors.map(a => <Badge variant="outline" className="h-auto max-w-full whitespace-normal break-all" key={a}>{a}</Badge>)}
      </div>}
      {origin === null && <span role="alert" className="text-destructive text-xs">{text.evidenceError}</span>}
      {gone && <span data-testid="memory-source-gone" className="text-muted-foreground text-xs">{text.sourceGone}</span>}
      {!!quotes.length && <div className="flex flex-col gap-1.5 border-border border-s-2 ps-3 text-xs">
        <span className="text-muted-foreground">{text.evidence}</span>
        {quotes.map((quote, index) => <blockquote key={index} className="m-0 select-text whitespace-pre-wrap break-words">{quote}</blockquote>)}
      </div>}
      <div className="flex select-text flex-col gap-1 break-all text-muted-foreground text-xs">
        <span>{text.project} · {sourceCwd}</span>
        <span>{text.source} · {title ? `${title} · ` : ''}{item.sessionId}</span>
        {item.model && <span>{text.generatedBy} · {item.model}</span>}
        {origin && (origin.entryId ? <span>{text.sourceTurn} · {origin.entryId}</span> : <span>{text.missingTurn}</span>)}
        {origin?.excerpt && !quotes.includes(origin.excerpt) && <blockquote className="m-0 mt-1 whitespace-pre-wrap break-words border-s-2 border-border ps-3 text-foreground">{origin.excerpt}</blockquote>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {origin && !confirm && <Button size="sm" variant="outline" data-testid="memory-origin" onClick={() => void showOrigin(item.sessionId, origin, text)}>
          {origin.entryId ? text.goTo : text.openChat}
        </Button>}
        {confirm ? <>
          <span className="w-full text-muted-foreground text-xs">{text.forgetHint}</span>
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => setConfirm(false)}>{text.cancel}</Button>
        </> : saved && <>
          <Button size="sm" variant="outline" data-testid="memory-lock" disabled={disabled}
            onClick={() => void change({ action: 'edit', id, version, text: item.text, pinned: !item.pinned })}>{item.pinned ? text.unlock : text.lock}</Button>
          <Button size="sm" variant="outline" data-testid="memory-scope" disabled={disabled}
            onClick={() => void change({ action: 'edit', id, version, text: item.text, pinned: item.pinned, scope: item.scope === 'global' ? 'project' : 'global' })}>
            {item.scope === 'global' ? text.makeProject : text.makeGlobal}
          </Button>
        </>}
        <Button size="sm" variant="destructive-outline" data-testid={confirm ? 'memory-confirm' : 'memory-forget'} disabled={disabled}
          onClick={() => confirm ? void change({ action: 'forget', id, version }) : setConfirm(true)}>{confirm ? text.confirm : text.forget}</Button>
      </div>
    </div>
  )
}

const area = 'w-full resize-y rounded-md border border-input bg-transparent px-2.5 py-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring'

export function MemoryEditor({ item, text, disabled, onCancel, onSave }: ItemProps & {
  onCancel: () => void
  onSave: (fields: Pick<MemoryItem, 'title' | 'text' | 'anchors'>, report: (error: keyof MemoryText) => void) => Promise<void>
}): ReactElement {
  const editor = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<keyof MemoryText>()
  useEffect(() => { editor.current?.scrollIntoView({ block: 'nearest' }) }, [])
  const [title, setTitle] = useState(item.title)
  const [body, setBody] = useState(item.text)
  const [keywords, setKeywords] = useState(item.anchors.join('\n'))
  const anchors = keywords.split('\n').map(s => s.trim()).filter(Boolean)
  const invalid = anchors.length > 8 || anchors.some(a => a.length > 96)
  const unchanged = title.trim() === item.title && body.trim() === item.text && anchors.join('\n') === item.anchors.join('\n')
  const max = item.kind === 'checkpoint' ? 6000 : item.kind === 'note' || item.kind === 'episode' ? 2000 : 400
  const note = item.kind === 'note' || item.kind === 'preference' || item.kind === 'correction'
  return (
    <div ref={editor} data-testid="memory-editor" className="ms-6 mt-3 flex min-w-0 flex-col gap-3 text-foreground text-sm">
      <label className="flex flex-col gap-1.5" data-testid="memory-title">
        {text.title}
        <Input size="sm" aria-label={text.title} value={title} onValueChange={setTitle} disabled={disabled} maxLength={120} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="flex justify-between">{text.content}<span className="text-muted-foreground text-xs">{body.length}/{max}</span></span>
        <textarea className={area} data-testid="memory-body" value={body} onChange={e => setBody(e.target.value)} rows={5} maxLength={max} disabled={disabled} />
      </label>
      <label className="flex flex-col gap-1.5">
        {text.keywords}
        <textarea className={area} data-testid="memory-keywords" value={keywords} onChange={e => setKeywords(e.target.value)} rows={2} disabled={disabled} aria-invalid={invalid} />
        <span className={invalid ? 'text-destructive text-xs' : 'text-muted-foreground text-xs'}>{text.keywordHint}</span>
      </label>
      <span className="text-muted-foreground text-xs">{note ? text.lockHint : item.kind === 'checkpoint' ? text.checkpointHint : text.episodeHint}</span>
      {error && <span role="alert" className="text-destructive text-xs">{text[error]}</span>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" size="sm" data-testid="memory-cancel" onClick={onCancel}>{text.cancel}</Button>
        <Button size="sm" data-testid="memory-save" disabled={disabled || !title.trim() || !body.trim() || unchanged || invalid}
          onClick={() => { setError(undefined); void onSave({ title, text: body, anchors }, setError) }}>{note ? text.saveLock : text.save}</Button>
      </div>
    </div>
  )
}
