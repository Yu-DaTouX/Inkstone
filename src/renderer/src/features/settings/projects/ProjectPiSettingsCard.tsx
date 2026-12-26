import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type { PiProjectSettingsOverride, PiProjectSettingsView } from '../../../../../shared/pi-custom'
import { THINKING_LEVELS } from '../../../../../shared/thinking-levels'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Code2, FolderOpen, RefreshCw, SendHorizontal, SlidersHorizontal } from '../../../ui/icons'
import { Button, Input, SettingsCard, SettingsLine, SettingsSegmented, SettingsSelect } from '../coss/kit'
import '../capabilities/pi-custom.css'
import '../capabilities/pi-mcp-editor.css'

type TriBool = 'inherit' | 'on' | 'off'

function toTri(v: boolean | undefined): TriBool {
  return v === true ? 'on' : v === false ? 'off' : 'inherit'
}

function fromTri(v: TriBool): boolean | undefined {
  return v === 'on' ? true : v === 'off' ? false : undefined
}

export function ProjectPiSettingsCard({ cwd }: { cwd: string }): ReactElement {
  const { lang } = useI18n()
  const en = lang === 'en-US'
  const models = useStore((s) => s.models)
  const sessionId = useStore((s) => s.session?.sessionId ?? null)

  const [viewMode, setViewMode] = useState<'form' | 'json'>('form')
  const [data, setData] = useState<PiProjectSettingsView | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  // Form state
  const [modelKey, setModelKey] = useState('')
  const [thinking, setThinking] = useState('')
  const [steering, setSteering] = useState<'inherit' | 'one-at-a-time' | 'all'>('inherit')
  const [followUp, setFollowUp] = useState<'inherit' | 'one-at-a-time' | 'all'>('inherit')
  const [compaction, setCompaction] = useState<TriBool>('inherit')
  const [retryOn, setRetryOn] = useState<TriBool>('inherit')
  const [maxRetries, setMaxRetries] = useState('')
  const [rawJson, setRawJson] = useState('{}\n')

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const res = await window.yan.piCustom.readProjectSettings(cwd)
      setData(res)
      if (!res.ok && res.error) setError(res.error)
      const ov = res.override
      setModelKey(ov.defaultProvider && ov.defaultModel ? `${ov.defaultProvider}/${ov.defaultModel}` : '')
      setThinking(ov.defaultThinkingLevel ?? '')
      setSteering(ov.steeringMode ?? 'inherit')
      setFollowUp(ov.followUpMode ?? 'inherit')
      setCompaction(toTri(ov.compactionEnabled))
      setRetryOn(toTri(ov.retryEnabled))
      setMaxRetries(ov.retryMaxRetries !== undefined ? String(ov.retryMaxRetries) : '')
      setRawJson(res.rawJson || '{}\n')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [cwd])

  useEffect(() => {
    void load()
  }, [load])

  const save = async (): Promise<void> => {
    setSaving(true)
    setNotice('')
    setError('')
    try {
      if (viewMode === 'json') {
        const res = await window.yan.piCustom.saveProjectSettingsRaw(cwd, rawJson)
        if (!res.ok) setError(res.error ?? 'Save failed')
        else {
          setNotice(res.message ?? (en ? 'Saved.' : '已保存。'))
          await load()
        }
        return
      }
      const slash = modelKey.indexOf('/')
      const override: PiProjectSettingsOverride = {
        ...(slash > 0 ? { defaultProvider: modelKey.slice(0, slash), defaultModel: modelKey.slice(slash + 1) } : {}),
        ...(thinking ? { defaultThinkingLevel: thinking } : {}),
        ...(steering !== 'inherit' ? { steeringMode: steering } : {}),
        ...(followUp !== 'inherit' ? { followUpMode: followUp } : {}),
        ...(fromTri(compaction) !== undefined ? { compactionEnabled: fromTri(compaction) } : {}),
        ...(fromTri(retryOn) !== undefined ? { retryEnabled: fromTri(retryOn) } : {}),
        ...(maxRetries.trim() !== '' && Number.isInteger(Number(maxRetries)) ? { retryMaxRetries: Number(maxRetries) } : {})
      }
      const res = await window.yan.piCustom.saveProjectSettings(cwd, override)
      if (!res.ok) setError(res.error ?? 'Save failed')
      else {
        setNotice(res.message ?? (en ? 'Saved.' : '已保存。'))
        await load()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  const reloadSession = async (): Promise<void> => {
    setSaving(true)
    setNotice('')
    setError('')
    try {
      const res = await window.yan.piCustom.reloadSession()
      if (!res.ok) setError(res.error ?? 'Reload failed')
      else setNotice(res.message ?? '')
    } finally {
      setSaving(false)
    }
  }

  const modelOptions = [
    { value: '', label: en ? 'Inherit global default' : '继承全局默认模型' },
    ...models.map((m) => ({ value: `${m.provider}/${m.id}`, label: `${m.name || m.id} (${m.provider})` })),
    ...(modelKey && !models.some((m) => `${m.provider}/${m.id}` === modelKey) ? [{ value: modelKey, label: modelKey }] : [])
  ]
  const thinkingOptions = [
    { value: '', label: en ? 'Inherit global default' : '继承全局默认档位' },
    ...THINKING_LEVELS.map((lv) => ({ value: lv, label: lv }))
  ]

  return (
    <SettingsCard
      title={en ? 'Project pi Runtime Override (.pi/settings.json)' : '项目级 pi 原生覆写（.pi/settings.json）'}
      description={en
        ? 'Override default model, thinking level, queue mode, compaction, and retries only for this project.'
        : '仅为当前项目独立覆盖默认模型、思考档位、队列模式、自动压缩与重试策略；留空即继承全局。'}
      settingId="projects-pi-settings"
    >
      <div className="pi-mcp-editor" style={{ border: 0, background: 'transparent' }} data-testid="project-pi-settings">
        <div className="pi-mcp-editor-head">
          <div className="pi-mcp-editor-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'form'}
              className="pi-mcp-tab"
              data-active={viewMode === 'form' ? '1' : '0'}
              onClick={() => setViewMode('form')}
              data-testid="proj-pi-tab-form"
            >
              <SlidersHorizontal className="size-3" />
              <span>{en ? 'Visual Override' : '可视化覆写'}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'json'}
              className="pi-mcp-tab"
              data-active={viewMode === 'json' ? '1' : '0'}
              onClick={() => setViewMode('json')}
              data-testid="proj-pi-tab-json"
            >
              <Code2 className="size-3" />
              <span>.pi/settings.json</span>
            </button>
          </div>

          <div className="pi-custom-row-actions">
            <Button variant="ghost" size="xs" loading={loading} onClick={() => void load()}>
              <RefreshCw className="size-3" />
            </Button>
            {data?.path ? (
              <Button variant="ghost" size="xs" onClick={() => void window.yan.piCustom.openPath(data.path, cwd)}>
                <FolderOpen className="size-3" /> {en ? 'Open' : '打开'}
              </Button>
            ) : null}
          </div>
        </div>

        {viewMode === 'json' ? (
          <div className="pi-mcp-field">
            <textarea
              className="pi-mcp-textarea pi-mcp-textarea--json"
              rows={10}
              value={rawJson}
              onChange={(e) => setRawJson(e.target.value)}
              spellCheck={false}
              data-testid="proj-pi-json-input"
            />
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border">
            <SettingsLine
              label={en ? 'Default Model' : '项目默认模型'}
              fill
              control={
                <SettingsSelect
                  label={en ? 'Default Model' : '项目默认模型'}
                  value={modelKey}
                  options={modelOptions}
                  onChange={setModelKey}
                  testId="proj-pi-model"
                />
              }
            />
            <SettingsLine
              label={en ? 'Thinking Level' : '默认思考档位'}
              fill
              control={
                <SettingsSelect
                  label={en ? 'Thinking Level' : '默认思考档位'}
                  value={thinking}
                  options={thinkingOptions}
                  onChange={setThinking}
                  testId="proj-pi-thinking"
                />
              }
            />
            <SettingsLine
              label={en ? 'Steering Mode' : '插话队列模式 (steeringMode)'}
              fill
              control={
                <SettingsSegmented
                  label="steeringMode"
                  value={steering}
                  onChange={setSteering}
                  options={[
                    { value: 'inherit', label: en ? 'Inherit' : '继承全局' },
                    { value: 'one-at-a-time', label: en ? 'One-by-one' : '逐条' },
                    { value: 'all', label: en ? 'Batch all' : '合并发送' }
                  ]}
                />
              }
            />
            <SettingsLine
              label={en ? 'Follow-up Mode' : '排队追问模式 (followUpMode)'}
              fill
              control={
                <SettingsSegmented
                  label="followUpMode"
                  value={followUp}
                  onChange={setFollowUp}
                  options={[
                    { value: 'inherit', label: en ? 'Inherit' : '继承全局' },
                    { value: 'one-at-a-time', label: en ? 'One-by-one' : '逐条' },
                    { value: 'all', label: en ? 'Batch all' : '合并发送' }
                  ]}
                />
              }
            />
            <SettingsLine
              label={en ? 'Auto-Compaction' : '自动上下文压缩'}
              fill
              control={
                <SettingsSegmented
                  label="compaction"
                  value={compaction}
                  onChange={setCompaction}
                  options={[
                    { value: 'inherit', label: en ? 'Inherit' : '继承全局' },
                    { value: 'on', label: en ? 'On' : '开启' },
                    { value: 'off', label: en ? 'Off' : '关闭' }
                  ]}
                />
              }
            />
            <SettingsLine
              label={en ? 'Auto-Retry & Max Retries' : '自动重试与最大次数'}
              fill
              control={
                <div className="flex items-center justify-end gap-2">
                  <SettingsSegmented
                    label="retry"
                    value={retryOn}
                    onChange={setRetryOn}
                    options={[
                      { value: 'inherit', label: en ? 'Inherit' : '继承' },
                      { value: 'on', label: en ? 'On' : '开' },
                      { value: 'off', label: en ? 'Off' : '关' }
                    ]}
                  />
                  <Input
                    size="sm"
                    className="w-16 font-mono"
                    value={maxRetries}
                    onValueChange={setMaxRetries}
                    placeholder={en ? 'Max' : '次数'}
                  />
                </div>
              }
            />
          </div>
        )}

        {notice ? <div className="pi-mcp-note" data-tone="ok">{notice}</div> : null}
        {error ? <div className="pi-mcp-note" data-tone="err">{error}</div> : null}

        <div className="pi-mcp-editor-foot">
          {sessionId ? (
            <Button variant="outline" size="sm" disabled={saving} onClick={() => void reloadSession()}>
              <SendHorizontal className="size-3.5" /> {en ? 'Hot Reload' : '重载当前会话'}
            </Button>
          ) : null}
          <Button size="sm" loading={saving} disabled={saving} onClick={() => void save()} data-testid="proj-pi-save">
            {en ? 'Save .pi/settings.json' : '保存项目覆写'}
          </Button>
        </div>
      </div>
    </SettingsCard>
  )
}
