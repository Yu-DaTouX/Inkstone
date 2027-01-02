import { useMemo, useState, type JSX } from 'react'
import type { UIToolCall } from '../../../../shared/ui-message'
import { pick } from '../../../../shared/ui-lang'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { BookOpen } from '../../ui/icons'

interface SavedMemoryNotice {
  toolCallId: string
  id?: string
  version?: number
  candidateId?: string
  text: string
  scope: 'global' | 'project'
  queued: boolean
}

const STATE_PREFIX = 'yan.memoryNotice.'

type NoticeState = 'undone' | 'scoped_project'

function readState(key: string): NoticeState | null {
  try {
    const raw = localStorage.getItem(STATE_PREFIX + key)
    return raw === 'undone' || raw === 'scoped_project' ? raw : null
  } catch {
    return null
  }
}

function writeState(key: string, value: NoticeState): void {
  try {
    localStorage.setItem(STATE_PREFIX + key, value)
  } catch {
  }
}

function extractSavedNotices(tools: readonly UIToolCall[]): SavedMemoryNotice[] {
  const out: SavedMemoryNotice[] = []
  for (const tool of tools) {
    if (tool.name !== 'memory' || tool.status !== 'ok') continue
    const raw = typeof tool.output === 'string' ? tool.output.trim() : ''
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const text = typeof parsed.text === 'string' ? parsed.text.trim() : ''
      if (!text) continue
      if (parsed.queued === true) {
        out.push({
          toolCallId: tool.id,
          candidateId: typeof parsed.candidateId === 'string' ? parsed.candidateId : undefined,
          text,
          scope: parsed.scope === 'project' ? 'project' : 'global',
          queued: true
        })
      } else if (typeof parsed.id === 'string' && parsed.id) {
        out.push({
          toolCallId: tool.id,
          id: parsed.id,
          version: typeof parsed.version === 'number' ? parsed.version : 1,
          text,
          scope: parsed.scope === 'project' ? 'project' : 'global',
          queued: false
        })
      }
    } catch {
    }
  }
  return out
}

export function MemorySavedLines({ tools, sessionId, cwd, readOnly }: {
  tools: readonly UIToolCall[]
  sessionId: string | null
  cwd?: string
  readOnly: boolean
}): JSX.Element | null {
  const notices = useMemo(() => extractSavedNotices(tools), [tools])
  if (!notices.length) return null
  return (
    <div className="mt-2 flex flex-col gap-1.5" data-testid="v3-memory-saved-lines">
      {notices.map((item) => (
        <MemorySavedLine key={item.toolCallId} item={item} sessionId={sessionId} cwd={cwd} readOnly={readOnly} />
      ))}
    </div>
  )
}

function MemorySavedLine({ item, sessionId, cwd, readOnly }: {
  item: SavedMemoryNotice
  sessionId: string | null
  cwd?: string
  readOnly: boolean
}): JSX.Element {
  useI18n()
  const storeKey = `${sessionId ?? 'pending'}:${item.toolCallId}`
  const [state, setState] = useState<NoticeState | null>(() => readState(storeKey))
  // 点击「只用于这个项目」后版本递增 1，切走再回来时保持与服务端 version 一致
  const [version, setVersion] = useState<number>(() => (item.version ?? 1) + (readState(storeKey) === 'scoped_project' ? 1 : 0))
  const [busy, setBusy] = useState(false)

  const handleUndo = async (): Promise<void> => {
    if (!item.id || busy) return
    setBusy(true)
    try {
      await window.yan.projectMemory({ action: 'undo', id: item.id, version })
      setState('undone')
      writeState(storeKey, 'undone')
    } catch (err) {
      const msg = String(err)
      const changed = msg.includes('missing or changed') || msg.includes('Protected')
      useStore.getState().notify(
        changed ? 'info' : 'error',
        changed
          ? pick('这条习惯已在记忆页修改或锁定，未撤销', 'This habit was edited or locked in Memory settings and was not undone.')
          : pick('撤销失败，请到记忆页查看', 'Could not undo this memory.')
      )
    } finally {
      setBusy(false)
    }
  }

  const handleProjectOnly = async (): Promise<void> => {
    if (!item.id || busy) return
    setBusy(true)
    try {
      await window.yan.projectMemory({
        action: 'edit',
        id: item.id,
        version,
        text: item.text,
        pinned: false,
        scope: 'project',
        category: 'project',
        ...(cwd ? { projectCwd: cwd } : {})
      })
      setVersion((v) => v + 1)
      setState('scoped_project')
      writeState(storeKey, 'scoped_project')
    } catch {
      useStore.getState().notify('error', pick('修改范围失败，请到记忆页查看', 'Could not update scope.'))
    } finally {
      setBusy(false)
    }
  }

  if (item.queued) {
    return (
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-muted-foreground text-xs"
        data-testid="v3-memory-queued-line"
      >
        <BookOpen size={14} className="shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate" title={item.text}>
          {pick('已放入待确认：', 'Pending confirmation: ')}{item.text}
        </span>
        {!readOnly && (
          <button
            type="button"
            className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
            onClick={() => useStore.getState().openSettings('memory')}
          >
            {pick('去确认', 'Review')}
          </button>
        )}
      </div>
    )
  }

  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-muted-foreground text-xs"
      data-testid="v3-memory-saved-line"
    >
      <BookOpen size={14} className="shrink-0" aria-hidden />
      <span className={`min-w-0 flex-1 truncate ${state === 'undone' ? 'line-through opacity-70' : 'text-foreground'}`} title={item.text}>
        {pick('已记住：', 'Remembered: ')}{item.text}
      </span>
      {state === 'undone' ? (
        <span className="text-muted-foreground">{pick('已撤销', 'Undone')}</span>
      ) : (
        <>
          {state === 'scoped_project' && (
            <span className="text-muted-foreground">{pick('已设为仅用于这个项目', 'This project only')}</span>
          )}
          {!readOnly && (
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={busy}
                data-testid="v3-memory-saved-undo"
                className="cursor-pointer text-foreground underline-offset-2 hover:underline disabled:opacity-50"
                onClick={() => void handleUndo()}
              >
                {pick('撤销', 'Undo')}
              </button>
              {item.scope === 'global' && state !== 'scoped_project' && cwd && (
                <button
                  type="button"
                  disabled={busy}
                  data-testid="v3-memory-saved-project-only"
                  className="cursor-pointer text-foreground underline-offset-2 hover:underline disabled:opacity-50"
                  onClick={() => void handleProjectOnly()}
                >
                  {pick('只用于这个项目', 'This project only')}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
