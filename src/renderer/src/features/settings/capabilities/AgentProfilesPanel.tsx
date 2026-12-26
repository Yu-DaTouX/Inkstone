import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type { PiAgentProfile } from '../../../../../shared/pi-custom'
import { THINKING_LEVELS } from '../../../../../shared/thinking-levels'
import { useI18n, useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { Plus, SendHorizontal, Sparkles, Trash2 } from '../../../ui/icons'
import { Button, SettingsSegmented, SettingsSelect } from '../coss/kit'
import { SettingsDialogBody, SettingsDialogFooter, SettingsField, SettingsFormDialog } from '../coss/dialogs'
import { Done, Group, MainAction, Panel, Warn } from './rows'
import './pi-custom.css'

export function AgentProfilesPanel(): ReactElement {
  const { lang } = useI18n()
  const t = useT()
  const en = lang === 'en-US'
  const cwd = useStore((s) => s.session?.cwd ?? s.settings?.cwd ?? '')
  const sessionId = useStore((s) => s.session?.sessionId ?? null)

  const [profiles, setProfiles] = useState<PiAgentProfile[]>([])
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [thinking, setThinking] = useState('high')
  const [appendSystem, setAppendSystem] = useState('')
  const [busyId, setBusyId] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async (): Promise<void> => {
    try {
      const res = await window.yan.piCustom.listProfiles()
      if (res.ok) setProfiles(res.profiles)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const applyProfile = async (profile: PiAgentProfile): Promise<void> => {
    setBusyId(profile.id)
    setNotice('')
    setError('')
    try {
      const res = await window.yan.piCustom.applyProfile(profile.id, scope, cwd)
      if (!res.ok) setError(res.error ?? 'Failed')
      else setNotice(res.message ?? '')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyId('')
    }
  }

  const removeProfile = async (id: string): Promise<void> => {
    setBusyId(id)
    setNotice('')
    setError('')
    try {
      const res = await window.yan.piCustom.deleteProfile(id)
      if (!res.ok) setError(res.error ?? 'Delete failed')
      else {
        setNotice(res.message ?? '')
        await load()
      }
    } finally {
      setBusyId('')
    }
  }

  const createProfile = async (): Promise<void> => {
    if (!name.trim()) return
    setBusyId('create')
    setError('')
    try {
      const res = await window.yan.piCustom.saveProfile({
        id: '',
        name: name.trim(),
        description: description.trim(),
        defaultThinkingLevel: thinking || undefined,
        appendSystem: appendSystem.trim() || undefined
      })
      if (!res.ok) setError(res.error ?? 'Save failed')
      else {
        setCreating(false)
        setName('')
        setDescription('')
        setAppendSystem('')
        setNotice(res.message ?? '')
        await load()
      }
    } finally {
      setBusyId('')
    }
  }

  const reloadSession = async (): Promise<void> => {
    setBusyId('reload')
    try {
      const res = await window.yan.piCustom.reloadSession()
      if (!res.ok) setError(res.error ?? 'Reload failed')
      else setNotice(res.message ?? '')
    } finally {
      setBusyId('')
    }
  }

  return (
    <Panel label={en ? 'Agent Profiles (pi Native Presets)' : '身份与工作流预设（pi 原生落盘）'}>
      <Group
        title={en ? 'Agent Profiles & Workflow Presets' : '身份与工作流预设（pi 原生落盘）'}
        desc={en
          ? 'Switch persona & thinking defaults in one click. Applying writes standard APPEND_SYSTEM.md and settings.json — no proprietary lock-in.'
          : '一键套用常用工作模式；底层直接写入标准 APPEND_SYSTEM.md 与 settings.json，不引入私有黑盒层。'}
        settingId="caps-agent-profiles"
        actions={
          <MainAction icon={Plus} onClick={() => setCreating(true)} testId="pi-profile-create">
            {en ? 'New Preset' : '新建预设'}
          </MainAction>
        }
      >
        {cwd ? (
          <div className="px-4 py-2 border-b border-border">
            <SettingsSegmented
              label={en ? 'Apply Target' : '套用目标'}
              value={scope}
              onChange={setScope}
              options={[
                { value: 'global', label: en ? 'Apply Globally' : '写入全局 pi 配置' },
                { value: 'project', label: en ? 'Apply to Current Project' : '写入当前项目 .pi/' }
              ]}
            />
          </div>
        ) : null}

        {notice ? (
          <div className="px-4 pt-3 flex flex-wrap items-center justify-between gap-2">
            <Done>{notice}</Done>
            {sessionId ? (
              <Button variant="outline" size="xs" loading={busyId === 'reload'} onClick={() => void reloadSession()}>
                <SendHorizontal className="size-3" /> {en ? 'Hot Reload' : '立即热重载'}
              </Button>
            ) : null}
          </div>
        ) : null}
        {error && !creating ? <div className="px-4 pt-3"><Warn>{error}</Warn></div> : null}

        <div className="pi-custom-body">
          <div className="pi-custom-grid-2" data-testid="pi-profiles-grid">
            {profiles.map((profile) => (
              <div key={profile.id} className="pi-custom-row" data-testid={`pi-profile-${profile.id}`}>
                <div className="pi-custom-row-main">
                  <div className="pi-custom-row-title">
                    <span>{profile.name}</span>
                    {profile.defaultThinkingLevel ? (
                      <span className="pi-layer-tag" data-tone="accent">{profile.defaultThinkingLevel}</span>
                    ) : null}
                    {profile.builtin ? (
                      <span className="pi-layer-tag">{en ? 'Built-in' : '内置'}</span>
                    ) : null}
                  </div>
                  <div className="pi-custom-row-sub" title={profile.description}>
                    {profile.description || (en ? 'Custom agent workflow preset' : '自定义工作流预设')}
                  </div>
                </div>
                <div className="pi-custom-row-actions">
                  <Button
                    variant="outline"
                    size="xs"
                    loading={busyId === profile.id}
                    disabled={!!busyId}
                    onClick={() => void applyProfile(profile)}
                    data-testid={`pi-profile-apply-${profile.id}`}
                  >
                    <Sparkles className="size-3" /> {en ? 'Apply' : '套用'}
                  </Button>
                  {!profile.builtin ? (
                    <Button variant="ghost" size="icon-sm" aria-label={en ? 'Delete profile' : '删除预设'} disabled={!!busyId} onClick={() => void removeProfile(profile.id)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      </Group>

      {creating ? (
        <SettingsFormDialog
          title={en ? 'New Agent Profile' : '新建身份预设'}
          description={en ? 'Save reusable APPEND_SYSTEM.md instructions and thinking defaults.' : '保存常用的系统追加指令与默认思考档位，随时一键套用。'}
          busy={busyId === 'create'}
          onClose={() => setCreating(false)}
        >
          <SettingsDialogBody className="gap-3">
            <SettingsField autoFocus name="profileName" label={en ? 'Name' : '预设名称'} placeholder={en ? 'Frontend Reviewer' : '前端代码审查'} value={name} onChange={setName} data-testid="pi-profile-name" />
            <SettingsField name="profileDesc" label={en ? 'Short summary' : '一句话说明'} placeholder={en ? 'Strict TS, a11y, and CSS layering focus' : '聚焦类型安全、可访问性与组件边界'} value={description} onChange={setDescription} />
            <SettingsSelect
              label={en ? 'Default Thinking Level' : '默认思考档位'}
              value={thinking}
              onChange={setThinking}
              options={[{ value: '', label: en ? 'Unchanged' : '不指定' }, ...THINKING_LEVELS.map((l) => ({ value: l, label: l }))]}
            />
            <SettingsField multiline rows={6} name="profileAppend" label="APPEND_SYSTEM.md" placeholder={en ? '## Rules\n- ...' : '## 行为约定\n- ...'} value={appendSystem} onChange={setAppendSystem} data-testid="pi-profile-append" />
            {error ? <Warn>{error}</Warn> : null}
          </SettingsDialogBody>
          <SettingsDialogFooter>
            <Button variant="ghost" disabled={busyId === 'create'} onClick={() => setCreating(false)}>{t('ui.cancel')}</Button>
            <Button loading={busyId === 'create'} disabled={!name.trim() || busyId === 'create'} onClick={() => void createProfile()} data-testid="pi-profile-submit">
              {en ? 'Save Preset' : '保存预设'}
            </Button>
          </SettingsDialogFooter>
        </SettingsFormDialog>
      ) : null}
    </Panel>
  )
}
