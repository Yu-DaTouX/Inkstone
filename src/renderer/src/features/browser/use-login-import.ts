import { useEffect, useState } from 'react'
import type { BrowserLoginImportProfile, BrowserLoginImportStart } from '../../../../shared/ipc'
import type { BrowserText } from './browser-text'

export interface LoginImportNote {
  tone: 'ok' | 'fail'
  text: string
}

export interface LoginImport {
  firefoxProfiles: BrowserLoginImportProfile[]
  importId: string | null
  importPhase: 'waiting' | 'importing'
  importStarting: boolean
  importNote: LoginImportNote | null
  guide: BrowserLoginImportStart | null
  connected: boolean
  busy: boolean
  dismissNote(): void
  importLogin(): Promise<void>
  importFirefox(profileId?: string): Promise<void>
}

export function useLoginImport(text: BrowserText, enabled: boolean): LoginImport {
  const [importStarting, setImportStarting] = useState(false)
  const [importId, setImportId] = useState<string | null>(null)
  const [importPhase, setImportPhase] = useState<'waiting' | 'importing'>('waiting')
  const [importNote, setImportNote] = useState<LoginImportNote | null>(null)
  const [firefoxProfiles, setFirefoxProfiles] = useState<BrowserLoginImportProfile[]>([])
  const [guide, setGuide] = useState<BrowserLoginImportStart | null>(null)
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    if (!enabled) return
    let alive = true
    void window.yan.browser.loginImportSources?.().then((sources) => {
      if (alive) setFirefoxProfiles(sources?.firefox ?? [])
    }).catch(() => undefined)
    return () => { alive = false }
  }, [enabled])

  useEffect(() => {
    if (!importId) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async (): Promise<void> => {
      try {
        const status = await window.yan.browser.loginImportStatus(importId)
        if (!active) return
        if (status.phase === 'waiting' || status.phase === 'importing') {
          setImportPhase(status.phase)
          setConnected(status.connected === true)
          timer = setTimeout(() => void poll(), 500)
          return
        }
        setImportId(null)
        if (status.phase === 'done' && status.result) {
          const { copied, failed, skipped } = status.result
          setImportNote({ tone: failed ? 'fail' : 'ok', text: text.importDone(copied, failed, skipped) })
        } else if (status.phase === 'failed') setImportNote({ tone: 'fail', text: text.importError(status.error) })
      } catch {
        if (active) { setImportId(null); setImportNote({ tone: 'fail', text: text.importFailed }) }
      }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [importId, text])

  const busy = importStarting || (!!importId && importPhase === 'importing')

  const importLogin = async (): Promise<void> => {
    if (busy) return
    setImportStarting(true)
    setImportNote(null)
    try {
      if (importId) {
        const status = await window.yan.browser.cancelLoginImport(importId)
        if (status.phase === 'cancelled') setImportId(null)
        else if (status.phase === 'importing') setImportPhase('importing')
      } else {
        const started = await window.yan.browser.startLoginImport()
        setImportPhase('waiting')
        setConnected(false)
        setGuide(started)
        setImportId(started.id)
      }
    } catch { setImportNote({ tone: 'fail', text: text.importFailed }) }
    finally { setImportStarting(false) }
  }

  const importFirefox = async (profileId?: string): Promise<void> => {
    if (busy) return
    setImportStarting(true)
    setImportNote(null)
    try {
      const status = await window.yan.browser.importFirefoxLogin(profileId)
      setImportId(null)
      if (status.phase === 'done' && status.result) {
        const { copied, failed, skipped } = status.result
        setImportNote({ tone: failed ? 'fail' : 'ok', text: text.importDone(copied, failed, skipped) })
      } else if (status.phase === 'failed') {
        setImportNote({ tone: 'fail', text: text.importError(status.error) })
      }
    } catch {
      setImportNote({ tone: 'fail', text: text.importFailed })
    } finally {
      setImportStarting(false)
    }
  }

  return { firefoxProfiles, importId, importPhase, importStarting, importNote, guide: importId ? guide : null, connected, busy, dismissNote: () => setImportNote(null), importLogin, importFirefox }
}
