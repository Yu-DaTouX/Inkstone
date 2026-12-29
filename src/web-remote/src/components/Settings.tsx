import { useEffect, useState, type ReactElement } from 'react'
import { ArrowLeft, ChevronRight, Monitor, Plus, Unplug } from '@icons'
import type { Connection, RemoteClient } from '../api/client'
import { channelLabel } from '../api/channel-label'
import { disableWebPush, enableWebPush, getPushSupportState, type PushSupportState } from '../api/push'
import type { SidebarLayoutPref, ThemePref } from '../api/storage'
import { ConfirmSheet } from './ActionSheet'
import { HostPreferences } from './HostPreferences'
import { SetChoice, SetRow, SetSection, SetToggle } from './SettingRows'
import { SshSection } from './SshSection'

const PUSH_NOTE: Partial<Record<PushSupportState, string>> = {
  unsupported: '这个浏览器不支持',
  desktop: '面板收起时用系统通知提醒',
  'native-app': 'App 里还没有，暂时请用手机浏览器打开网页版',
  'needs-https': '需要 HTTPS：用中继或 Tailscale Serve',
  'needs-ios-homescreen': '先在 Safari 里「添加到主屏幕」，再从图标打开',
  denied: '通知被拒绝了，先到系统设置里允许'
}

function PushToggle({ client }: { client: RemoteClient }): ReactElement {
  const [state, setState] = useState<PushSupportState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    void getPushSupportState(client).then(
      (next) => { if (current) setState(next) },
      (cause) => { if (current) setError(String(cause)) }
    )
    return () => { current = false }
  }, [client])

  const change = async (on: boolean): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      if (on) {
        const res = await enableWebPush(client)
        if (!res.ok) setError(res.error || '没能开启')
        setState(await getPushSupportState(client))
      } else {
        await disableWebPush(client)
        setState('ready')
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  const on = state === 'subscribed' || state === 'desktop'
  return (
    <SetToggle label="后台提醒" detail={error || (state && PUSH_NOTE[state]) || '审批、提问和任务完成时通知我'}
      on={on} disabled={busy || (state !== 'ready' && state !== 'subscribed')} onChange={(next) => void change(next)} testId="remote-push-toggle" />
  )
}

const THEMES = [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色'], ['oled', '纯黑']] as const satisfies readonly (readonly [ThemePref, string])[]
const LAYOUTS = [['grouped', '按项目分组'], ['flat', '平铺']] as const satisfies readonly (readonly [SidebarLayoutPref, string])[]

export function Settings({ client, connection, connections, theme, onThemeChange, sidebarLayout, onSidebarLayoutChange, onSwitchConnection, onAddDevice, onUnpair, onUsage }: {
  client: RemoteClient
  connection: Connection
  connections: readonly Connection[]
  theme: ThemePref
  onThemeChange: (pref: ThemePref) => void
  /** 手机上没有侧栏，不给就不显示这一项 */
  sidebarLayout?: SidebarLayoutPref
  onSidebarLayoutChange: (layout: SidebarLayoutPref) => void
  onSwitchConnection: (id: string) => void
  onAddDevice: () => void
  onUnpair: () => Promise<void>
  /** 面板里已有「配额」标签时不用再给入口 */
  onUsage?: () => void
}): ReactElement {
  const [asking, setAsking] = useState(false)
  const [subpage, setSubpage] = useState<'root' | 'host'>('root')
  if (subpage === 'host') {
    return (
      <div className="rw-settings">
        <div className="rw-settings-subhead">
          <button type="button" className="ui-bare-btn rw-settings-back" onClick={() => setSubpage('root')} data-testid="remote-host-settings-back">
            <ArrowLeft size={16} /><span>返回设置</span>
          </button>
        </div>
        <HostPreferences key={connection.deviceId} client={client} />
      </div>
    )
  }
  return (
    <div className="rw-settings">
      <SetSection title="外观">
        <SetChoice label="外观" value={theme} options={THEMES} onChange={onThemeChange} />
        {sidebarLayout ? <SetChoice label="侧栏排列" value={sidebarLayout} options={LAYOUTS} onChange={onSidebarLayoutChange} /> : null}
      </SetSection>
      <SetSection title="提醒" testId="remote-push-card"><PushToggle key={connection.id} client={client} /></SetSection>
      <SshSection client={client} />
      <SetSection title="这台电脑">
        <SetRow label={connection.computerName} icon={<Monitor size={18} />}
          detail={[channelLabel(Boolean(connection.relay.direct?.length), Boolean(connection.relay.join)), connection.fingerprint ? `指纹 ${connection.fingerprint}` : ''].filter(Boolean).join('\n')} />
        <SetRow label="电脑端全局设置" detail="执行权限、回复详略、自动继续与防休眠" onPress={() => setSubpage('host')} trailing={<ChevronRight size={14} />} testId="remote-host-settings-entry" />
        {onUsage ? <SetRow label="配额" onPress={onUsage} trailing={<ChevronRight size={14} />} testId="remote-open-usage" /> : null}
        <SetRow label="解除配对" icon={<Unplug size={18} />} danger onPress={() => setAsking(true)} testId="remote-unpair" />
      </SetSection>
      <SetSection title={connections.length > 1 ? '其他电脑' : undefined}>
        {connections.filter((c) => c.id !== connection.id).map((c) => (
          <SetRow key={c.id} label={c.computerName} icon={<Monitor size={18} />} trailing={<ChevronRight size={14} />} onPress={() => onSwitchConnection(c.id)} />
        ))}
        <SetRow label="配对新电脑" icon={<Plus size={18} />} onPress={onAddDevice} />
      </SetSection>
      {asking ? (
        <ConfirmSheet title="解除配对" text={`解除后，要重新扫码才能连接「${connection.computerName}」。`} action="解除配对" onConfirm={() => void onUnpair()} onClose={() => setAsking(false)} />
      ) : null}
    </div>
  )
}
