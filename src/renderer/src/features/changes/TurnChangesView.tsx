import { useMemo, useState, type ReactElement } from 'react'
import { defineLabels } from '../../i18n/define-labels'
import { useI18n } from '../../i18n'
import { useStore } from '../../state/store'
import { Button, Collapsible, CollapsibleHeader, CollapsiblePanel, DiffStat, IconButton, Notice } from '../../ui'
import { CardTime } from '../../ui/Card'
import { FileTypeIcon } from '../../ui/FileTypeIcon'
import { ArrowLeft, Eye } from '../../ui/icons'
import { ChangeDetail } from '../session/ToolSteps'
import { readPiDiff, type TurnFileEdit, type TurnFileStatus } from '../session/turn-changes'
import { PaneTitle, usePaneMenu } from '../workbench/pane-chrome'
import { ChangePathLabel, ChangeStatusMark } from './ChangeEntryLabel'
import { distinctChangeDirs } from './file-list'
import { changesText, type ChangesText } from './text'
import { leaveTurnChanges, type TurnView, type TurnViewFile } from './turn-view'
import './changes-pane.css'

const [ZH, EN] = defineLabels({
  title: ['本轮改动', 'Changes this turn'],
  files: [(n: number): string => `${n} 个文件`, (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`],
  back: ['看全部更改', 'Show all changes'],
  open: ['打开文件', 'Open file'],
  nth: [(n: number): string => `第 ${n} 次`, (n: number) => `Edit ${n}`],
  ignored: ['Git 已忽略', 'Ignored by Git'],
  ignoredAll: ['这些文件都被 Git 忽略，提交时不会带上。', 'Git ignores all of these files, so commits leave them out.'],
  deliverables: ['交付文件', 'Deliverables']
})

const STATUS_CODE: Record<TurnFileStatus, string> = { created: 'A', modified: 'M', deleted: 'D' }

function editLines({ call, diff }: TurnFileEdit): { added: number; removed: number } | null {
  if (diff) return diff.added >= 0 && diff.removed >= 0 ? diff : null
  return readPiDiff(call.details)
}

export function TurnChangesView({ view, owner }: { view: TurnView; owner: string }): ReactElement {
  const { lang } = useI18n()
  const text = lang === 'en-US' ? EN : ZH
  const paneText = useMemo(() => changesText(lang), [lang])
  const previewFile = useStore((s) => s.previewFile)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const dirs = useMemo(() => distinctChangeDirs(view.files.map((item) => item.dir + item.base)), [view])
  const allIgnored = view.files.length > 0 && view.files.every((item) => item.ignored)
  const toggle = (path: string): void => setExpanded((current) => {
    const next = new Set(current)
    if (!next.delete(path)) next.add(path)
    return next
  })
  const allExpanded = view.files.length > 0 && view.files.every((item) => expanded.has(item.file.path))
  usePaneMenu('changes', view.files.length > 1 ? [{
    id: 'turn-changes:expand',
    label: allExpanded ? paneText.collapseAll : paneText.expandAll,
    onAction: () => setExpanded(new Set(allExpanded ? [] : view.files.map((item) => item.file.path)))
  }] : [])
  return (
    <section className="changes-pane" aria-label={text.title} data-testid="turn-changes-view">
      <PaneTitle>
        <span className="changes-pane__title">
          <IconButton size="sm" aria-label={text.back} tooltip={text.back} onPress={() => leaveTurnChanges(owner)} data-testid="turn-changes-back"><ArrowLeft size={14} /></IconButton>
          <span className="changes-turn__title">{text.title}</span>
          <span className="changes-pane__count" data-testid="turn-changes-count">{text.files(view.files.length || view.deliverables.length)}</span>
          {view.added >= 0 ? <DiffStat className="changes-pane__totals" hideZero added={view.added} removed={view.removed} /> : null}
        </span>
      </PaneTitle>
      {view.prompt ? (
        <div className="changes-turn__prompt" title={view.prompt.text} data-testid="turn-changes-prompt">
          {view.prompt.timestamp ? <CardTime at={view.prompt.timestamp} /> : null}
          <span className="changes-turn__prompt-text">{view.prompt.text.replace(/\s+/g, ' ')}</span>
        </div>
      ) : null}
      {allIgnored ? <Notice variant="hint" className="changes-pane__hint">{text.ignoredAll}</Notice> : null}
      <div className="changes-pane__main" tabIndex={-1}>
        {view.files.map((item) => (
          <TurnFile
            key={item.file.path}
            item={item}
            dir={dirs.get(item.dir + item.base) ?? ''}
            cwd={view.cwd}
            lang={lang}
            text={text}
            paneText={paneText}
            badge={item.ignored && !allIgnored}
            expanded={expanded.has(item.file.path)}
            onToggle={() => toggle(item.file.path)}
            onOpen={() => void previewFile(item.file.path, undefined, view.cwd)}
          />
        ))}
        {view.deliverables.length ? (
          <section className="changes-turn__deliverables" aria-label={text.deliverables}>
            {view.files.length ? <h3 className="changes-turn__heading">{text.deliverables}</h3> : null}
            {view.deliverables.map((file) => (
              <Button key={file.path} size="sm" variant="ghost" className="changes-turn__file" title={file.path} icon={<FileTypeIcon name={file.base} size={14} />} onPress={() => void previewFile(file.path, file.line, view.cwd, file.lineEnd)} data-testid="turn-changes-deliverable">
                {file.base}
              </Button>
            ))}
          </section>
        ) : null}
      </div>
    </section>
  )
}

function TurnFile({ item, dir, cwd, lang, text, paneText, badge, expanded, onToggle, onOpen }: {
  item: TurnViewFile
  dir: string
  cwd?: string
  lang: string
  text: typeof ZH
  paneText: ChangesText
  badge: boolean
  expanded: boolean
  onToggle: () => void
  onOpen: () => void
}): ReactElement {
  const { file, edits } = item
  const path = item.dir + item.base
  return (
    <section className="changes-file" data-path={path} data-collapsed={expanded ? undefined : ''} data-testid="turn-changes-file">
      <Collapsible isExpanded={expanded} onExpandedChange={onToggle}>
        <CollapsibleHeader
          className="changes-file__head"
          tone="emphasized"
          rowHover
          accessory={(
            <>
              {file.added + file.removed > 0 ? <DiffStat hideZero added={file.added} removed={file.removed} /> : null}
              {badge ? <span className="changes-turn__ignored">{text.ignored}</span> : null}
            </>
          )}
          actions={file.status === 'deleted' ? undefined : (
            <IconButton size="sm" aria-label={text.open} tooltip={text.open} onPress={onOpen} data-testid="turn-changes-open"><Eye size={14} aria-hidden /></IconButton>
          )}
        >
          <ChangePathLabel path={path} dir={dir} mark={<ChangeStatusMark item={{ path, status: STATUS_CODE[file.status], untracked: false }} lang={lang} text={paneText} />} />
        </CollapsibleHeader>
        <CollapsiblePanel className="changes-file__body">
          {expanded ? edits.map((edit, index) => {
            const lines = edits.length > 1 ? editLines(edit) : null
            return (
              <div key={`${edit.call.id}:${index}`} className="changes-turn__edit">
                {edits.length > 1 ? <div className="changes-turn__nth">{text.nth(index + 1)}{lines ? <DiffStat hideZero added={lines.added} removed={lines.removed} /> : null}</div> : null}
                <ChangeDetail call={edit.call} diff={edit.diff} cwd={cwd} bare />
              </div>
            )
          }) : null}
        </CollapsiblePanel>
      </Collapsible>
    </section>
  )
}
