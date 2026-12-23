import { useEffect, useState, type ReactElement } from 'react'
import {
  needsPreferenceConfirmation, preferenceOptions, type PreferenceChange, type RemotePreferences
} from '@shared/remote-preferences'
import type { RemoteClient } from '../api/client'

const groups = {
  permissionMode: ['执行权限', '有疑问就问我', '只拦危险操作', '全部放开'],
  responseDetail: ['回复详略', '简洁', '标准', '详细'],
  thinkingDisplay: ['思考显示', '摘要', '实时更新']
} as const

const toggles = {
  guardOutsideWrites: '写入项目外文件前询问',
  checkpointsEnabled: '文件检查点',
  nativeWebSearch: '原生联网搜索',
  visualAnswers: '可视化回答',
  streamLoopAutoContinue: '流式输出中断后自动继续',
  quotaAutoResume: '额度恢复后自动继续',
  promptSuggestions: '输入建议',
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
      if (active) setError('无法读取设置，请检查连接或更新电脑端。')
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
      setError('设置未保存或已在其他设备更改，请刷新后重试。')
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
    if (!settings) return null
    const disabled = (key === 'guardOutsideWrites' && settings.permissionMode !== 'danger') ||
      (key === 'keepAwakeOnBattery' && !settings.keepAwakeWhileWorking)
    return (
      <label key={key} className="rw-pref-toggle">
        {toggles[key]}
        <input type="checkbox" checked={!disabled && settings[key]} disabled={disabled || busy || !!pending}
          onChange={event => choose(key, event.target.checked)} />
      </label>
    )
  }
  const buttons = (key: keyof typeof groups): ReactElement => (
    <div className="rw-pref-group" role="group" aria-label={groups[key][0]}>
      {preferenceOptions[key].map((value, index) => (
        <button type="button" key={value} className={`v3w-btn sm${value === settings?.[key] ? ' primary' : ''}`}
          disabled={busy || !!pending} aria-pressed={value === settings?.[key]} onClick={() => choose(key, value)}>
          {groups[key][index + 1]}
        </button>
      ))}
    </div>
  )

  return (
    <div className="v3w-section rw-host-prefs" data-testid="remote-host-preferences">
      <div className="v3w-section-head">电脑端全局设置</div>
      <div className="v3w-muted">更改会影响这台电脑上的所有会话。</div>
      {error ? <><div role="alert" className="v3w-msg-error">{error}</div>
        <button type="button" className="v3w-btn sm" onClick={() => setRefresh(v => v + 1)}>刷新</button></> : !settings ? <span>读取中…</span> : <>
        {buttons('permissionMode')}
        {toggle('guardOutsideWrites')}
        {pending && <div className="rw-pref-confirm" role="alert" data-testid="remote-pref-confirm">
          <div>{pending.key === 'permissionMode'
            ? pending.value === 'open'
              ? '切换后，所有会话里的任何操作都不再询问，包括删除整个磁盘、读取账号与 Key、安装插件。确认全部放开？'
              : '切换后，看不懂的命令和修改项目外文件不再询问，只拦确定危险的操作。确认对所有会话生效？'
            : '关闭后，砚写入项目外文件时不再单独询问。确认关闭？'}</div>
          <div className="rw-pref-group">
            <button type="button" className="v3w-btn sm" onClick={() => setPending(null)}>取消</button>
            <button type="button" className="v3w-btn sm danger" onClick={event => {
              if (event.detail <= 1) void save({ ...pending, confirmed: true })
            }}>{pending.key === 'permissionMode' ? pending.value === 'open' ? '确认全部放开' : '确认切换' : '确认关闭'}</button>
          </div>
        </div>}
        <details>
          <summary>回复、任务与其他偏好</summary>
          <div className="v3w-muted">回复详略</div>
          {buttons('responseDetail')}
          <div className="v3w-muted">思考显示</div>
          {buttons('thinkingDisplay')}
          {(Object.keys(toggles) as (keyof typeof toggles)[]).filter(k => k !== 'guardOutsideWrites').map(toggle)}
        </details>
      </>}
    </div>
  )
}
