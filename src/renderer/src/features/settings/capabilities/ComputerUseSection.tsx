import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import type { ComputerUseStatusView } from '../../../../../shared/ipc'
import { Download, ExternalLink, RefreshCw, Tag } from '../../../ui/icons'
import { SettingsSwitch } from '../coss/kit'
import { Actions, Done, Entry, IconAction, MainAction, Meta, Note, Warn } from './rows'

const REPO = 'https://github.com/cursortouch/windows-mcp'
const UV_DOCS = 'https://docs.astral.sh/uv/getting-started/installation/'
const RELEASES = 'https://pypi.org/project/windows-mcp/#history'

export function ComputerUseSection(): ReactElement | null {
  const t = useT()
  const [status, setStatus] = useState<ComputerUseStatusView | null>(null)
  const [busy, setBusy] = useState<'uv' | 'toggle' | 'resolve' | null>(null)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [manual, setManual] = useState(false)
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

  const installUv = async (): Promise<void> => {
    setBusy('uv')
    setResult(null)
    try {
      const r = await window.yan.computerUse.installUv()
      if (!alive.current) return
      setManual(!!r.needsManual)
      setResult({ ok: r.ok, text: r.ok ? t('cu.uvInstalled') : [r.error, r.log].filter(Boolean).join('\n') })
    } catch (cause) {
      if (alive.current) setResult({ ok: false, text: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      if (alive.current) setBusy(null)
    }
    if (alive.current) await refresh()
  }

  const toggle = async (next: boolean): Promise<void> => {
    setBusy('toggle')
    setResult(null)
    try {
      const r = await window.yan.computerUse.set(next)
      if (!alive.current) return
      setResult(r.ok ? (next ? { ok: true, text: t('cu.enabled') } : null) : { ok: false, text: [r.error, r.log].filter(Boolean).join('\n') })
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
          disabled={!status?.uvx || busy !== null}
          onChange={(next) => void toggle(next)}
          testId="cap-computer-use-switch"
        />
      }
    >
      {busy === 'toggle' ? <Meta>{status?.enabled ? t('cu.disabling') : t('cu.preparing')}</Meta> : null}
      {statusError ? <Warn>{statusError}</Warn> : null}
      {status && !status.uvx ? (
        <>
          <Note tone="caution">{t('cu.needUv')}</Note>
          <Actions>
            {status.canInstallUv ? (
              <MainAction icon={Download} disabled={busy !== null} loading={busy === 'uv'} onClick={() => void installUv()}>
                {busy === 'uv' ? t('cu.uvInstalling') : t('cu.installUv')}
              </MainAction>
            ) : null}
            {!status.canInstallUv || manual ? (
              <MainAction icon={ExternalLink} onClick={() => open(UV_DOCS)}>
                {t('cu.uvDocs')}
              </MainAction>
            ) : null}
          </Actions>
        </>
      ) : null}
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
