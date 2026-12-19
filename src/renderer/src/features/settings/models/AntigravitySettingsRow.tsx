import { useI18n } from '../../../i18n'
import { useAntigravityDiscovery } from '../../../state/antigravity-discovery'
import { useStore } from '../../../state/store'
import { providerFavicon } from '../../../patterns/provider-favicon'
import { RefreshCw } from '../../../ui/icons'
import { Badge, Button, SettingsInlineAlert, SettingsLine } from '../coss/kit'

export function AntigravitySettingsRow() {
  const { lang } = useI18n()
  const en = lang === 'en-US'
  const cwd = useStore((s) => s.session?.cwd ?? s.settings?.cwd)
  const { discovery, discover } = useAntigravityDiscovery(cwd)
  const count = discovery?.models?.length ?? 0
  const sessionTier = useStore((s) => s.session?.antigravity?.tier)
  const tier = discovery?.tier ?? sessionTier
  const empty = discovery?.models?.length === 0
  const loading = !!discovery?.loading
  const actionLabel = loading ? (en ? 'Checking' : '正在检测')
    : discovery?.error || empty ? (en ? 'Retry' : '重新检测')
      : count > 0 ? (en ? 'Refresh' : '刷新模型') : (en ? 'Connect CLI' : '连接 CLI')
  const error = !loading && (discovery?.error || empty) ? discovery?.error ?? (en ? 'The CLI returned no models.' : 'CLI 没有返回可用模型。') : null
  return (
    <SettingsLine
      settingId="models-antigravity"
      testId="ms-service-antigravity"
      label={
        <span className="flex items-center gap-2">
          <img src={providerFavicon('antigravity') ?? undefined} width={16} height={16} alt="" />
          Antigravity
          {tier?.name ? <Badge variant="outline" size="sm" data-testid="ms-antigravity-tier">{tier.name}</Badge> : null}
          {count > 0 ? <Badge variant="success" size="sm">{en ? `${count} models` : `${count} 个模型`}</Badge> : null}
        </span>
      }
      description={
        <>
          {en ? 'Uses the Google account in the Antigravity CLI. ' : '用 Antigravity CLI 里登录的 Google 账号。'}
          <a
            href="https://antigravity.google/docs/getting-started?tab=cli"
            className="text-foreground underline underline-offset-2"
            onClick={(event) => {
              event.preventDefault()
              void window.yan.browser.openExternal('https://antigravity.google/docs/getting-started?tab=cli')
            }}
          >
            {en ? 'Install the CLI' : '安装 CLI'}
          </a>
          {error ? <SettingsInlineAlert>{error}</SettingsInlineAlert> : null}
        </>
      }
      control={
        <Button variant="outline" size="sm" disabled={!cwd || loading} onClick={() => discover(true)} data-testid="ms-antigravity-connect">
          <RefreshCw className={loading ? 'size-3.5 animate-spin motion-reduce:animate-none' : 'size-3.5'} aria-hidden="true" />
          {actionLabel}
        </Button>
      }
    />
  )
}
