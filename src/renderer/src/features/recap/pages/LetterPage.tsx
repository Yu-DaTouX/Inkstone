import { useMemo, useState } from 'react'
import { Button, Notice, TextArea } from '../../../ui'
import { LetterModel } from '../LetterModel'
import { letterPrompt, splitLetter } from '../letter-prompt'
import { useLetter, useLetterModel, writeLetter } from '../recap-letter'
import { InkScene } from '../scenes/InkScene'
import type { PageProps } from './page'

const WRITE_STEP_MS = 30
const WRITE_TOTAL_MS = 9000

function Handwriting({ text }: { text: string }) {
  const lines = useMemo(() => {
    const step = Math.min(WRITE_STEP_MS, WRITE_TOTAL_MS / Math.max(1, text.length))
    let written = 0
    return text.split(/\n+/).map((line) => (line.match(/[A-Za-z0-9'’.,:%-]+|\s+|./gu) ?? []).map((part) => {
      const delay = Math.round(500 + written * step)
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

interface LetterPageProps extends PageProps {
  onPicker: (open: boolean) => void
  onSetup: () => void
}

export function LetterPage({ data, lang, text, onPicker, onSetup }: LetterPageProps) {
  const { letter, writing, error } = useLetter()
  const source = useLetterModel(data.material.models)
  const draft = useLetter((s) => s.draft)
  const initial = useMemo(() => letterPrompt(data, lang), [data, lang])
  const prompt = draft ?? initial
  const setPrompt = (next: string): void => useLetter.setState({ draft: next })
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState(false)
  const toggle = (next: boolean): void => {
    setOpen(next)
    onPicker(next)
  }
  const write = (): void => {
    if (!source.choice) return
    setEditing(false)
    void writeLetter(source.choice, source.name, prompt)
  }
  const content = () => {
    if (writing) {
      return (
        <div className="recap-letter" data-state="writing">
          <p role="status">{text.writing}</p>
          <Button variant="secondary" onPress={() => void window.yan.cancelYearLetter()} data-testid="recap-letter-cancel">{text.cancel}</Button>
        </div>
      )
    }
    if (letter && !editing) {
      return (
        <article className="recap-letter" data-state="done">
          <div className="recap-letter-stamp" aria-hidden="true"><b>砚</b>{data.recap.year}</div>
          <Handwriting key={letter.text} text={splitLetter(letter.text).letter} />
          <footer>
            <Button variant="ghost" onPress={() => setEditing(true)} data-testid="recap-letter-again">{text.rewrite}</Button>
            <span>{letter.model}</span>
          </footer>
        </article>
      )
    }
    return (
      <div className="recap-letter" data-state="form" data-recap-hold="">
        <TextArea label={text.prompt} description={text.sent} value={prompt} onChange={setPrompt} rows={14} data-testid="recap-letter-prompt" />
        {error ? <Notice tone="fail" title={text.letterFailed}>{error}</Notice> : null}
        <div className="recap-letter-actions">
          {source.choice ? <LetterModel source={source} text={text} open={open} onOpenChange={toggle} onSetup={onSetup} /> : <Button variant="ghost" onPress={onSetup}>{text.noModel}</Button>}
          <Button variant="primary" isDisabled={!source.choice || !prompt.trim()} onPress={write} data-testid="recap-letter-write">{text.write}</Button>
        </div>
      </div>
    )
  }
  return (
    <>
      <InkScene spinning={writing} />
      {content()}
    </>
  )
}
