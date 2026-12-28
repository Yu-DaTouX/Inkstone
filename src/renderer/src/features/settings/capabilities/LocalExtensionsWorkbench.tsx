import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type { PiLocalExtensionView } from '../../../../../shared/pi-custom'
import { useI18n, useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { FolderOpen, Plus, RefreshCw } from '../../../ui/icons'
import { Button, SettingsSegmented, SettingsSwitch } from '../coss/kit'
import { SettingsDialogBody, SettingsDialogFooter, SettingsField, SettingsFormDialog } from '../coss/dialogs'
import { Done, Empty, Entry, Group, IconAction, MainAction, Warn } from './rows'
import './pi-custom.css'

export function LocalExtensionsWorkbench(): ReactElement {
  const { lang } = useI18n()
  const t = useT()
  const en = lang === 'en-US'
  const cwd = useStore((s) => s.session?.cwd ?? s.settings?.cwd ?? '')

  const [items, setItems] = useState<PiLocalExtensionView[]>([])
  const [loading, setLoading] = useState(true)
  const [busyPath, setBusyPath] = useState('')
  const [creatingKind, setCreatingKind] = useState<'extension' | 'skill' | null>(null)
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const snap = await window.yan.piCustom.stack(cwd)
      setItems(snap.localExtensions)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [cwd])

  useEffect(() => {
    void load()
  }, [load])

  const toggleExt = async (item: PiLocalExtensionView, enable: boolean): Promise<void> => {
    setBusyPath(item.path)
    setNotice('')
    setError('')
    try {
      const res = await window.yan.piCustom.toggleLocalExtension(item.path, enable, cwd)
      if (!res.ok) setError(res.error ?? (en ? 'Failed' : '操作失败'))
      else {
        setNotice(res.message ?? '')
        await load()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyPath('')
    }
  }

  const openCreate = (kind: 'extension' | 'skill'): void => {
    setCreatingKind(kind)
    setScope('global')
    setName('')
    setDescription('')
    setError('')
  }

  const submitCreate = async (): Promise<void> => {
    if (!creatingKind || !name.trim()) return
    setSubmitting(true)
    setError('')
    setNotice('')
    try {
      const res = creatingKind === 'extension'
        ? await window.yan.piCustom.createLocalExtension({ scope, cwd, name: name.trim(), description: description.trim() })
        : await window.yan.piCustom.createLocalSkill({ scope, cwd, name: name.trim(), description: description.trim() })
      if (!res.ok) {
        setError(res.error ?? (en ? 'Create failed' : '创建失败'))
      } else {
        setCreatingKind(null)
        setNotice(res.message ?? '')
        await load()
        if (res.path) void window.yan.piCustom.openPath(res.path, cwd)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <Group
        title={en ? 'Local Single-File Extensions & Scaffolds' : '本地单文件扩展与快速脚手架'}
        desc={en
          ? 'Manage TypeScript/JS extensions in ~/.inkstone/pi-agent/extensions/ or .pi/extensions/, or scaffold a new local Extension / Skill.'
          : '直接管理 ~/.inkstone/pi-agent/extensions/ 与项目 .pi/extensions/ 下的单文件扩展，支持启停切换与一键生成本地扩展 / Skill 模板。'}
        settingId="caps-local-extensions"
        actions={
          <>
            <IconAction label={en ? 'Refresh' : '刷新'} icon={RefreshCw} busy={loading} onClick={() => void load()} />
            <MainAction icon={Plus} onClick={() => openCreate('skill')} testId="pi-create-local-skill">
              {en ? 'New Skill' : '新建 Skill'}
            </MainAction>
            <MainAction icon={Plus} onClick={() => openCreate('extension')} testId="pi-create-local-ext">
              {en ? 'New .ts Ext' : '新建 .ts 扩展'}
            </MainAction>
          </>
        }
      >
        {notice ? <div className="px-4 pt-3"><Done>{notice}</Done></div> : null}
        {error && !creatingKind ? <div className="px-4 pt-3"><Warn>{error}</Warn></div> : null}
        {items.length === 0 ? (
          <Empty>
            {en
              ? 'No local single-file extensions yet. Click "New .ts Ext" to scaffold one.'
              : '暂无本地单文件扩展，点击右上角「新建 .ts 扩展」即可生成 pi 原生扩展模板。'}
          </Empty>
        ) : (
          <div className="flex flex-col divide-y divide-border" data-testid="pi-local-ext-list">
            {items.map((item) => (
              <Entry
                key={item.id}
                name={item.name}
                meta={[
                  item.scope === 'global' ? (en ? 'Global' : '全局') : (en ? 'Project' : '当前项目'),
                  `${Math.max(1, Math.round(item.sizeBytes / 102.4) / 10)} KB`,
                  <span key="p" className="font-mono">{item.path}</span>
                ]}
                control={
                  <SettingsSwitch
                    label={item.name}
                    checked={item.enabled}
                    disabled={busyPath === item.path}
                    onChange={(on) => void toggleExt(item, on)}
                    testId={`pi-local-ext-toggle-${item.name}`}
                  />
                }
                actions={
                  <IconAction
                    label={en ? 'Open file' : '打开文件'}
                    icon={FolderOpen}
                    onClick={() => void window.yan.piCustom.openPath(item.path, cwd)}
                  />
                }
              />
            ))}
          </div>
        )}
      </Group>

      {creatingKind ? (
        <SettingsFormDialog
          title={creatingKind === 'extension' ? (en ? 'New Local pi Extension (.ts)' : '新建本地 pi 扩展 (.ts)') : (en ? 'New Local Skill (SKILL.md)' : '新建本地 Skill (SKILL.md)')}
          description={creatingKind === 'extension'
            ? (en ? 'Creates a native TypeScript extension file in pi extensions folder.' : '将在 pi 原生扩展目录生成可立即编辑的 TypeScript 扩展模板。')
            : (en ? 'Creates a native SKILL.md folder in pi skills directory.' : '将在 pi 原生 skills 目录生成标准 SKILL.md 模板。')}
          busy={submitting}
          onClose={() => setCreatingKind(null)}
        >
          <SettingsDialogBody className="gap-3">
            {cwd ? (
              <SettingsSegmented
                label={en ? 'Scope' : '创建范围'}
                value={scope}
                onChange={setScope}
                options={[
                  { value: 'global', label: en ? 'Global (~/.inkstone/pi-agent)' : '全局 (~/.inkstone/pi-agent)' },
                  { value: 'project', label: en ? 'Current project (.pi/)' : '当前项目 (.pi/)' }
                ]}
              />
            ) : null}
            <SettingsField
              autoFocus
              name="assetName"
              label={en ? 'Name (letters, digits, _ or -)' : '名称（仅字母、数字、_ 或 -）'}
              placeholder={creatingKind === 'extension' ? 'my-helper' : 'release-checklist'}
              value={name}
              onChange={setName}
              disabled={submitting}
              data-testid="pi-local-asset-name"
            />
            <SettingsField
              name="assetDesc"
              label={en ? 'Short description (optional)' : '一句话说明（可选）'}
              placeholder={creatingKind === 'extension' ? (en ? 'Register a custom /hello command' : '注册一个自定义 /hello 命令') : (en ? 'Run the pre-release checklist' : '规范化执行发版前检查')}
              value={description}
              onChange={setDescription}
              disabled={submitting}
            />
            {error ? <Warn>{error}</Warn> : null}
          </SettingsDialogBody>
          <SettingsDialogFooter>
            <Button variant="ghost" disabled={submitting} onClick={() => setCreatingKind(null)}>{t('ui.cancel')}</Button>
            <Button loading={submitting} disabled={submitting || !name.trim()} onClick={() => void submitCreate()} data-testid="pi-local-asset-submit">
              {en ? 'Create & Open' : '创建并打开'}
            </Button>
          </SettingsDialogFooter>
        </SettingsFormDialog>
      ) : null}
    </>
  )
}
