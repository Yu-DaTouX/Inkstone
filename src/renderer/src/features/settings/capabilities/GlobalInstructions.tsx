import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type { PiInstructionLayerView, PiInstructionSlotId } from '../../../../../shared/pi-custom'
import { useI18n, useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import { FolderOpen, RefreshCw } from '../../../ui/icons'
import { Button, SettingsSegmented } from '../coss/kit'
import { SettingsDialogBody, SettingsDialogFooter, SettingsField, SettingsFormDialog } from '../coss/dialogs'
import { Done, Entry, Group, IconAction, Panel, StatusBadge, Warn } from './rows'
import { useCapsText } from './text'
import './pi-custom.css'

interface EditingSlot {
  layer: PiInstructionLayerView
  original: string | null
  content: string
}

function slotMeta(layer: PiInstructionLayerView, en: boolean): { title: string; hint: string; placeholder: string } {
  if (layer.kind === 'system') {
    return {
      title: `1. ${layer.fileName}`,
      hint: en
        ? 'Replaces pi base system prompt completely. Use only when you want full manual control.'
        : '完全覆写 pi 基础系统提示词（谨慎使用，一般推荐用下方的 APPEND_SYSTEM.md）。',
      placeholder: en ? 'Full custom system prompt...' : '完全自定义的底层系统提示词…'
    }
  }
  if (layer.kind === 'append') {
    return {
      title: `2. ${layer.fileName}`,
      hint: en
        ? 'Appends to pi system prompt without breaking built-in tool instructions (recommended).'
        : '无侵入追加到系统提示词末尾，保留 pi 原生工具规则（推荐放人设、沟通风格与通用约定）。',
      placeholder: en ? 'e.g. Always reply concisely in Chinese...' : '例如：默认用简洁中文回答，修改代码前先核对现有单测…'
    }
  }
  return {
    title: `3. ${layer.fileName}`,
    hint: layer.scope === 'global'
      ? (en ? 'Global Agent instructions loaded across all workspaces.' : '全局 Agent 工作约束，在所有项目会话中自动读取。')
      : (en ? 'Project-specific Agent instructions loaded inside this repository.' : '当前项目专属规范，仅在打开本项目时读取。'),
    placeholder: en ? '# Workspace conventions\n- ...' : '# 工作约定\n- 沟通语言、测试要求、禁止触碰目录等…'
  }
}

export function GlobalInstructions(): ReactElement {
  const { lang } = useI18n()
  const en = lang === 'en-US'
  const text = useCapsText()
  const t = useT()
  const cwd = useStore((s) => s.session?.cwd ?? s.settings?.cwd ?? '')

  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [layers, setLayers] = useState<PiInstructionLayerView[]>([])
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState<EditingSlot | null>(null)
  const [busy, setBusy] = useState<string>('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const snap = await window.yan.piCustom.stack(cwd)
      setLayers(snap.instructions)
      if (!cwd && scope === 'project') setScope('global')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [cwd, scope])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const openEditor = async (layer: PiInstructionLayerView): Promise<void> => {
    if (busy) return
    setBusy(`load:${layer.id}`)
    setError('')
    setNotice('')
    try {
      // 全局 AGENTS.md 保持与旧通道一致，其他层走 piCustom.readInstruction
      if (layer.id === 'global-agents') {
        const value = await window.yan.capabilities.readGlobalInstructions()
        setEditing({ layer, original: value, content: value ?? '' })
      } else {
        const res = await window.yan.piCustom.readInstruction(layer.id, cwd)
        if (!res.ok) throw new Error(res.error ?? 'Read failed')
        setEditing({ layer, original: res.content, content: res.content ?? '' })
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('')
    }
  }

  const saveEditor = async (): Promise<void> => {
    if (!editing || busy) return
    setBusy('save')
    setError('')
    try {
      if (editing.layer.id === 'global-agents') {
        await window.yan.capabilities.saveGlobalInstructions(editing.content, editing.original)
        useStore.getState().notify('info', text('instructionsSaved'))
        setNotice(text('instructionsSaved'))
      } else {
        const res = await window.yan.piCustom.saveInstruction(
          editing.layer.id as PiInstructionSlotId,
          editing.content,
          editing.original,
          cwd
        )
        if (!res.ok) throw new Error(res.error ?? 'Save failed')
        if (res.message) setNotice(res.message)
      }
      setEditing(null)
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('')
    }
  }

  const visibleLayers = layers.filter((l) => l.scope === scope)

  return (
    <Panel label={en ? '4-Layer Instructions & System Prompts (pi Native)' : '4 层提示词与指令中心（pi 原生）'}>
      <Group
        title={en ? '4-Layer Instructions & Prompts (pi Native)' : '4 层提示词与指令中心（pi 原生）'}
        desc={en
          ? 'Exact pi injection order: 1. SYSTEM.md → 2. APPEND_SYSTEM.md → 3. AGENTS.md → 4. Slash prompts below.'
          : '严格按 pi 原生注入顺序分层管理：1. SYSTEM.md（覆写）→ 2. APPEND_SYSTEM.md（追加）→ 3. AGENTS.md（工作约束）→ 4. 下方 Slash 模板。'}
        settingId="caps-global-instructions"
        actions={
          <IconAction label={en ? 'Refresh' : '刷新'} icon={RefreshCw} busy={loading} onClick={() => void refresh()} />
        }
      >
        {cwd ? (
          <div className="px-4 py-2 border-b border-border">
            <SettingsSegmented
              label={en ? 'Instruction Scope' : '指令范围'}
              value={scope}
              onChange={setScope}
              options={[
                { value: 'global', label: en ? 'Global (~/.inkstone/pi-agent)' : '全局 (~/.inkstone/pi-agent)', testId: 'pi-instr-scope-global' },
                { value: 'project', label: en ? 'Current Project' : '当前项目', testId: 'pi-instr-scope-project' }
              ]}
            />
          </div>
        ) : null}

        {notice ? <div className="px-4 pt-3"><Done>{notice}</Done></div> : null}
        {!editing && error ? <div className="px-4 pt-3"><Warn>{error}</Warn></div> : null}

        <div className="flex flex-col divide-y divide-border" data-testid="pi-instructions-list">
          {visibleLayers.map((layer) => {
            const meta = slotMeta(layer, en)
            const isGlobalAgents = layer.id === 'global-agents'
            return (
              <Entry
                key={layer.id}
                name={meta.title}
                badge={
                  layer.exists ? (
                    <StatusBadge tone={layer.overridesBase ? 'warn' : 'ok'}>
                      {layer.overridesBase
                        ? (en ? 'Override Active' : '覆写生效中')
                        : `${Math.max(1, Math.round(layer.sizeBytes / 102.4) / 10)} KB`}
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="neutral">{en ? 'Not set' : '未创建'}</StatusBadge>
                  )
                }
                meta={[meta.hint, layer.exists && layer.preview ? `「${layer.preview}」` : null]}
                metaTitle={layer.path}
                actions={
                  <>
                    {layer.exists ? (
                      <IconAction
                        label={en ? 'Open file' : '打开原文件'}
                        icon={FolderOpen}
                        onClick={() => void window.yan.piCustom.openPath(layer.path, cwd)}
                      />
                    ) : null}
                    <Button
                      variant="outline"
                      size="sm"
                      loading={busy === `load:${layer.id}`}
                      disabled={!!busy}
                      onClick={() => void openEditor(layer)}
                      data-testid={isGlobalAgents ? 'global-instructions-edit' : `pi-instr-edit-${layer.id}`}
                    >
                      {layer.exists ? text('instructionsEdit') : (en ? 'Create' : '新建')}
                    </Button>
                  </>
                }
              />
            )
          })}
        </div>
      </Group>

      {editing ? (
        <SettingsFormDialog
          title={slotMeta(editing.layer, en).title}
          description={`${slotMeta(editing.layer, en).hint} · ${editing.layer.path}`}
          busy={busy === 'save'}
          onClose={() => { setEditing(null); setError('') }}
        >
          <SettingsDialogBody className="gap-3">
            <SettingsField
              multiline
              autoFocus
              name="globalInstructions"
              label={en ? 'Markdown content (leave empty to remove file)' : 'Markdown 内容（清空并保存将移除该文件）'}
              placeholder={slotMeta(editing.layer, en).placeholder}
              rows={12}
              maxLength={128_000}
              value={editing.content}
              onChange={(val) => setEditing((cur) => (cur ? { ...cur, content: val } : null))}
              disabled={busy === 'save'}
              data-testid="global-instructions-content"
            />
            {error ? <Warn>{error}</Warn> : null}
          </SettingsDialogBody>
          <SettingsDialogFooter>
            <Button variant="ghost" disabled={busy === 'save'} onClick={() => { setEditing(null); setError('') }}>{t('ui.cancel')}</Button>
            <Button
              loading={busy === 'save'}
              disabled={busy === 'save' || editing.content === (editing.original ?? '')}
              onClick={() => void saveEditor()}
              data-testid="global-instructions-save"
            >
              {text('promptSave')}
            </Button>
          </SettingsDialogFooter>
        </SettingsFormDialog>
      ) : null}
    </Panel>
  )
}
