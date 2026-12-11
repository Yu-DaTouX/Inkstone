import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { Plus, Trash2 } from '../../ui/icons'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { EmptyState, Notice } from '../../ui'
import { Button } from '../../ui-coss/button'
import { Input } from '../../ui-coss/input'
import { FormDialog, FormDialogBody, FormDialogFooter } from '../../ui-coss/form-dialogs'
import { siteLabelOf } from './site-label'
import { browserText } from './browser-text'
import './browser.css'

export function AllowedSitesDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }): ReactElement | null {
  const { lang } = useI18n()
  const text = browserText(lang)
  const acquireOverlayBlocker = useStore((s) => s.acquireOverlayBlocker)
  const [sites, setSites] = useState<string[]>([])
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setSites(await window.yan.browser.allowedSites())
    } catch {
      setError(text.sitesLoadError)
    }
  }, [text])

  useEffect(() => {
    if (!isOpen) return undefined
    setDraft('')
    setError('')
    void refresh()
    return acquireOverlayBlocker('browser-allowed-sites')
  }, [isOpen, refresh, acquireOverlayBlocker])

  const add = async (): Promise<void> => {
    if (busy || !draft.trim()) return
    setBusy(true)
    setError('')
    try {
      const result = await window.yan.browser.addAllowedSite(draft.trim())
      setSites(result.list)
      if (result.result === 'ok') setDraft('')
      else setError(text.sitesError(result.result))
    } catch {
      setError(text.sitesLoadError)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (origin: string): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await window.yan.browser.removeAllowedSite(origin)
      setSites(result.list)
    } catch {
      setError(text.sitesLoadError)
    } finally {
      setBusy(false)
    }
  }

  const clear = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      setSites(await window.yan.browser.clearAllowedSites())
    } catch {
      setError(text.sitesLoadError)
    } finally {
      setBusy(false)
    }
  }

  if (!isOpen) return null
  return (
    <FormDialog title={text.sitesTitle} description={text.sitesDescription} onClose={onClose} scrim={false} dismissible testId="browser-allowed-sites">
      <FormDialogBody className="v3-browser-sites">
        <div className="v3-browser-sites__add">
          <Input
            className="v3-browser-sites__add-field"
            aria-label={text.sitesAddLabel}
            placeholder={text.sitesAddPlaceholder}
            spellCheck={false}
            autoComplete="off"
            value={draft}
            onValueChange={(value) => {
              setDraft(value)
              setError('')
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void add()
              }
            }}
            data-testid="browser-allowed-sites-input"
          />
          <Button variant="outline" disabled={!draft.trim()} loading={busy} onClick={() => void add()} data-testid="browser-allowed-sites-add">
            <Plus aria-hidden="true" />
            {text.sitesAdd}
          </Button>
        </div>
        {error ? (
          <Notice tone="fail" compact data-testid="browser-allowed-sites-error">
            {error}
          </Notice>
        ) : null}
        {sites.length === 0 ? (
          <EmptyState size="sm" role="status" title={text.sitesEmpty} />
        ) : (
          <ul className="v3-browser-sites__rows" data-testid="browser-allowed-sites-list">
            {sites.map((origin) => {
              const label = siteLabelOf(origin)
              return (
                <li key={origin} className="v3-browser-sites__row" data-origin={origin}>
                  <span className="v3-browser-sites__label" title={origin}>{label}</span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={text.sitesRemove(label)}
                    title={text.sitesRemove(label)}
                    disabled={busy}
                    onClick={() => void remove(origin)}
                    data-testid="browser-allowed-sites-remove"
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </FormDialogBody>
      <FormDialogFooter align="between">
        <Button variant="destructive-outline" disabled={sites.length === 0 || busy} onClick={() => void clear()} data-testid="browser-allowed-sites-clear">
          {text.sitesClear}
        </Button>
        <Button onClick={onClose} data-testid="browser-allowed-sites-done">
          {text.sitesDone}
        </Button>
      </FormDialogFooter>
    </FormDialog>
  )
}
