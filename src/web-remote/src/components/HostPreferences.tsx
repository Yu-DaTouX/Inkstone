import { useEffect, useState, type ReactElement } from 'react'
import {
  needsPreferenceConfirmation, preferenceOptions, type PreferenceChange, type RemotePreferences
} from '@shared/remote-preferences'
import { RefreshCw } from '@icons'
import type { RemoteClient } from '../api/client'
import { suggestionInks } from '@shared/suggestion-ink'
import { TermSpinner } from './DesktopUi'
import { SetChoice, SetRow, SetSection, SetToggle } from './SettingRows'

const groups = {
  permissionMode: ['执行权限', '有疑问就问我', '只拦危险操作', '全部放开'],
  responseDetail: ['回复详略', '简洁', '标准', '详细'],
  thinkingDisplay: ['思考显示', '摘要', '实时更新'],
  suggestionInk: ['荧光笔颜色', '绿', '黄', '蓝', '紫', '粉']
} as const

const toggles = {
  guardOutsideWrites: '写入项目外文件前询问',
  checkpointsEnabled: '文件检查点',
  nativeWebSearch: '原生联网搜索',
  visualAnswers: '可视化回答',
  streamLoopAutoContinue: '流式输出中断后自动继续',
  quotaAutoResume: '额度恢复后自动继续',
  promptSuggestions: '输入建议',
  keepAwake: '保持唤醒',
  keepAwakeWhileWorking: '任务运行时防止电脑休眠',
  keepAwakeOnBattery: '使用电池时也保持唤醒'
} as const

export function HostPreferences({ client }: { client: RemoteClient }): ReactElement {
  const [settings, setSettings] = useState<RemotePreferences | null>(null)
  const [pending, setPending] = useState<PreferenceChange | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let active = true
    setPending(null)
    setSettings(null)
    setError('')
    void client.preferences().then(next => { if (active) setSettings(next) }, () => {
      if (active) setError('无法读取设置，请检查连接或更新电脑端')
    })
    return () => { active = false }
  }, [client, refresh])

  const save = async (change: PreferenceChange): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    setPending(null)
    try {
      setSettings(await client.preferences(change))
    } catch {
      setSettings(null)
      setError('没有保存，或已在其他设备上改过')
    } finally {
      setBusy(false)
    }
  }
  const choose = (key: keyof RemotePreferences, value: PreferenceChange['value']): void => {
    if (!settings || busy || pending || settings[key] === value) return
    const change = { key, value, expected: settings[key] }
    if (needsPreferenceConfirmation(key, value, settings[key])) setPending(change)
    else void save(change)
  }

  const toggle = (key: keyof typeof toggles): ReactElement | null => {
    // 旧版电脑端不返回新开关，点了也存不下
    if (typeof settings?.[key] !== 'boolean') return null
    const covered = key === 'keepAwakeWhileWorking' && settings.keepAwake
    const disabled = (key === 'guardOutsideWrites' && settings.permissionMode !== 'danger') ||
      (key === 'keepAwakeOnBattery' && !settings.keepAwake && !settings.keepAwakeWhileWorking)
    return <SetToggle key={key} label={toggles[key]} detail={key === 'keepAwake' ? '砚开着时电脑不睡' : undefined} on={covered || (!disabled && settings[key])} disabled={covered || disabled || busy || !!pending} onChange={on => choose(key, on)} />
  }
  const choice = (key: keyof typeof groups): ReactElement => (
    <SetChoice key={key} label={groups[key][0]} title={groups[key][0]} value={settings?.[key]} disabled={busy || !!pending}
      options={preferenceOptions[key].map((value, index) => [value, groups[key][index + 1]] as const)} onChange={value => choose(key, value)} />
  )

  return (
    <SetSection title="电脑端全局设置" note="会影响这台电脑上的所有会话" testId="remote-host-preferences">
      {error ? <SetRow label={error} detail="点按刷新" icon={<RefreshCw size={18} />} onPress={() => setRefresh(v => v + 1)} />
        : !settings ? <div className="rw-set-row"><TermSpinner /></div> : <>
        {choice('permissionMode')}
        {pending && <div className="rw-pref-confirm" role="alert" data-testid="remote-pref-confirm">
          <p>{pending.key === 'permissionMode'
            ? pending.value === 'open'
              ? '切换后，所有会话里的任何操作都不再询问，包括删除整个磁盘、读取账号与 Key、安装插件。确认全部放开？'
              : '切换后，看不懂的命令和修改项目外文件不再询问，只拦确定危险的操作。确认对所有会话生效？'
            : '关闭后，砚写入项目外文件时不再单独询问。确认关闭？'}</p>
          <button type="button" className="v3w-btn" onClick={() => setPending(null)}>取消</button>
          <button type="button" className="v3w-btn danger" onClick={event => {
            if (event.detail <= 1) void save({ ...pending, confirmed: true })
          }}>{pending.key === 'permissionMode' ? pending.value === 'open' ? '确认全部放开' : '确认切换' : '确认关闭'}</button>
        </div>}
        {toggle('guardOutsideWrites')}
        {choice('responseDetail')}
        {choice('thinkingDisplay')}
        {(Object.keys(toggles) as (keyof typeof toggles)[]).filter(k => k !== 'guardOutsideWrites').map(toggle)}
        {settings.promptSuggestions && settings.suggestionInk ? (
          <div className="rw-set-row"><span>荧光笔颜色</span>
            <div className="suggestion-ink-picker" role="radiogroup" aria-label="荧光笔颜色">
              {suggestionInks.map((ink, i) => (
                <label key={ink} data-suggestion-ink={ink}><input type="radio" name="suggestion-ink" aria-label={groups.suggestionInk[i + 1]} checked={settings.suggestionInk === ink} disabled={busy || !!pending} onChange={() => choose('suggestionInk', ink)} /></label>
              ))}
            </div>
          </div>
        ) : null}
      </>}
    </SetSection>
  )
}
