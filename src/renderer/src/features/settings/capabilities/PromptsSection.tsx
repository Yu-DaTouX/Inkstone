import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { PromptTemplateDirectories } from '../../../../../shared/ipc'
import { useStore } from '../../../state/store'
import { FolderOpen, Plus, RefreshCw } from '../../../ui/icons'
import { useCapsText } from './text'
import { Button, SettingsLine } from '../coss/kit'
import { Empty, Entry, Group, IconAction, MainAction, Panel, Warn } from './rows'
import { promptCommands } from './model'
import { PromptTemplateForm } from './PromptTemplateForm'

export function PromptsSection({ live }: { live: boolean }): ReactElement {
  const text = useCapsText()
  const commands = useStore((s) => s.commands)
  const sessionId = useStore((s) => s.session?.sessionId)
  const cwd = useStore((s) => s.session?.cwd)
  const runnerId = useStore((s) => s.activeRunnerId)
  const reloadCommands = useStore((s) => s.reloadCommands)
  const prompts = live ? promptCommands(commands) : []
  const [directories, setDirectories] = useState<PromptTemplateDirectories | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [opening, setOpening] = useState('')
  const [creating, setCreating] = useState(false)
  const generation = useRef(0)

  const readDirectories = useCallback(async (): Promise<void> => {
    const request = ++generation.current
    setDirectories(null)
    setError(null)
    setOpening('')
    try {
      const next = await window.yan.capabilities.promptDirectories()
      if (request === generation.current) setDirectories(next)
    } catch (cause) {
      if (request === generation.current) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    setCreating(false)
    void readDirectories()
    return () => {
      generation.current++
    }
  }, [readDirectories, runnerId, sessionId, cwd])

  const openDirectory = async (path: string): Promise<void> => {
    const request = generation.current
    setError(null)
    setOpening(path)
    try {
      const result = await window.yan.capabilities.openPromptDirectory(path)
      if (request === generation.current && !result.ok) setError(result.error ?? text('promptOpenFailed'))
    } catch (cause) {
      if (request === generation.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (request === generation.current) setOpening('')
    }
  }

  const [refreshing, setRefreshing] = useState(false)
  const refreshAll = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await Promise.all([reloadCommands(), readDirectories()])
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <Panel label={text('prompts')}>
      <Group
        title={text('prompts')}
        desc={text('promptsHiddenHint')}
        settingId="caps-prompts"
        actions={
          <>
            <IconAction label={text('promptsRefresh')} icon={RefreshCw} busy={refreshing} disabled={!!opening || refreshing} onClick={() => void refreshAll()} testId="caps-prompts-reload" />
            <MainAction icon={Plus} disabled={!!opening} onClick={() => setCreating(true)} testId="caps-prompts-create">
              {text('createNew')}
            </MainAction>
          </>
        }
      >
        {error ? <div className="px-4 py-3"><Warn>{error}</Warn></div> : null}
        {directories ? (
          <SettingsLine
            testId="caps-prompt-directories"
            label={text('promptDirectories')}
            control={(['user', 'project'] as const).map((scope) => {
              // 项目目录来自运行中的会话；在看别的会话时它属于另一个项目
              const path = scope === 'project' && !live ? undefined : directories[scope]
              return path ? (
                <Button key={scope} variant="outline" size="sm" title={path} loading={opening === path} disabled={!!opening} onClick={() => void openDirectory(path)} data-testid={`caps-prompts-open-${scope}`}>
                  <FolderOpen className="size-3.5" aria-hidden="true" />
                  {text(scope === 'user' ? 'scopeGlobal' : 'scopeProject')}
                </Button>
              ) : null
            })}
          />
        ) : null}
        {!live || !sessionId ? (
          <Empty>{text('promptsNoSession')}</Empty>
        ) : prompts.length === 0 ? (
          <Empty>{text('promptsEmpty')}</Empty>
        ) : (
          <div className="flex flex-col divide-y divide-border" data-testid="caps-prompts-list">
            {prompts.map((command) => {
              const metaParts = [
                command.hiddenInMenu ? text('promptHiddenTag') : null,
                command.availability,
                command.usage,
                command.description,
                command.location
              ]
              return (
                <Entry
                  key={`${command.module ?? ''}:${command.name}`}
                  testId="caps-prompt"
                  name={`/${command.name}`}
                  meta={metaParts}
                />
              )
            })}
          </div>
        )}
      </Group>
      {creating ? (
        <PromptTemplateForm
          key={`${runnerId ?? ''}:${sessionId ?? ''}`}
          runnerId={runnerId}
          sessionId={sessionId}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false)
            void readDirectories()
          }}
        />
      ) : null}
    </Panel>
  )
}
