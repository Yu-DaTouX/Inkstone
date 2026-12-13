import { useEffect, useRef, useState } from 'react'
import { Mic, Square, X } from '../../../ui/icons'
import { encodeWav16k, VOICE_MAX_SECONDS } from '../../../../../shared/voice-input'
import { VoiceResampler, VoiceSegmenter, voicePrompt } from '../../../../../shared/voice-segmenter'
import { openVoiceCapture, type VoiceCapture } from './voice-capture'
import { useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { useVoicePluginInstalled } from '../../../state/installed-plugins'
import { IconButton } from '../../../ui'

type Phase =
  | { kind: 'idle' }
  | { kind: 'recording'; startedAt: number }
  | { kind: 'preparing' }
  | { kind: 'transcribing' }
  | { kind: 'error'; message: string }

export function ComposerVoiceButton({ onText, disabled, scope }: { onText: (text: string) => void; disabled?: boolean; scope?: string }) {
  const t = useT()
  const openSettings = useStore((s) => s.openSettings)
  const installed = useVoicePluginInstalled()
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [now, setNow] = useState(() => Date.now())
  const recorder = useRef<{ stop: () => void } | null>(null)
  const generation = useRef(0)
  const cancelled = useRef(false)
  const onTextRef = useRef(onText)
  onTextRef.current = onText
  const scopeRef = useRef(scope)

  useEffect(() => {
    if (scopeRef.current === scope) return
    scopeRef.current = scope
    cancelled.current = true
    generation.current++
    recorder.current?.stop()
    setPhase({ kind: 'idle' })
  }, [scope])

  useEffect(() => {
    if (phase.kind !== 'recording') return undefined
    const id = window.setInterval(() => {
      const current = Date.now()
      setNow(current)
      if (current - phase.startedAt >= VOICE_MAX_SECONDS * 1000) recorder.current?.stop()
    }, 250)
    return () => window.clearInterval(id)
  }, [phase])

  useEffect(() => {
    if (phase.kind !== 'error') return undefined
    const id = window.setTimeout(() => setPhase({ kind: 'idle' }), 6000)
    return () => window.clearTimeout(id)
  }, [phase])

  useEffect(
    () => () => {
      cancelled.current = true
      generation.current++
      recorder.current?.stop()
    },
    []
  )

  const start = async (): Promise<void> => {
    const token = ++generation.current
    cancelled.current = false
    const status = await window.yan.voice.status().catch(() => null)
    if (generation.current !== token || cancelled.current) return
    if (!status?.ready) {
      openSettings('voice')
      return
    }
    setPhase({ kind: 'preparing' })
    const prepared = await window.yan.voice.prepare().catch((error) => ({ ok: false, error: String(error) }))
    if (generation.current !== token || cancelled.current) return
    if (!prepared.ok) {
      setPhase({ kind: 'error', message: prepared.error ?? t('voice.notReady') })
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
      })
    } catch {
      if (generation.current !== token || cancelled.current) return
      setPhase({ kind: 'error', message: t('voice.micDenied') })
      return
    }
    if (generation.current !== token || cancelled.current) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    let stopped = false
    let failed = false
    let heard = ''
    let lastEmpty = ''
    let pending = Promise.resolve()
    const segmenter = new VoiceSegmenter()
    const fail = (message: string): void => {
      failed = true
      recorder.current?.stop()
      setPhase({ kind: 'error', message })
    }
    const send = (segment: Float32Array | null): void => {
      if (!segment) return
      const wav = encodeWav16k(segment)
      pending = pending
        .then(async () => {
          if (cancelled.current || generation.current !== token || failed) return
          const prompt = voicePrompt(status.language)
          const result = await window.yan.voice.transcribe(wav, status.language, prompt)
          if (cancelled.current || generation.current !== token) return
          if (!result.ok) {
            if (result.empty) lastEmpty = result.error
            else fail(result.error)
            return
          }
          const text = result.text.trim()
          if (!text || text === prompt) return
          heard += text
          onTextRef.current(text)
        })
        .catch((error) => {
          if (generation.current === token && !cancelled.current) fail(String(error))
        })
    }
    let resampler: VoiceResampler | null = null
    let capture: VoiceCapture
    try {
      capture = await openVoiceCapture(stream, (chunk) => {
        if (stopped || !resampler) return
        for (const segment of segmenter.push(resampler.push(chunk))) send(segment)
      })
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop())
      if (generation.current === token && !cancelled.current) setPhase({ kind: 'error', message: String(error) })
      return
    }
    resampler = new VoiceResampler(capture.sampleRate)
    recorder.current = {
      stop: () => {
        if (recorder.current === null || stopped) return
        recorder.current = null
        const finished = capture.stop().catch(() => undefined)
        if (cancelled.current) {
          stopped = true
          void finished.then(() => stream.getTracks().forEach((track) => track.stop()))
          if (generation.current === token) setPhase({ kind: 'idle' })
          return
        }
        if (!failed) setPhase({ kind: 'transcribing' })
        void finished.then(() => {
          stopped = true
          stream.getTracks().forEach((track) => track.stop())
          if (!cancelled.current && !failed) send(segmenter.finish())
          return pending
        }).then(() => {
          if (generation.current !== token || failed || cancelled.current) return
          setPhase(heard ? { kind: 'idle' } : { kind: 'error', message: lastEmpty || t('voice.nothingHeard') })
        })
      }
    }
    const at = Date.now()
    setNow(at)
    setPhase({ kind: 'recording', startedAt: at })
    await capture.start()
  }

  const stop = (): void => recorder.current?.stop()
  const cancel = (): void => {
    cancelled.current = true
    recorder.current?.stop()
    generation.current++
    setPhase({ kind: 'idle' })
  }

  if (!installed && phase.kind === 'idle') return null

  if (phase.kind === 'recording') {
    const seconds = Math.floor((now - phase.startedAt) / 1000)
    return (
      <span className="composer-voice" data-state="recording" data-testid="voice-recording">
        <span className="v3-visually-hidden" role="status">
          {t('voice.recordingAnnouncement')}
        </span>
        <span className="composer-voice-dot" aria-hidden />
        <span className="composer-voice-time">{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</span>
        <IconButton data-t3-btn
          size="sm"
          className="composer-voice-action"
          aria-label={t('voice.stop')}
          data-testid="voice-stop"
          onPress={stop}
        >
          <Square size={12} aria-hidden />
        </IconButton>
        <IconButton data-t3-btn
          size="sm"
          className="composer-voice-action"
          aria-label={t('voice.cancel')}
          data-testid="voice-cancel"
          onPress={cancel}
        >
          <X size={12} aria-hidden />
        </IconButton>
      </span>
    )
  }

  const busy = disabled || phase.kind === 'preparing' || phase.kind === 'transcribing'
  return (
    <span className="composer-voice" data-state={phase.kind}>
      <IconButton data-t3-btn variant="ghost" size="md" isDisabled={busy} preventFocusOnPress onPress={() => void start()} aria-label={t('voice.start')} data-testid="voice-start">
        <Mic aria-hidden />
      </IconButton>
      {phase.kind === 'preparing' ? <span className="composer-voice-state">{t('voice.preparing')}</span> : null}
      {phase.kind === 'transcribing' ? <span className="composer-voice-state">{t('voice.transcribing')}</span> : null}
      {phase.kind === 'error' ? (
        <span className="composer-voice-error" role="alert" data-testid="voice-error">
          {phase.message}
        </span>
      ) : null}
    </span>
  )
}
