import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import type { ComputerUseStatusView } from '../../../../../shared/ipc'
import { RefreshCw, Tag } from '../../../ui/icons'
import { SettingsSwitch } from '../coss/kit'
import { Actions, Done, Entry, IconAction, MainAction, Meta, Warn } from './rows'

const REPO = 'https://github.com/trycua/cua/tree/main/libs/cua-driver'
const RELEASES = 'https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.73.7'

export function ComputerUseSection(): ReactElement | null {
  const t = useT()
  const [status, setStatus] = useState<ComputerUseStatusView | null>(null)
  const [busy, setBusy] = useState<'toggle' | 'resolve' | null>(null)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [statusError, setStatusError] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const next = await window.yan.computerUse.status()
      if (!alive.current) return
      setStatus(next)
      setStatusError('')
    } catch (cause) {
      if (!alive.current) return
      setStatus(null)
      setStatusError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])

  if (status && !status.supported) return null

  const toggle = async (next: boolean): Promise<void> => {
    setBusy('toggle')
    setResult(null)
    try {
      const r = await window.yan.computerUse.set(next)
      if (!alive.current) return
      if (!r.cancelled) setResult(r.ok ? (next ? { ok: true, text: t('cu.enabled') } : null) : { ok: false, text: [r.error, r.log].filter(Boolean).join('\n') })
    } catch (cause) {
      if (alive.current) setResult({ ok: false, text: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      if (alive.current) setBusy(null)
    }
    if (alive.current) await refresh()
  }

  const resolveInteraction = async (): Promise<void> => {
    setBusy('resolve')
    try {
      const next = await window.yan.computerUse.resolveInteraction()
      if (alive.current) setStatus(next)
    } catch (cause) {
      if (alive.current) setResult({ ok: false, text: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  const open = (url: string): void => void window.yan.browser.openExternal(url)
  return (
    <Entry
      testId="cap-computer-use"
      full
      settingId="caps-tools-computer-use"
      name={t('cu.title')}
      href={REPO}
      nameTitle={t('cu.repo')}
      meta={[t('cu.desc')]}
      actions={<>
        <IconAction label={t('set.extRecheck')} icon={RefreshCw} disabled={busy !== null} onClick={() => void refresh()} testId="cap-computer-use-recheck" />
        <IconAction label={t('set.releasePage')} icon={Tag} onClick={() => open(RELEASES)} testId="cap-computer-use-releases" />
      </>}
      control={
        <SettingsSwitch
          label={t('cu.title')}
          checked={!!status?.enabled}
          disabled={!status || busy !== null}
          onChange={(next) => void toggle(next)}
          testId="cap-computer-use-switch"
        />
      }
    >
      {busy === 'toggle' ? <Meta>{status?.enabled ? t('cu.disabling') : t('cu.preparing')}</Meta> : null}
      {statusError ? <Warn>{statusError}</Warn> : null}
      {result ? (result.ok ? <Done>{result.text}</Done> : <Warn>{result.text}</Warn>) : null}
      {status?.interactionUncertain ? (
        <>
          <Warn>{t('cu.uncertain')}</Warn>
          <Actions>
            <MainAction disabled={busy !== null} loading={busy === 'resolve'} onClick={() => void resolveInteraction()} testId="cap-computer-use-resolve">
              {t('cu.resolveUncertain')}
            </MainAction>
          </Actions>
        </>
      ) : null}
    </Entry>
  )
}
