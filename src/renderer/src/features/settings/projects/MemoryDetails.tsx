import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { MemoryItem, MemoryOrigin, ProjectMemoryAction } from '../../../../../shared/project-memory'
import { useStore } from '../../../state/store'
import { locateMessageInView } from '../../../state/message-locator'
import { ArrowUpRight, Pencil, Trash2, X } from '../../../ui/icons'
import { Checkbox } from '../../../ui/Checkbox'
import { Textarea } from '../../../ui-coss/textarea'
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

export function MemoryDetails({ item, text, disabled, sourceCwd, sessionTitle, change, onEdit }: ItemProps & {
  sourceCwd: string
  sessionTitle?: string
  change: (action: Extract<ProjectMemoryAction, { action: 'forget' | 'edit' }>) => Promise<boolean>
  onEdit: () => void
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
  const said = [...quotes, ...(origin?.excerpt && !quotes.includes(origin.excerpt) ? [origin.excerpt] : [])]
  return (
    <div className="ms-6 mt-3 flex min-w-0 flex-col gap-3 text-sm" data-testid="memory-details">
      {!!item.anchors.length && <div className="flex flex-wrap gap-1.5" aria-label={text.keywords}>
        {item.anchors.map(a => <Badge variant="outline" size="sm" className="h-auto max-w-full whitespace-normal break-all" key={a}>{a}</Badge>)}
      </div>}
      <div className="flex min-w-0 flex-col gap-1.5 rounded-md bg-muted/40 px-3 py-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
          <span className="min-w-0 truncate" title={`${sourceCwd} · ${item.sessionId}${origin?.entryId ? ` · ${origin.entryId}` : ''}`}>
            {text.source} · <span className="text-foreground">{title || text.untitled}</span>
          </span>
          {item.model && <span>· {text.generatedBy} {item.model}</span>}
          {origin && !confirm && <Button size="xs" variant="ghost" className="ms-auto" data-testid="memory-origin" onClick={() => void showOrigin(item.sessionId, origin, text)}>
            <ArrowUpRight size={12} aria-hidden />{origin.entryId ? text.goTo : text.openChat}
          </Button>}
        </div>
        {said.map((quote, index) => <blockquote key={index} className="m-0 select-text whitespace-pre-wrap break-words border-border border-s-2 ps-2 text-foreground">{quote}</blockquote>)}
        {!!quotes.length && <span className="text-muted-foreground">{text.evidence}</span>}
        {origin && !origin.entryId && <span className="text-muted-foreground">{text.missingTurn}</span>}
        {gone && <span data-testid="memory-source-gone" className="text-muted-foreground">{text.sourceGone}</span>}
        {origin === null && <span role="alert" className="text-destructive">{text.evidenceError}</span>}
      </div>
      {confirm ? <div className="flex flex-wrap items-center gap-2">
        <span className="me-auto text-muted-foreground text-xs">{text.forgetHint}</span>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => setConfirm(false)}>{text.cancel}</Button>
        <Button size="sm" variant="destructive-outline" data-testid="memory-confirm" disabled={disabled} onClick={() => void change({ action: 'forget', id, version })}>{text.confirm}</Button>
      </div> : <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" data-testid="memory-edit" disabled={disabled} onClick={onEdit}><Pencil size={13} aria-hidden />{text.edit}</Button>
        {saved && <>
          <Button size="sm" variant="outline" data-testid="memory-lock" disabled={disabled} title={text.lockHint}
            onClick={() => void change({ action: 'edit', id, version, text: item.text, pinned: !item.pinned })}>{item.pinned ? text.unlock : text.lock}</Button>
          <Button size="sm" variant="outline" data-testid="memory-scope" disabled={disabled}
            onClick={() => void change({ action: 'edit', id, version, text: item.text, pinned: item.pinned, scope: item.scope === 'global' ? 'project' : 'global' })}>
            {item.scope === 'global' ? text.makeProject : text.makeGlobal}
          </Button>
        </>}
        <Button size="sm" variant="ghost" className="ms-auto text-destructive-foreground" data-testid="memory-forget" disabled={disabled} onClick={() => setConfirm(true)}>
          <Trash2 size={13} aria-hidden />{text.forget}
        </Button>
      </div>}
    </div>
  )
}

const MAX_KEYWORDS = 8

export function MemoryEditor({ item, text, disabled, onCancel, onSave }: ItemProps & {
  onCancel: () => void
  onSave: (fields: Pick<MemoryItem, 'title' | 'text' | 'anchors' | 'pinned'>, report: (error: keyof MemoryText) => void) => Promise<void>
}): ReactElement {
  const editor = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<keyof MemoryText>()
  useEffect(() => { editor.current?.scrollIntoView({ block: 'nearest' }) }, [])
  const saved = item.kind === 'note' || item.kind === 'preference' || item.kind === 'correction'
  const [title, setTitle] = useState(item.title)
  const [body, setBody] = useState(item.text)
  const [anchors, setAnchors] = useState(item.anchors)
  const [draft, setDraft] = useState('')
  // Editing by hand defaults to locked so the model does not overwrite the user's wording; the user can opt out.
  const [locked, setLocked] = useState(saved)
  const add = (raw: string): string[] => {
    const word = raw.trim()
    return word && !anchors.includes(word) && anchors.length < MAX_KEYWORDS && word.length <= 96 ? [...anchors, word] : anchors
  }
  const commit = () => { setAnchors(add(draft)); setDraft('') }
  const finalAnchors = add(draft)
  const invalid = draft.trim().length > 96
  const unchanged = title.trim() === item.title && body.trim() === item.text && finalAnchors.join('\n') === item.anchors.join('\n') && locked === item.pinned
  const max = item.kind === 'checkpoint' ? 6000 : item.kind === 'note' || item.kind === 'episode' ? 2000 : 400
  return (
    <div ref={editor} data-testid="memory-editor" className="ms-6 mt-3 flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3 text-foreground text-sm">
      <label className="flex flex-col gap-1.5 text-muted-foreground text-xs" data-testid="memory-title">
        {text.title}
        <Input size="sm" aria-label={text.title} value={title} onValueChange={setTitle} disabled={disabled} maxLength={120} />
      </label>
      <label className="flex flex-col gap-1.5 text-muted-foreground text-xs">
        <span className="flex justify-between">{text.content}<span className="tabular-nums">{body.length}/{max}</span></span>
        <Textarea size="sm" data-testid="memory-body" value={body} onChange={e => setBody(e.target.value)} rows={3} maxLength={max} disabled={disabled} />
      </label>
      <div className="flex flex-col gap-1.5 text-muted-foreground text-xs">
        <span className="flex justify-between">{text.keywords}<span className="tabular-nums">{anchors.length}/{MAX_KEYWORDS}</span></span>
        <div className="flex min-h-8 flex-wrap items-center gap-1.5 rounded-lg border border-input bg-background px-2 py-1 has-focus-visible:border-ring dark:bg-input/32">
          {anchors.map(word => <Badge key={word} variant="outline" size="sm" className="h-auto max-w-full gap-1 whitespace-normal break-all">
            {word}
            <button type="button" className="cursor-pointer text-muted-foreground hover:text-foreground disabled:cursor-default" aria-label={`${text.removeKeyword} ${word}`}
              disabled={disabled} onClick={() => setAnchors(anchors.filter(a => a !== word))}><X size={11} aria-hidden /></button>
          </Badge>)}
          {anchors.length < MAX_KEYWORDS && <input data-testid="memory-keywords" aria-label={text.keywords} aria-invalid={invalid}
            className="min-w-24 flex-1 bg-transparent py-0.5 text-foreground text-sm outline-none placeholder:text-muted-foreground"
            placeholder={anchors.length ? '' : text.keywordHint} value={draft} disabled={disabled}
            onChange={e => setDraft(e.target.value)} onBlur={commit}
            onKeyDown={e => {
              if ((e.key === 'Enter' || e.key === ',' || e.key === '，') && !e.nativeEvent.isComposing) { e.preventDefault(); commit() }
              else if (e.key === 'Backspace' && !draft && anchors.length) setAnchors(anchors.slice(0, -1))
            }} />}
        </div>
        {invalid && <span className="text-destructive">{text.keywordTooLong}</span>}
      </div>
      {error && <span role="alert" className="text-destructive text-xs">{text[error]}</span>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-border border-t pt-3">
        {saved
          ? <Checkbox data-testid="memory-lock-on-save" isSelected={locked} onChange={setLocked} isDisabled={disabled} className="me-auto">
            <span className="flex flex-col text-start">
              <span className="text-foreground text-sm">{text.lock}</span>
              <span className="text-muted-foreground text-xs">{text.lockHint}</span>
            </span>
          </Checkbox>
          : <span className="me-auto text-muted-foreground text-xs">{item.kind === 'checkpoint' ? text.checkpointHint : text.episodeHint}</span>}
        <Button variant="outline" size="sm" data-testid="memory-cancel" onClick={onCancel}>{text.cancel}</Button>
        <Button size="sm" data-testid="memory-save" disabled={disabled || !title.trim() || !body.trim() || unchanged || invalid}
          onClick={() => { setError(undefined); setAnchors(finalAnchors); setDraft(''); void onSave({ title, text: body, anchors: finalAnchors, pinned: saved && locked }, setError) }}>{text.save}</Button>
      </div>
    </div>
  )
}
