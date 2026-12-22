import { useEffect, useMemo, useRef, useState } from 'react'
import { ANTIGRAVITY_PROVIDER } from '../../../../shared/antigravity'
import type { YearLetterResult, YearRecap } from '../../../../shared/year-recap'
import { useComposerModelAdapter } from '../../t3/adapters/composer-model'
import { ProviderModelPicker } from '../../t3/components/chat/ProviderModelPicker'
import { Button, Notice, TextArea } from '../../ui'
import { letterPrompt } from './recap-format'
import type { RecapText } from './recap-text'

const WRITE_STEP_MS = 38
const WRITE_TOTAL_MS = 7000

export interface SavedLetter {
  text: string
  model: string
}

const keyOf = (year: number): string => `yan.recap.letter.${year}`

export function readLetter(year: number): SavedLetter | null {
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(year)) ?? 'null') as SavedLetter | null
    return typeof saved?.text === 'string' && typeof saved.model === 'string' ? saved : null
  } catch {
    return null
  }
}

function saveLetter(year: number, letter: SavedLetter): void {
  try {
    localStorage.setItem(keyOf(year), JSON.stringify(letter))
  } catch {
    // 存不下时只是下次打开要重写
  }
}

function Handwriting({ text }: { text: string }) {
  const lines = useMemo(() => {
    const step = Math.min(WRITE_STEP_MS, WRITE_TOTAL_MS / Math.max(1, text.length))
    let written = 0
    return text.split(/\n+/).map((line) => (line.match(/[A-Za-z0-9'’.,:%-]+|\s+|./gu) ?? []).map((part) => {
      const delay = Math.round(written * step)
      written += part.length
      return { part, delay }
    }))
  }, [text])
  return (
    <div className="recap-letter-text" role="img" aria-label={text} data-testid="recap-letter-text">
      {lines.map((line, i) => <p key={i}>{line.map(({ part, delay }, k) => <span key={k} style={{ animationDelay: `${delay}ms` }}>{part}</span>)}</p>)}
    </div>
  )
}

interface LetterProps {
  recap: YearRecap
  lang: string
  text: RecapText
  letter: SavedLetter | null
  writing: boolean
  onWriting: (writing: boolean) => void
  onLetter: (letter: SavedLetter) => void
  onPicker: (open: boolean) => void
  onSetup: () => void
}

export function RecapLetter({ recap, lang, text, letter, writing, onWriting, onLetter, onPicker, onSetup }: LetterProps) {
  const adapter = useComposerModelAdapter()
  // Antigravity 走自己的命令行，一次性调用用不了
  const instances = useMemo(() => adapter.instanceEntries.filter((entry) => entry.instanceId !== ANTIGRAVITY_PROVIDER), [adapter.instanceEntries])
  const usable = instances.filter((entry) => adapter.modelOptionsByInstance.get(entry.instanceId)?.length)
  const current = usable.find((entry) => entry.instanceId === adapter.activeInstanceId)
  const [picked, setPicked] = useState<{ provider: string; model: string } | null>(null)
  const provider = picked?.provider ?? (current ?? usable[0])?.instanceId ?? ''
  const model = picked?.model ?? (current ? adapter.model : adapter.modelOptionsByInstance.get(provider)?.[0]?.slug) ?? ''
  const [prompt, setPrompt] = useState(() => letterPrompt(recap, lang))
  const [editing, setEditing] = useState(!letter)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      void window.yan.cancelYearLetter()
      onWriting(false)
      onPicker(false)
    }
  }, [onWriting, onPicker])

  const toggle = (next: boolean): void => {
    setOpen(next)
    onPicker(next)
  }
  const write = async (): Promise<void> => {
    setError(null)
    onWriting(true)
    const result = await window.yan.writeYearLetter({ model: `${provider}/${model}`, prompt })
      .catch((reason: unknown): YearLetterResult => ({ ok: false, error: reason instanceof Error ? reason.message : String(reason) }))
    if (!alive.current) return
    onWriting(false)
    if (!result.ok) {
      if (!result.cancelled) setError(result.error)
      return
    }
    const name = adapter.modelOptionsByInstance.get(provider)?.find((option) => option.slug === model)?.name ?? model
    const next = { text: result.text.trim(), model: name }
    saveLetter(recap.year, next)
    onLetter(next)
    setEditing(false)
  }

  if (writing) {
    return (
      <div className="recap-letter" data-state="writing">
        <p className="recap-line" role="status">{text.writing}</p>
        <Button variant="secondary" onPress={() => void window.yan.cancelYearLetter()} data-testid="recap-letter-cancel">{text.cancel}</Button>
      </div>
    )
  }
  if (letter && !editing) {
    return (
      <div className="recap-letter" data-state="done">
        <Handwriting text={letter.text} />
        <p className="recap-letter-by">{letter.model}</p>
        <Button variant="ghost" onPress={() => setEditing(true)} data-testid="recap-letter-again">{text.rewrite}</Button>
      </div>
    )
  }
  return (
    <div className="recap-letter" data-state="form" data-recap-hold="">
      <TextArea label={text.prompt} description={text.sent} value={prompt} onChange={setPrompt} rows={14} data-testid="recap-letter-prompt" />
      {error ? <Notice tone="fail" title={text.letterFailed}>{error}</Notice> : null}
      <div className="recap-letter-actions">
        {usable.length ? (
          <ProviderModelPicker
            activeInstanceId={provider}
            model={model}
            instanceEntries={instances}
            modelOptionsByInstance={adapter.modelOptionsByInstance}
            favoriteKeys={adapter.favoriteKeys}
            triggerAriaLabel={text.model}
            open={open}
            onOpenChange={toggle}
            onInstanceModelChange={(nextProvider, nextModel) => setPicked({ provider: nextProvider, model: nextModel })}
            onToggleFavorite={adapter.toggleFavorite}
            onOpenProviderSetup={onSetup}
          />
        ) : <Button variant="ghost" onPress={onSetup}>{text.noModel}</Button>}
        <Button variant="primary" isDisabled={!model || !prompt.trim()} onPress={() => void write()} data-testid="recap-letter-write">{text.write}</Button>
      </div>
    </div>
  )
}
