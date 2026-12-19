import { useEffect, useState, type JSX } from 'react'
import { Check, Copy, X } from '../../ui/icons'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { useRightPanel, watchSurface } from '../../state/right-panel'
import { listenSessionWatch, useSessionWatch } from '../../state/session-watch'
import { Notice } from '../../ui'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter, FormField } from '../../ui-coss/form-dialogs'
import { openSettingsDialog } from '../settings/root/deep-link'
import { requestSettingReveal } from '../settings/search/search-model'
import { watchText } from './watch-text'
import './watch.css'

const LOOPBACK = /^(127\.|localhost$|::1$)/

// 邀请只带直连地址：服务只监听本机时，别的电脑拿到邀请也连不上，不生成，直接带去改监听地址
function openListenAddress(onClose: () => void): void {
  onClose()
  openSettingsDialog('devices')
  requestSettingReveal({ section: 'devices', id: 'devices-bind' })
}

function ShareBody({ sessionId, title, onClose }: { sessionId: string; title: string; onClose: () => void }): JSX.Element {
  const { lang } = useI18n()
  const text = watchText(lang)
  const share = useSessionWatch((s) => s.shares[sessionId])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [remoteOff, setRemoteOff] = useState(false)
  const [copied, setCopied] = useState(false)
  const [loopback, setLoopback] = useState(false)

  useEffect(() => {
    let alive = true
    void window.yan.remote.status().then((status) => {
      if (alive) setLoopback(!!status?.running && LOOPBACK.test(status.host))
    }, () => undefined)
    void window.yan.sessionShare.get(sessionId).then((view) => {
      if (alive) useSessionWatch.getState().setShare(sessionId, view)
    }, () => undefined)
    return () => {
      alive = false
    }
  }, [sessionId])

  const start = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setRemoteOff(false)
    try {
      const result = await window.yan.sessionShare.start(sessionId, title)
      if (result.ok) useSessionWatch.getState().setShare(sessionId, result.share)
      else {
        setError(result.error)
        setRemoteOff(result.reason === 'remote-off')
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const stop = async (): Promise<void> => {
    setBusy(true)
    try {
      await window.yan.sessionShare.stop(sessionId)
      useSessionWatch.getState().setShare(sessionId, null)
    } finally {
      setBusy(false)
    }
  }

  const copy = (): void => {
    if (!share) return
    void navigator.clipboard.writeText(share.invite).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }, () => setError(text.copy))
  }

  const remove = async (deviceId: string): Promise<void> => {
    const next = await window.yan.sessionShare.removeViewer(sessionId, deviceId).catch(() => null)
    useSessionWatch.getState().setShare(sessionId, next)
  }

  return (
    <>
      {share || error || (loopback && !share) ? (
        <FormDialogBody>
          {loopback && !share ? (
            <Notice tone="ask" compact data-testid="watch-share-loopback">
              {text.shareLoopback}
            </Notice>
          ) : null}
          {share ? (
            <>
              <FormField
                label={text.shareInviteLabel}
                hint={text.shareInviteHint}
                value={share.invite}
                onChange={() => undefined}
                readOnly
                multiline
                mono
                rows={4}
                data-testid="watch-share-invite"
              />
              <p className="watch-dialog-section">{text.viewers}</p>
              {share.viewers.length ? (
                <ul className="watch-dialog-viewers" data-testid="watch-share-viewers">
                  {share.viewers.map((viewer) => (
                    <li key={viewer.id} className="watch-dialog-viewer">
                      <span title={viewer.name}>{viewer.name}</span>
                      <Button size="icon-sm" variant="ghost" aria-label={text.removeViewer(viewer.name)} title={text.removeViewer(viewer.name)} onClick={() => void remove(viewer.id)}>
                        <X aria-hidden />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="watch-dialog-hint">{text.viewersEmpty}</p>
              )}
            </>
          ) : null}
          {error ? (
            <Notice tone="fail" compact data-testid="watch-share-error">
              {error}
            </Notice>
          ) : null}
        </FormDialogBody>
      ) : null}
      <FormDialogFooter align={share || remoteOff ? 'between' : 'end'}>
        {share ? (
          <Button variant="destructive-outline" loading={busy} onClick={() => void stop()} data-testid="watch-share-stop">
            {text.shareStop}
          </Button>
        ) : remoteOff ? (
          <Button variant="outline" onClick={() => { onClose(); openSettingsDialog('devices') }}>
            {text.openDeviceSettings}
          </Button>
        ) : null}
        {!share && loopback ? (
          <Button onClick={() => openListenAddress(onClose)} data-testid="watch-share-open-settings">
            {text.openDeviceSettings}
          </Button>
        ) : share ? (
          <Button onClick={copy} data-testid="watch-share-copy">
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied ? text.copied : text.copy}
          </Button>
        ) : (
          <Button loading={busy} onClick={() => void start()} data-testid="watch-share-start">
            {text.shareStart}
          </Button>
        )}
      </FormDialogFooter>
    </>
  )
}

function JoinBody({ onClose }: { onClose: () => void }): JSX.Element {
  const { lang } = useI18n()
  const text = watchText(lang)
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const join = async (): Promise<void> => {
    if (!invite.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await window.yan.watch.join(invite.trim())
      if (!result.ok) {
        setError(result.error)
        return
      }
      useSessionWatch.getState().adopt(result.watch)
      const panel = useRightPanel.getState()
      panel.open(watchSurface(result.watch.id, result.watch.title || text.readOnly))
      panel.setOpen(true)
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <FormDialogBody data-testid="watch-join-dialog">
        <FormField
          label={text.joinLabel}
          placeholder={text.joinPlaceholder}
          value={invite}
          onChange={(value) => {
            setInvite(value)
            setError('')
          }}
          multiline
          mono
          rows={4}
          autoFocus
          data-testid="watch-join-input"
        />
        {error ? (
          <Notice tone="fail" compact data-testid="watch-join-error">
            {error}
          </Notice>
        ) : null}
      </FormDialogBody>
      <FormDialogFooter>
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          {text.cancel}
        </Button>
        <Button disabled={!invite.trim()} loading={busy} onClick={() => void join()} data-testid="watch-join-submit">
          {text.join}
        </Button>
      </FormDialogFooter>
    </>
  )
}

export function SessionWatchDialogs(): JSX.Element | null {
  const { lang } = useI18n()
  const text = watchText(lang)
  const dialog = useSessionWatch((s) => s.dialog)
  const acquireOverlayBlocker = useStore((s) => s.acquireOverlayBlocker)
  useEffect(() => listenSessionWatch(), [])
  useEffect(() => (dialog ? acquireOverlayBlocker('session-watch') : undefined), [dialog, acquireOverlayBlocker])
  if (!dialog) return null
  const close = (): void => useSessionWatch.getState().closeDialog()
  return (
    <FormDialog
      dismissible
      title={dialog.kind === 'share' ? `${text.shareTitle} · ${dialog.title}` : text.joinTitle}
      description={dialog.kind === 'share' ? text.shareLead : text.joinLead}
      onClose={close}
      testId={dialog.kind === 'share' ? 'watch-share-dialog' : undefined}
    >
      {dialog.kind === 'share' ? <ShareBody sessionId={dialog.sessionId} title={dialog.title} onClose={close} /> : <JoinBody onClose={close} />}
    </FormDialog>
  )
}
