import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import type { BrowserLoginImportStart } from '../../../../shared/ipc'
import { ArrowRight, Check, Copy, Folder, FolderOpen, TriangleAlert } from '../../ui/icons'
import { Button, Spinner } from '../../ui'
import { useT } from '../../i18n'

// Users who already have the extension connect within a second or two; the
// steps only appear when the wait suggests a first-time setup.
const GUIDE_DELAY_MS = 2500

const CHROMIUM = /chrome|chromium|edge|msedge/i

function CopyButton({ value, label, testId }: { value: string; label: string; testId: string }): ReactElement {
  const t = useT()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <Button
      size="xs"
      variant="secondary"
      icon={copied ? <Check size={12} /> : <Copy size={12} />}
      data-testid={testId}
      onPress={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => undefined)}
    >
      {copied ? t('browser.importGuide.copied') : label}
    </Button>
  )
}

function Step({ n, figure, title, detail, action }: { n: number; figure: ReactNode; title: string; detail?: string; action?: ReactNode }): ReactElement {
  return (
    <li className="v3-import-guide__step">
      <span className="v3-import-guide__figure" aria-hidden="true">{figure}</span>
      <span className="v3-import-guide__text">
        <span className="v3-import-guide__title"><span className="v3-import-guide__num">{n}</span>{title}</span>
        {detail ? <span className="v3-import-guide__detail">{detail}</span> : null}
      </span>
      {action ? <span className="v3-import-guide__action">{action}</span> : null}
    </li>
  )
}

export function LoginImportGuide({ guide, connected, waitingText }: { guide: BrowserLoginImportStart; connected: boolean; waitingText: string }): ReactElement {
  const t = useT()
  const [late, setLate] = useState(false)
  const [folderFailed, setFolderFailed] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), GUIDE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [guide.id])

  if (connected) {
    return (
      <span className="v3-import-guide__status" data-testid="login-import-connected">
        <Check size={14} aria-hidden="true" className="v3-import-guide__ok" />
        {t('browser.importGuide.connected')}
      </span>
    )
  }
  const elsewhere = !guide.opened ? t('browser.importGuide.notOpened') : guide.defaultBrowser && !CHROMIUM.test(guide.defaultBrowser) ? t('browser.importGuide.otherDefault', { name: guide.defaultBrowser }) : ''
  if (!late && !elsewhere) return <span>{waitingText}</span>

  return (
    <section className="v3-import-guide" data-testid="login-import-guide" aria-label={t('browser.importGuide.title')}>
      <span className="v3-import-guide__head">{t('browser.importGuide.title')}</span>
      {elsewhere ? (
        <span className="v3-import-guide__warn" data-testid="login-import-elsewhere">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{elsewhere}</span>
          <CopyButton value={guide.url} label={t('browser.importGuide.copyLink')} testId="login-import-copy-link" />
        </span>
      ) : null}
      <ol className="v3-import-guide__steps">
        <Step
          n={1}
          figure={<span className="v3-import-guide__bar">chrome://extensions</span>}
          title={t('browser.importGuide.step1')}
          detail={t('browser.importGuide.step1Detail')}
          action={<CopyButton value="chrome://extensions" label={t('browser.importGuide.copy')} testId="login-import-copy-address" />}
        />
        <Step
          n={2}
          figure={<span className="v3-import-guide__switch"><span /></span>}
          title={t('browser.importGuide.step2')}
          detail={t('browser.importGuide.step2Detail')}
        />
        <Step
          n={3}
          figure={<span className="v3-import-guide__drag"><Folder size={16} /><ArrowRight size={12} /></span>}
          title={t('browser.importGuide.step3')}
          detail={folderFailed ? t('browser.importGuide.folderFailed') : t('browser.importGuide.step3Detail')}
          action={
            <Button
              size="xs"
              variant="secondary"
              icon={<FolderOpen size={12} />}
              data-testid="login-import-open-folder"
              onPress={() => void window.yan.browser.showLoginImportExtension().then(() => setFolderFailed(false), () => setFolderFailed(true))}
            >
              {t('browser.importGuide.openFolder')}
            </Button>
          }
        />
      </ol>
      <span className="v3-import-guide__status">
        <Spinner size="xs" />
        {t('browser.importGuide.waiting')}
      </span>
    </section>
  )
}
