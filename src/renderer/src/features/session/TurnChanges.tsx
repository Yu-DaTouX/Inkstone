import { useEffect, useMemo, useState, type JSX } from 'react'
import { defineLabels } from '../../i18n/define-labels'
import { useShallow } from 'zustand/react/shallow'
import { PanelRight, Undo2 } from '../../ui/icons'
import { Button, DiffStat } from '../../ui'
import { FileTypeIcon } from '../../ui/FileTypeIcon'
import { useI18n, type Lang } from '../../i18n'
import { useStore } from '../../state/store'
import { leaveTurnChanges, showTurnChanges, useTurnChangesShown } from '../changes/turn-view'
import { openPanelTool } from '../workbench/panel-actions'
import { matchCheckpoint } from '../../../../shared/checkpoints'
import type { UIMessage } from '../../../../shared/ipc'
import type { AssistantTurn } from '../../../../shared/turns'
import { CHANGE_ROWS_MAX, changeRows, type TurnChangeRow, type TurnChanges as TurnChangeSet, type TurnFileStatus } from './turn-changes'
import type { ReplyFileLink } from './turn-outcome'
import { turnFileEdits } from './turn-process'
import { activateForRewind, needsActivation } from './rewind-actions'
import { useTurnScope } from './turn-scope'
import './turn-changes.css'

type ChangesText = typeof ZH

const [ZH, EN] = defineLabels({
  title: ['本轮改动', 'Changes this turn'],
  files: [(n: number): string => `${n} 个文件`, (n: number) => `${n} files`],
  created: [(n: number): string => `新建 ${n}`, (n: number) => `${n} created`],
  modified: [(n: number): string => `编辑 ${n}`, (n: number) => `${n} edited`],
  deleted: [(n: number): string => `删除 ${n}`, (n: number) => `${n} deleted`],
  onlyCreated: [(n: number): string => `新建 ${n} 个文件`, (n: number) => `Created ${n} ${n === 1 ? 'file' : 'files'}`],
  onlyModified: [(n: number): string => `编辑 ${n} 个文件`, (n: number) => `Edited ${n} ${n === 1 ? 'file' : 'files'}`],
  onlyDeleted: [(n: number): string => `删除 ${n} 个文件`, (n: number) => `Deleted ${n} ${n === 1 ? 'file' : 'files'}`],
  deliverables: [(n: number): string => `${n} 个交付文件`, (n: number) => `${n} ${n === 1 ? 'deliverable' : 'deliverables'}`],
  openTurn: ['在右栏查看', 'View in right panel'],
  view: ['查看更改', 'View changes'],
  undo: ['撤销', 'Undo'],
  ignoredAll: ['Git 已忽略', 'Ignored by Git'],
  ignoredAllHint: ['这些文件被 Git 忽略，改动面板不列出；点文件名可预览', 'Git ignores these files, so the Changes panel does not list them. Click a file name to preview it.'],
  ignoredSome: [(n: number): string => `${n} 个文件被 Git 忽略，改动面板不列出`, (n: number) => `${n} ${n === 1 ? 'file is' : 'files are'} ignored by Git and not listed in the Changes panel`]
})

function changesText(lang: Lang): ChangesText {
  return lang === 'en-US' ? EN : ZH
}

const STATUSES = ['created', 'modified', 'deleted'] as const
const ONLY = { created: 'onlyCreated', modified: 'onlyModified', deleted: 'onlyDeleted' } as const

/** 只有一种改动时一句话说完；几种混着时先报总数，再按种类拆开 */
function summaryOf(text: ChangesText, counts: Record<TurnFileStatus, number> | undefined, deliverables: number): { lead: string; notes: string[] } {
  const present = counts ? STATUSES.filter((status) => counts[status] > 0) : []
  const extra = deliverables ? [text.deliverables(deliverables)] : []
  if (!counts || !present.length) return { lead: extra.join(''), notes: [] }
  if (present.length === 1) return { lead: text[ONLY[present[0]]](counts[present[0]]), notes: extra }
  const total = present.reduce((sum, status) => sum + counts[status], 0)
  return { lead: text.files(total), notes: [present.map((status) => text[status](counts[status])).join(' \u00b7 '), ...extra] }
}

function promptBefore(messages: readonly UIMessage[], sourceIds: readonly string[]): { text: string; timestamp?: number } | null {
  const first = messages.findIndex((m) => m.id === sourceIds[0])
  for (let i = first - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'user' && m.text) return { text: m.text, timestamp: m.timestamp }
  }
  return null
}

/** 这一轮之后的下一句话是几时发的：那以后的改动不归这一轮 */
function nextPromptAt(messages: readonly UIMessage[], sourceIds: readonly string[]): number | undefined {
  const last = messages.findLastIndex((m) => m.id === sourceIds.at(-1))
  return last < 0 ? undefined : messages.slice(last + 1).find((m) => m.role === 'user')?.timestamp
}

const NO_DELIVERABLES: readonly ReplyFileLink[] = []

const NOT_IGNORED: ReadonlySet<string> = new Set()

function useIgnoredPaths(cwd: string | undefined, paths: readonly string[]): ReadonlySet<string> {
  const key = paths.length ? JSON.stringify(paths) : ''
  const [result, setResult] = useState<{ cwd: string; key: string; ignored: ReadonlySet<string> } | null>(null)
  useEffect(() => {
    if (!key || !cwd) return undefined
    const git = typeof window === 'undefined' ? undefined : window.yan?.git
    if (typeof git?.screenPaths !== 'function') return undefined
    let alive = true
    git
      .screenPaths(cwd, JSON.parse(key) as string[])
      .then((screen) => {
        if (alive) setResult({ cwd, key, ignored: new Set(screen?.ignored) })
      })
      .catch(() => { if (alive) setResult(null) })
    return () => {
      alive = false
    }
  }, [key, cwd])
  return result && result.cwd === cwd && result.key === key ? result.ignored : NOT_IGNORED
}

export function TurnChanges({ turn, sessionId, changes, deliverables = NO_DELIVERABLES, cwd, previewCwd, readOnly, rewindOwner }: {
  turn: AssistantTurn
  sessionId: string | null
  changes: TurnChangeSet | null
  deliverables?: readonly ReplyFileLink[]
  cwd?: string
  previewCwd?: string
  readOnly: boolean
  rewindOwner: string | null
}): JSX.Element | null {
  const { lang } = useI18n()
  const scope = useTurnScope()
  // 消息编号只在一个会话里唯一，分屏、子代理页同时开着时要带上会话
  const viewKey = `${sessionId ?? scope?.view?.key ?? ''}:${turn.id}`
  const shown = useTurnChangesShown(viewKey)
  const openRewind = useStore((s) => s.openRewind)
  const [opening, setOpening] = useState(false)
  const previewFile = useStore((s) => s.previewFile)
  // 只是打开看的旧会话还没有 rewindOwner，先认会话编号；点了再激活它
  const owner = readOnly || !changes ? null : rewindOwner ?? sessionId
  const checkpoints = useStore((s) => s.checkpoints)
  const owned = useMemo(
    () => (owner ? checkpoints.filter((record) => record.sessionKey === owner) : []),
    [checkpoints, owner]
  )
  const anchor = useStore(useShallow((s) => (owned.length ? promptBefore(s.messages, turn.sourceIds) : null)))
  const checkpointId = useMemo(() => {
    if (!owned.length || !anchor) return null
    return matchCheckpoint(owned, anchor.text, anchor.timestamp)?.id ?? null
  }, [anchor, owned])
  const rows = useMemo(() => (changes ? changeRows(changes.files, cwd) : []), [changes, cwd])
  const changedPaths = useMemo(() => rows.map((row) => row.file.path), [rows])
  const ignored = useIgnoredPaths(cwd || previewCwd, changedPaths)
  if (!rows.length && !deliverables.length) return null
  const allIgnored = changedPaths.length > 0 && changedPaths.every((path) => ignored.has(path))

  const text = changesText(lang)
  const prompt = checkpointId ? anchor : null
  const checkpoint = checkpointId ? { id: checkpointId } : null
  const { lead, notes } = summaryOf(text, changes?.counts, deliverables.length)
  const totals = rows.length > 1 && changes && changes.added >= 0 && changes.added + changes.removed > 0 ? changes : null
  const label = [text.title, lead, ...notes, totals && totals.added ? `+${totals.added}` : '', totals && totals.removed ? `\u2212${totals.removed}` : '', allIgnored ? text.ignoredAll : ''].filter(Boolean).join(', ')
  const strip = rows.length + deliverables.length > CHANGE_ROWS_MAX
  const openFile = (file: ReplyFileLink): void => void previewFile(file.path, file.line, previewCwd, file.lineEnd)
  const openChange = (path: string): void => void previewFile(path, undefined, previewCwd || cwd)
  const openTurn = (): void => {
    const edits = turnFileEdits(turn, cwd)
    showTurnChanges({
      key: viewKey,
      cwd: previewCwd || cwd,
      files: rows.map((row) => ({ ...row, edits: edits.get(row.file.path) ?? [], ignored: ignored.has(row.file.path) })),
      deliverables,
      added: changes?.added ?? -1,
      removed: changes?.removed ?? -1,
      prompt: promptBefore(scope?.messages ?? useStore.getState().messages, turn.sourceIds)
    })
  }
  const openAll = (): void => {
    leaveTurnChanges()
    openPanelTool('changes')
  }

  const facts = (
    <>
      <span className="v3-result-label" data-testid="v3-turn-changes-label">{text.title}</span>
      <span className="v3-chg-notes">
        <span className="v3-chg-summary" data-testid="v3-turn-changes-summary">{lead}</span>
        {totals ? <DiffStat className="v3-chg-stats" hideZero added={totals.added} removed={totals.removed} /> : null}
        {notes.map((note) => <span key={note}>{note}</span>)}
        {allIgnored ? <span title={strip ? undefined : text.ignoredAllHint} data-testid="v3-turn-changes-ignored">{text.ignoredAll}</span> : null}
      </span>
    </>
  )
  const undoTurn = async (recordId: string, preview: string): Promise<void> => {
    const until = nextPromptAt(scope?.messages ?? useStore.getState().messages, turn.sourceIds)
    if (needsActivation(rewindOwner)) {
      setOpening(true)
      if (!(await activateForRewind().finally(() => setOpening(false)))) return
    }
    openRewind({
      recordId, entryId: null, preview, composerText: '',
      turn: { files: changedPaths, mentioned: deliverables.map((file) => file.path), until }
    })
  }
  const undo = checkpoint && prompt ? (
    <Button size="sm" variant="ghost" className="v3-chg-undo" aria-label={text.undo} title={text.undo} icon={<Undo2 size={13} />} isDisabled={opening} onPress={() => void undoTurn(checkpoint.id, prompt.text)} data-testid="v3-turn-changes-undo">
      {text.undo}
    </Button>
  ) : null

  if (strip) {
    return (
      <section className="v3-chg" data-strip="" data-testid="v3-turn-changes" aria-label={text.title}>
        <header className="v3-chg-head">
          <button type="button" className="v3-chg-open" title={text.openTurn} aria-label={`${label}, ${text.openTurn}`} aria-current={shown ? 'true' : undefined} onClick={openTurn} data-testid="v3-turn-changes-open">
            {facts}
          </button>
          {undo ? <div className="v3-chg-actions">{undo}</div> : null}
          <PanelRight size={14} className="v3-chg-go" aria-hidden="true" />
        </header>
      </section>
    )
  }

  return (
    <section className="v3-chg" data-testid="v3-turn-changes" aria-label={label}>
      <header className="v3-chg-head">
        <div className="v3-chg-title">{facts}</div>
        <div className="v3-chg-actions">
          {undo}
          {changes && !allIgnored ? (
            <Button size="sm" variant="ghost" title={ignored.size > 0 ? text.ignoredSome(ignored.size) : undefined} onPress={openAll} data-testid="v3-turn-changes-view">
              {text.view}
            </Button>
          ) : null}
        </div>
      </header>
      <ul className="v3-chg-list">
        {rows.map((row) => (
          <li key={row.file.path} className="v3-chg-row" data-testid="v3-turn-changes-row" title={row.file.path}>
            <ChangePath row={row} onOpen={openChange} />
            {row.file.added + row.file.removed > 0 ? <DiffStat className="v3-chg-stats" hideZero added={row.file.added} removed={row.file.removed} /> : null}
          </li>
        ))}
        {deliverables.map((file) => (
          <li key={file.path} className="v3-chg-row" data-kind="deliverable">
            <DeliverableButton file={file} onOpen={openFile} />
            {file.label && file.label !== file.base ? <span className="v3-chg-note">{file.label}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

function ChangePath({ row, onOpen }: { row: TurnChangeRow; onOpen: (path: string) => void }): JSX.Element {
  return (
    <Button size="sm" variant="ghost" className="v3-chg-path" title={row.file.path} icon={<FileTypeIcon name={row.base} size={14} />} onPress={() => onOpen(row.file.path)} data-testid="v3-turn-change-file">
      <span className="v3-chg-name">
        {row.dir ? <span className="v3-chg-dir">{row.dir}</span> : null}
        <span className="v3-chg-base">{row.base}</span>
      </span>
    </Button>
  )
}

function DeliverableButton({ file, onOpen }: { file: ReplyFileLink; onOpen: (file: ReplyFileLink) => void }): JSX.Element {
  return (
    <Button
      size="sm"
      variant="ghost"
      className="v3-chg-file"
      icon={<FileTypeIcon name={file.base} size={14} />}
      title={file.label && file.label !== file.base ? `${file.label}\n${file.path}` : file.path}
      onPress={() => onOpen(file)}
      data-testid="v3-turn-file"
    >
      {file.base}
    </Button>
  )
}
