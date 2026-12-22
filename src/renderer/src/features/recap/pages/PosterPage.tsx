import { useRef, useState } from 'react'
import { Button, Switch } from '../../../ui'
import { Copy, Download } from '../../../ui/icons'
import { splitLetter } from '../letter-prompt'
import { exportPoster } from '../recap-export'
import { useLetter } from '../recap-letter'
import { RecapPoster, type PosterParts } from '../RecapPoster'
import type { PageProps } from './page'

export function PosterPage({ data: { recap }, lang, text }: PageProps) {
  const letter = useLetter((s) => (s.letter ? splitLetter(s.letter.text).letter : null))
  const poster = useRef<HTMLDivElement>(null)
  const [parts, setParts] = useState<PosterParts>({ totals: true, days: true, hours: true, words: true, letter: true })
  const [busy, setBusy] = useState(false)
  const send = async (kind: 'copy' | 'save'): Promise<void> => {
    if (!poster.current) return
    setBusy(true)
    await exportPoster(poster.current, kind, recap.year, text)
    setBusy(false)
  }
  const toggles: Array<[keyof PosterParts, string]> = [['totals', text.partTotals], ['days', text.partDays], ['hours', text.partHours], ['words', text.partWords], ['letter', text.partLetter]]
  return (
    <div className="recap-finale" data-recap-hold="">
      <RecapPoster recap={recap} letter={letter} parts={parts} text={text} lang={lang} art={poster} />
      <div className="recap-finale-bar">
        <div role="group" aria-label={text.show}>
          {toggles.filter(([key]) => key !== 'letter' || letter).map(([key, label]) => (
            <Switch key={key} isSelected={parts[key]} onChange={(on) => setParts((prev) => ({ ...prev, [key]: on }))} data-testid={`recap-part-${key}`}>{label}</Switch>
          ))}
        </div>
        <Button variant="secondary" icon={<Copy />} isDisabled={busy} onPress={() => void send('copy')} data-testid="recap-copy">{text.copy}</Button>
        <Button variant="primary" icon={<Download />} isDisabled={busy} onPress={() => void send('save')} data-testid="recap-save">{text.save}</Button>
      </div>
    </div>
  )
}
