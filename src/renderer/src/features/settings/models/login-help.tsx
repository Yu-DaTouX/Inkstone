import { useEffect, useState, type ReactElement } from 'react'
import { Globe } from '../../../ui/icons'
import { Button } from '../coss/kit'
import { useModelsText } from './models-text'

const STUCK_AFTER_MS = 60_000

export function NetworkSettingsButton(): ReactElement {
  const text = useModelsText()
  const [manual, setManual] = useState(false)
  if (manual) return <span className="text-muted-foreground text-xs">{text('networkSettingsManual')}</span>
  return (
    <Button
      variant="outline"
      size="sm"
      title={text('networkSettingsHint')}
      data-testid="ms-network-settings"
      onClick={() => {
        void window.yan.openNetworkSettings().then((r) => setManual(!r.ok), () => setManual(true))
      }}
    >
      <Globe className="size-3.5" aria-hidden="true" />
      {text('networkSettings')}
    </Button>
  )
}

export function LoginMessageBody({ text: message, detail, network }: { text: string; detail?: string; network?: boolean }): ReactElement {
  const text = useModelsText()
  if (!detail && !network) return <>{message}</>
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0">{message}</p>
      {network ? (
        <div>
          <NetworkSettingsButton />
        </div>
      ) : null}
      {detail ? (
        <details className="text-muted-foreground text-xs" data-testid="ms-login-detail">
          <summary className="cursor-pointer select-none outline-none hover:text-foreground focus-visible:text-foreground">{text('loginDetail')}</summary>
          <p className="m-0 mt-1 break-all font-mono select-text">{detail}</p>
        </details>
      ) : null}
    </div>
  )
}

/** 登录等待超过一分钟时出现：告诉用户多半是网络，给网络设置；取消沿用这一行已有的「取消」 */
export function LoginStuckHint(): ReactElement | null {
  const text = useModelsText()
  const [stuck, setStuck] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setStuck(true), STUCK_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [])
  if (!stuck) return null
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" role="status" data-testid="ms-login-stuck">
      <span className="font-medium text-foreground">{text('loginStuck')}</span>
      <span className="me-auto text-muted-foreground">{text('loginStuckDesc')}</span>
      <NetworkSettingsButton />
    </div>
  )
}
