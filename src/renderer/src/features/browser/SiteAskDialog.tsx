import { useEffect, useState, type ReactElement } from 'react'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { subscribePush } from '../../state/push-subscription'
import { MiddleTruncate } from '../../ui'
import { Button } from '../../ui-coss/button'
import { FormDialog, FormDialogBody, FormDialogFooter, FormDialogText } from '../../ui-coss/form-dialogs'
import { browserText } from './browser-text'
import './browser.css'

interface SiteAsk {
  id: string
  origin: string
  url: string
}

export function BrowserSiteAskDialog(): ReactElement | null {
  const { lang } = useI18n()
  const text = browserText(lang)
  const acquireOverlayBlocker = useStore((s) => s.acquireOverlayBlocker)
  const [asks, setAsks] = useState<SiteAsk[]>([])
  const ask = asks[0] ?? null

  useEffect(
    () =>
      subscribePush('browser-site-ask', (msg) => {
        const request = msg.payload
        if ('expired' in request) {
          setAsks((prev) => prev.filter((item) => item.id !== request.id))
          return
        }
        setAsks((prev) => (prev.some((item) => item.id === request.id) ? prev : [...prev, request]))
      }),
    []
  )

  useEffect(() => {
    if (!ask) return undefined
    return acquireOverlayBlocker('browser-site-ask')
  }, [ask, acquireOverlayBlocker])

  if (!ask) return null

  const decide = (allowed: boolean): void => {
    void window.yan.browser.siteAskAnswer(ask.id, allowed).catch(() => undefined)
    setAsks((prev) => prev.filter((item) => item.id !== ask.id))
  }

  return (
    <FormDialog
      dismissible
      size="sm"
      title={text.siteAskTitle}
      description={<span data-testid="browser-site-ask-origin">{text.siteAskLead(ask.origin)}</span>}
      onClose={() => decide(false)}
      testId="browser-site-ask"
    >
      <FormDialogBody>
        <FormDialogText mono>
          <MiddleTruncate value={ask.url} />
        </FormDialogText>
        <FormDialogText>{text.siteAskDetail}</FormDialogText>
      </FormDialogBody>
      <FormDialogFooter>
        <Button variant="outline" data-testid="browser-site-ask-deny" onClick={() => decide(false)}>
          {text.siteAskDeny}
        </Button>
        <Button data-testid="browser-site-ask-allow" onClick={() => decide(true)}>
          {text.siteAskAllow}
        </Button>
      </FormDialogFooter>
    </FormDialog>
  )
}
