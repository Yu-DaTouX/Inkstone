import { createContext, memo, useContext, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import { useT } from '../../i18n'
import { MessageImage } from './Image'
import { ToolImagePreviews, ToolImagePreviewScope } from './ToolImagePreviews'
import type { FileDiff, UIToolCall } from '../../../../shared/ipc'
import { flattenToolNodes, type ToolCallNode } from '../../../../shared/tool-call-tree'
import { useSessionText } from './text'
import { callPath, editArgLines, readPiDiff, readPrimaryFileDiff, type CallDiffLine } from './turn-changes'
import { generatingArgs, summarize, toolRunningLabel } from './tool-summary'
import { isDeniedCall, stepCategory, stepDescription, stepVerbKey, toolStepTitle, type ToolStepTitle } from './tool-title'
import { approvalCallIds, cachedToolRows, coalesceNodes, formatToolRun, groupTally, liveToolGlowId, mcpDisplayName, summarizeToolRun, toolCategory, toolNodesEqual, toolRunParts, toolTally, toolTallyText, type ToolRow, type ToolRowsCache, type ToolTallyPart } from './tool-run-model'
import { estimateCallLines } from './turn-process'
import { argEntries, isCodemodeTool, isTestCommand, isYanJsonCommand, lastOutputLine, parseTestSummary, parseYanSummaries, previewOutput, readLineRange, relativePath, toolOutputView, writeArgContent, type OutputNotice, type ToolOutputView, type YanSummary } from './tool-output'
import { HighlightedCode } from '../../patterns/HighlightedCode'
import { highlightLanguage } from '../../lib/code-highlight'
import { pickLanguage } from '../preview/preview-language'
import { useStore } from '../../state/store'
import { AskPill } from './AskDock'
import { QuestionReceipt } from './QuestionReceipt'
import { ApprovalReceipt, receiptForCall } from './ApprovalReceipt'
import { isQuestionCall } from './question-receipt'
import { ToolRunStats } from './ToolRunStats'
import { ToolExpansionScope, ToolLocateScope, useHeldRunLabel, useSettledToolRows, useToolExpansion } from './use-tool-run'
import { toolExpansion } from './tool-expansion'
import { useRunNow } from './run-clock'
import { formatDuration } from '../../../../shared/duration'
import { Icon, type SessionIconName } from './Icon'
import { Badge, Button, Collapsible, CollapsibleHeader, CollapsiblePanel, CompletionSweep, DiffStat, Expand, IconButton, ShimmerText } from '../../ui'
import { SearchStepView, WebGroupView } from './web-search/SearchStep'
import { searchStepsOf } from './web-search/model'


const OUTPUT_PREVIEW_LINES = 16
const OUTPUT_PREVIEW_CHARS = 1600
const CONTENT_PREVIEW_LINES = 40
const CONTENT_PREVIEW_CHARS = 8192
const NEST_VISIBLE = 3

export function visibleNestedNodes<T>(children: readonly T[], showAll: boolean): { shown: readonly T[]; earlier: number } {
  if (showAll || children.length <= NEST_VISIBLE) return { shown: children, earlier: 0 }
  return { shown: children.slice(-NEST_VISIBLE), earlier: children.length - NEST_VISIBLE }
}
const NO_APPROVALS: ReadonlySet<string> = new Set()

export const ToolTallyScope = createContext(false)

export function tallyText(parts: readonly ToolTallyPart[], tt: ReturnType<typeof useSessionText>): string {
  return parts.map((part) => toolTallyText(part, tt)).join(' \u00b7 ')
}

export function detailKind(name: string, details?: unknown): 'command' | 'code' | 'change' | 'result' {
  if (isCodemodeTool(name)) return 'code'
  const category = stepCategory(name, details)
  if (category === 'bash') return 'command'
  if (category === 'edit' || category === 'delete' || category === 'write') return 'change'
  return 'result'
}

export function stepIconName(call: UIToolCall): SessionIconName {
  if (isCodemodeTool(call.name)) return 'code'
  switch (toolCategory(call)) {
    case 'command': return 'terminal'
    case 'read': return 'eye'
    case 'edit':
    case 'create':
    case 'delete': return 'edit'
    case 'search': return 'search'
    case 'list': return 'folder'
    case 'fetch':
    case 'web': return 'globe'
    case 'agent': return 'bot'
    case 'todo': return 'tree'
    default: return 'wrench'
  }
}

export function groupIconName(nodes: readonly ToolCallNode[]): SessionIconName {
  const icons = new Set(flattenToolNodes([...nodes]).filter((node) => !node.children.length).map((node) => stepIconName(node.call)))
  return icons.size === 1 ? [...icons][0] : 'layers'
}

function isRunning(call: UIToolCall): boolean {
  return call.status === 'running' || call.status === 'pending'
}

function useCurrentApprovalCall(tools: readonly UIToolCall[], approvalIds: ReadonlySet<string>): string | null {
  const current = useStore((s) => approvalIds.size ? s.approvals[0] : undefined)
  if (!current || current.subagentId) return null
  for (const id of approvalCallIds([current], tools)) {
    if (approvalIds.has(id) && tools.some((call) => call.id === id)) return id
  }
  return null
}

function holdsCall(nodes: readonly ToolCallNode[], id: string): boolean {
  return nodes.some((node) => node.call.id === id || holdsCall(node.children, id))
}

const QuestionStep = memo(function QuestionStep({ call }: { call: UIToolCall }): JSX.Element | null {
  const title = useStore((s) => {
    const request = s.uiRequests.find((item) => item.toolCallId === call.id)
    return request ? request.title ?? null : undefined
  })
  return title !== undefined ? <AskPill kind="answer" title={title ?? undefined} /> : <QuestionReceipt call={call} />
})

export function ToolSteps({ tools: allTools, approvalIds = NO_APPROVALS, glowId: glowProp, alertFailures = true, staged = false }: { tools: UIToolCall[]; approvalIds?: ReadonlySet<string>; glowId?: string | null; alertFailures?: boolean; staged?: boolean }): JSX.Element | null {
  const t = useT()
  const tools = useSettledToolRows(allTools)
  const glowId = glowProp === undefined ? liveToolGlowId(tools) : glowProp
  const tallied = useContext(ToolTallyScope)
  const scope = useContext(ToolExpansionScope)
  const target = useContext(ToolLocateScope)
  const approvalCall = useCurrentApprovalCall(tools, approvalIds)
  const cache = useRef<ToolRowsCache | null>(null)
  cache.current = cachedToolRows(cache.current, tools, approvalIds, target?.callId)
  const grouped = cache.current.rows
  const sole = tallied && grouped.length === 1 && grouped[0].kind === 'group' ? grouped[0] : null
  const rows: ToolRow[] = sole ? sole.nodes.map((node) => ({ kind: 'single', id: node.call.id, node, standalone: false, blocked: approvalIds.has(node.call.id) })) : grouped
  if (!rows.length) return null
  const shown = !staged ? rows : rows.filter((row, index) => index >= rows.length - NEST_VISIBLE || toolExpansion.get(scope, row.id) === true || (row.kind === 'single' && (isRunning(row.node.call) || toolExpansion.get(scope, `step:${row.id}`) === true)) || (row.kind === 'group' && row.summary.running) || (target && holdsCall(row.kind === 'single' ? [row.node] : row.nodes, target.callId)))
  return (
    <section className="v3-steps" data-testid="v3-steps" aria-label={t('proc.title')}>
      <div className="v3-steps-list" data-testid="v3-steps-list">
        {shown.map((row) => {
          if (row.kind === 'group') return <MemoToolGroupRow key={row.id} row={row} glowId={glowId} alertFailures={alertFailures} asking={!!approvalCall && holdsCall(row.nodes, approvalCall)} />
          if (row.kind === 'web') {
            if (target && holdsCall(row.nodes, target.callId)) return row.nodes.map((node) => <MemoStepNode key={node.call.id} node={node} glowId={glowId} depth={0} />)
            return <WebGroupRow key={row.id} row={row} glowId={glowId} />
          }
          if (row.standalone && isQuestionCall(row.node.call)) {
            return target?.callId === row.id
              ? <div key={row.id} data-tool-call-id={row.id}><QuestionStep call={row.node.call} /></div>
              : <QuestionStep key={row.id} call={row.node.call} />
          }
          return <MemoStepNode key={row.id} node={row.node} glowId={glowId} depth={0} blocked={row.blocked} asking={!!approvalCall && holdsCall([row.node], approvalCall)} />
        })}
      </div>
    </section>
  )
}

type StepNodeProps = { node: ToolCallNode; depth: number; glowId: string | null; blocked?: boolean; repeat?: number; asking?: boolean }

function sameStepProps(a: StepNodeProps, b: StepNodeProps): boolean {
  return a.depth === b.depth && a.glowId === b.glowId && !a.blocked === !b.blocked && (a.repeat ?? 1) === (b.repeat ?? 1) && !a.asking === !b.asking && (a.node === b.node || toolNodesEqual([a.node], [b.node]))
}

function WebGroupRow({ row, glowId }: { row: Extract<ToolRow, { kind: 'web' }>; glowId: string | null }): JSX.Element {
  const calls = useMemo(() => row.nodes.map((node) => node.call), [row.nodes])
  return <WebGroupView calls={calls} glow={!!glowId && holdsCall(row.nodes, glowId)} renderFallback={(call) => {
    const node = row.nodes.find((node) => node.call.id === call.id)
    return node ? <MemoStepNode node={node} glowId={glowId} depth={0} /> : null
  }} />
}

function ToolGroupRow({ row, asking, glowId, alertFailures }: { row: Extract<ToolRow, { kind: 'group' }>; asking: boolean; glowId: string | null; alertFailures: boolean }): JSX.Element {
  const t = useT()
  const tt = useSessionText()
  const target = useContext(ToolLocateScope)
  const reveal = target && holdsCall(row.nodes, target.callId) ? target : null
  const [stored, setOpen] = useToolExpansion(row.id, reveal)
  const open = stored ?? false
  const { summary } = row
  const label = formatToolRun(summary, tt)
  const parts = toolRunParts(summary, tt)
  const running = summary.running
  const held = useHeldRunLabel(running ? running.id : null, running ? toolRunningLabel(running, t('tool2.generatingArgs'), tt) : label)
  const shown = held.key !== null ? held.label : label
  const members = open ? coalesceNodes(row.nodes, reveal?.callId) : []
  const showImages = useContext(ToolImagePreviewScope)
  const tallied = useContext(ToolTallyScope)
  const tally = useMemo(() => tallied ? groupTally(row.nodes) : null, [tallied, row.nodes])

  return (
    <Collapsible className="v3-step v3-step-group" data-state={summary.state} data-depth={0} isExpanded={open} onExpandedChange={setOpen}>
      <CollapsibleHeader className="v3-step-head" size="compact" chevron="none" rowHover data-testid="v3-step-group" icon={<Icon name={groupIconName(row.nodes)} size={13} />} actions={open || !showImages ? undefined : <ToolImagePreviews calls={flattenToolNodes(row.nodes).map((node) => node.call)} />}>
        <span className="v3-step-line" title={label}>
          {running ? (
            <ShimmerText className="v3-steps-label" active={summary.state !== 'blocked' && !open && !!glowId && holdsCall(row.nodes, glowId)}>{shown}</ShimmerText>
          ) : tally ? (
            <span className="v3-steps-label v3-steps-tally" data-testid="v3-step-group-tally">
              {tally.map((part) => <span key={part.key} data-failed={(part.failed > 0 && alertFailures) || undefined}>{toolTallyText(part, tt)}</span>)}
            </span>
          ) : (
            <span className="v3-steps-label">
              {parts.map((part, index) => <span key={index} data-failed={(part.failed && alertFailures) || undefined}>{part.text}</span>)}
            </span>
          )}
          {running ? <StepElapsed call={running} paused={summary.state === 'blocked'} /> : <ToolRunStats summary={summary} alertFailures={alertFailures} />}
          {summary.state === 'cancelled' ? <Badge className="v3-steps-badge" data-testid="v3-step-group-cancelled">{t('run.cancelled')}</Badge> : null}
          {summary.needsApproval && !asking ? <Badge tone="ask" className="v3-steps-badge" data-testid="v3-step-group-approval">{tt('runNeedsApproval')}</Badge> : null}
        </span>
      </CollapsibleHeader>
      {asking ? <AskPill kind="approval" /> : null}
      <CollapsiblePanel animated className="v3-step-panel" aria-label={label}>
        {open ? (
          <div className="v3-step-nest" data-testid="v3-step-group-list">
            {members.map((member) => <MemoStepNode key={member.node.call.id} node={member.node} glowId={glowId} depth={1} repeat={member.repeat} />)}
          </div>
        ) : null}
      </CollapsiblePanel>
    </Collapsible>
  )
}

function StepNode({ node, depth, glowId, blocked = false, repeat = 1, asking = false }: StepNodeProps): JSX.Element {
  const t = useT()
  const tt = useSessionText()
  const call = node.call
  const target = useContext(ToolLocateScope)
  const located = target?.callId === call.id ? target : null
  const revealChild = target && holdsCall(node.children, target.callId) ? target : null
  const [stored, setOpen] = useToolExpansion(`step:${call.id}`, located ?? revealChild)
  const [nestAll, setNestAll] = useToolExpansion(`nest:${call.id}`, revealChild)
  const running = isRunning(call)
  const denied = isDeniedCall(call)
  const open = stored ?? false
  const children = depth + 1 >= 4 ? flattenToolNodes(node.children) : node.children
  const tallied = useContext(ToolTallyScope)
  const showImages = useContext(ToolImagePreviewScope)
  const nestedTitle = nestedStepTitle(call, node.children, tt, tallied)
  const title = nestedTitle ?? toolStepTitle(call, tt)
  const selfContained = !!nestedTitle || (stepCategory(call.name, call.details) === 'bash' && !!stepDescription(call))
  const pendingArgs = generatingArgs(call)
  const meta = pendingArgs ? t('tool2.generatingArgs') : title.meta || (selfContained ? '' : t('tool2.noTarget'))
  const nested = collapsedNest(visibleNestedNodes(children, nestAll === true), children, open, running)
  const searches = located || nestedTitle || blocked || asking ? [] : searchStepsOf(call)
  const failed = call.status === 'error' && !call.cancelled && !denied
  const kind = detailKind(call.name, call.details)
  const command = kind === 'command' ? commandOf(call) : ''
  const settledView = !running && call.output && (kind === 'command' || failed) ? toolOutputView(call.name, call.output) : null
  const exitCode = failed && settledView && settledView.exitCode !== null && settledView.exitCode !== 0 ? settledView.exitCode : null
  const tests = command && settledView && isTestCommand(command) ? parseTestSummary(settledView.body) : null
  const lines = kind === 'change' && call.status === 'ok' && !call.cancelled && !nestedTitle ? estimateCallLines(call) : null
  const verbSaysFailed = failed && title.label === stepVerbKey(call, tt)
  const tooltip = [`${title.label} ${meta}`.trim(), title.hint ?? ''].filter(Boolean).join('\n')

  const step = (
    <>
      <CollapsibleHeader className="v3-step-head" size="compact" chevron="none" rowHover data-testid="v3-step" data-tool-call-id={call.id} icon={<Icon name={stepIconName(call)} size={13} />} actions={!showImages ? undefined : <ToolImagePreviews calls={[call, ...(!nested.shown.length ? flattenToolNodes(node.children).map((child) => child.call) : [])]} limit={node.children.length ? 3 : Infinity} />}>
        <CompletionSweep done={!running && !call.cancelled && !denied} settledAt={call.endedAt} />
        <span className="v3-step-line" title={tooltip}>
          <span className="v3-step-label" data-failed={verbSaysFailed || undefined}>
            <ShimmerText active={running && !blocked && call.id === glowId}>{title.label}</ShimmerText>
          </span>
          {denied ? <Icon name="deny" size={13} className="v3-step-deny" /> : null}
          {meta ? (
            <span className="v3-step-target" data-code={(!pendingArgs && title.meta && title.code) || undefined}>
              {meta}
            </span>
          ) : null}
          {lines ? <DiffStat className="v3-step-diff" added={lines.added} removed={lines.removed} data-testid="v3-step-diff-stat" /> : null}
          {tests ? <Badge tone={tests.failed ? 'fail' : 'ok'} className="v3-steps-badge" data-testid="v3-step-tests">{tt('testSummary', { p: tests.passed, f: tests.failed })}</Badge> : null}
          {running && !blocked ? <StepElapsed call={call} /> : null}
          {kind === 'command' && call.status === 'ok' && !call.cancelled ? <span className="v3-step-state" role="img" aria-label={tt('stepDoneMark')} data-testid="v3-step-done"><Icon name="check" size={13} /></span> : null}
          {failed && !verbSaysFailed ? <span className="v3-step-fail" role="img" aria-label={tt('stepFailedMark')} data-testid="v3-step-failed"><Icon name="close" size={13} /></span> : null}
          {exitCode !== null ? <span className="v3-step-time" data-testid="v3-step-exit-code">{tt('exitCode', { n: exitCode })}</span> : null}
          {call.cancelled ? <Badge className="v3-steps-badge" data-testid="v3-step-cancelled">{t('run.cancelled')}</Badge> : null}
          {repeat > 1 ? <span className="v3-step-time">{tt('runRepeat', { n: repeat })}</span> : null}
          {blocked && !asking ? <Badge tone="ask" className="v3-steps-badge" data-testid="v3-step-approval">{tt('runNeedsApproval')}</Badge> : null}
        </span>
      </CollapsibleHeader>
      {asking ? <AskPill kind="approval" /> : call.approval ? <ApprovalReceipt approval={receiptForCall(call, call.approval)} /> : null}
      {running && !blocked && !open && call.output ? <div className="v3-step-live-output" data-testid="v3-step-live-output">{lastOutputLine(call.output)}</div> : null}
      <CollapsiblePanel animated className="v3-step-panel">{open ? <StepDetail call={call} /> : null}</CollapsiblePanel>
      <Expand open={open || running} glide={stored === undefined} aria-hidden={!open && !running || undefined}>
      {nested.shown.length ? (
        <div className="ui-flow-root"><div className="v3-step-nest" role="group" aria-label={t('tool2.nestLabel', { n: children.length })}>
          {open && children.length > NEST_VISIBLE ? (
            <Button variant="ghost" size="sm" className="v3-step-earlier" aria-expanded={nestAll === true} onPress={() => setNestAll(nestAll !== true)} data-testid="v3-step-earlier">
              {nestAll === true ? tt('outputLess') : t('tool2.nestEarlier', { n: nested.earlier })}
            </Button>
          ) : null}
          {nested.shown.map((child) => <MemoStepNode key={child.call.id} node={child} glowId={glowId} depth={depth + 1} />)}
        </div></div>
      ) : null}
      </Expand>
    </>
  )

  return (
    <Collapsible className="v3-step" data-state={call.cancelled ? 'cancelled' : denied ? 'denied' : call.status} data-tool={call.name} data-depth={depth} isExpanded={open} onExpandedChange={setOpen}>
      {searches.length
        ? searches.length > 1
          ? <WebGroupView calls={[call]} glow={call.id === glowId} renderFallback={() => step} />
          : <SearchStepView call={call} step={searches[0]} glow={call.id === glowId}>{step}</SearchStepView>
        : step}
    </Collapsible>
  )
}

function StepElapsed({ call, paused = false }: { call: UIToolCall; paused?: boolean }): JSX.Element | null {
  const now = useRunNow(isRunning(call) && !paused)
  if (call.startedAt === undefined) return null
  return <span className="v3-step-time ui-num" aria-hidden="true" data-testid="v3-step-elapsed">{formatDuration(Math.max(0, now - call.startedAt))}</span>
}

const MemoToolGroupRow = memo(ToolGroupRow)
const MemoStepNode = memo(StepNode, sameStepProps)

export function collapsedNest<T>(nested: { shown: readonly T[]; earlier: number }, children: readonly T[], open: boolean, running: boolean): { shown: readonly T[]; earlier: number } {
  if (open) return nested
  if (running && children.length) return { shown: children.slice(-1), earlier: 0 }
  return { shown: [], earlier: 0 }
}

function nestedStepTitle(call: UIToolCall, children: readonly ToolCallNode[], tt: ReturnType<typeof useSessionText>, tallied: boolean): ToolStepTitle | null {
  if (!children.length || stepDescription(call)) return null
  if (tallied) {
    const meta = tallyText(toolTally(flattenToolNodes([...children]).map((child) => child.call)), tt)
    return meta ? { label: mcpDisplayName(call.name), meta, code: false } : null
  }
  const label = formatToolRun(summarizeToolRun(flattenToolNodes([...children]).map((child) => child.call)), tt)
  return label ? { label, meta: '', code: false } : null
}

function commandOf(call: UIToolCall): string {
  const args = call.args as Record<string, unknown> | undefined
  if (!args || typeof args !== 'object') return ''
  for (const key of ['command', 'CommandLine', 'cmd', 'script', 'code']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

const COMMAND_ARG_KEYS = ['command', 'CommandLine', 'cmd', 'script', 'code', 'timeout', 'description', 'toolSummary']
const READ_ARG_KEYS = ['path', 'file_path', 'file', 'Path', 'FilePath', 'offset', 'limit', 'StartLine', 'EndLine']

function hasArgs(call: UIToolCall): boolean {
  return !!call.args && typeof call.args === 'object' && Object.keys(call.args as object).length > 0
}

function StepDetail({ call }: { call: UIToolCall }): JSX.Element {
  const t = useT()
  const tt = useSessionText()
  const cwd = useStore((s) => s.session?.cwd)
  const [copied, setCopied] = useState(false)
  const kind = detailKind(call.name, call.details)
  const diff = readPrimaryFileDiff(call.details)
  const command = kind === 'command' || kind === 'code' ? commandOf(call) : ''
  const readPath = kind === 'result' && stepCategory(call.name, call.details) === 'read' ? callPath(call) : ''
  const skip = command ? COMMAND_ARG_KEYS : readPath ? READ_ARG_KEYS : []
  const entries = argEntries(call.args, skip)
  const rawArgs = !hasArgs(call) && !command && !readPath ? call.argsRaw ?? '' : ''
  const argsShown = entries.length > 0 || !!rawArgs
  const onlyCommand = !!command && !entries.length
  const failed = call.status === 'error' && !call.cancelled && !isDeniedCall(call)
  const view = call.output ? toolOutputView(call.name, call.output) : null
  const yan = kind === 'command' && view && isYanJsonCommand(command) ? parseYanSummaries(view.body) : null
  const body = yan ? yan.rest : view?.body ?? ''
  const range = readLineRange(call.args)
  const copy = (): void => {
    const copyText = [command ? (kind === 'code' ? command : `$ ${command}`) : '', call.args && !onlyCommand ? JSON.stringify(call.args, null, 2) : onlyCommand ? '' : call.argsRaw ?? '', call.output ?? ''].filter(Boolean).join('\n\n')
    void navigator.clipboard.writeText(copyText || summarize(call)).then(
      () => { setCopied(true); window.setTimeout(() => setCopied(false), 1600) },
      () => undefined
    )
  }

  return (
    <div className="v3-step-detail" data-kind={kind}>
      <div className="v3-step-detail-bar">
        <IconButton size="sm" aria-label={t('tool.copyDetail')} onPress={copy}><Icon name={copied ? 'check' : 'copy'} size={14} /></IconButton>
      </div>
      {call.historySummary ? <div className="v3-step-note">{t('tool2.historySummary')}</div> : null}
      {call.nestedCallsIncomplete ? <div className="v3-step-note">{t('tool2.nestedIncomplete')}</div> : null}
      {call.images?.length ? (
        <div className="v3-step-images">
          {call.images.map((im, i) => im.data ? <MessageImage key={i} src={`data:${im.mimeType};base64,${im.data}`} alt={t('tool.image', { tool: call.name })} sourceCwd={cwd} className="v3-md-image" /> : im.url ? <MessageImage key={i} src={im.url} alt={t('tool.image', { tool: call.name })} sourceCwd={cwd} className="v3-md-image" /> : null)}
        </div>
      ) : null}
      {kind === 'change' ? (
        <ChangeDetail call={call} diff={diff} cwd={cwd} />
      ) : (
        <>
          {command && kind === 'code' ? (
            <section className="v3-step-sec" data-sec="code">
              <pre className="v3-step-code" data-testid="v3-step-code"><HighlightedCode code={command} lang="javascript" /></pre>
            </section>
          ) : command ? (
            <section className="v3-step-sec" data-sec="command">
              <pre className="v3-step-cmd-line"><span className="v3-step-cmd-prompt" aria-hidden>$ </span>{command}</pre>
            </section>
          ) : null}
          {readPath ? (
            <section className="v3-step-sec" data-sec="path">
              <div className="v3-step-path" data-testid="v3-step-read-path">
                <Icon name="file" size={13} />
                <span title={readPath}>{relativePath(readPath, cwd)}</span>
                {range ? <span className="v3-step-status">{range.to === null ? tt('stepLinesFrom', { a: range.from }) : tt('stepLines', { a: range.from, b: range.to })}</span> : null}
              </div>
            </section>
          ) : null}
          {argsShown ? (
            <section className="v3-step-sec" data-sec="args">
              <div className="v3-step-sec-head">{tt('detailArgs')}</div>
              {rawArgs ? <pre className="v3-step-pre args">{rawArgs}</pre> : <ArgList entries={entries} />}
            </section>
          ) : null}
          {view && (body || yan || view.notices.length || (view.exitCode !== null && view.exitCode !== 0)) ? (
            <section className="v3-step-sec" data-sec="output">
              {argsShown ? <div className="v3-step-sec-head">{tt('detailOutput')}</div> : null}
              {yan ? <YanSummaryList summaries={yan.summaries} /> : null}
              {body ? <StepOutput text={body} error={failed || !!call.cancelled} tail={kind !== 'result' || failed} lang={readPath && !failed ? languageOf(readPath, body) : null} /> : null}
              <OutputNotes view={view} />
            </section>
          ) : call.status === 'ok' ? <div className="v3-step-note">{t('tool.noOutput')}</div> : null}
        </>
      )}
    </div>
  )
}

function ArgList({ entries }: { entries: ReturnType<typeof argEntries> }): JSX.Element {
  return (
    <dl className="v3-step-args" data-testid="v3-step-args">
      {entries.map((entry) => (
        <div key={entry.key} className="v3-step-arg" data-block={entry.block || undefined}>
          <dt className="v3-step-arg-key">{entry.key}</dt>
          <dd className="v3-step-arg-value">{entry.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function noticeText(notice: OutputNotice, tt: ReturnType<typeof useSessionText>): string {
  if (notice.kind === 'truncated') return notice.path ? tt('outputTruncatedPath', { path: notice.path }) : tt('outputTruncated')
  if (notice.kind === 'lines') {
    const lines = tt('outputLinesOf', { a: notice.from, b: notice.to, n: notice.total })
    return notice.path ? `${lines} \u00b7 ${tt('outputTruncatedPath', { path: notice.path })}` : lines
  }
  if (notice.kind === 'more') return tt('outputMoreInFile', { n: notice.n })
  return notice.text
}

function OutputNotes({ view }: { view: ToolOutputView }): JSX.Element | null {
  const tt = useSessionText()
  const exit = view.exitCode !== null && view.exitCode !== 0 ? view.exitCode : null
  if (!view.notices.length && exit === null) return null
  return (
    <>
      {view.notices.length ? <div className="v3-step-note" data-testid="v3-step-output-notice">{view.notices.map((notice) => noticeText(notice, tt)).join(' \u00b7 ')}</div> : null}
      {exit !== null ? <div className="v3-step-exit" data-testid="v3-step-exit">{tt('exitCode', { n: exit })}</div> : null}
    </>
  )
}

function YanSummaryList({ summaries }: { summaries: readonly YanSummary[] }): JSX.Element {
  const tt = useSessionText()
  return (
    <div className="v3-step-summary" data-testid="v3-step-yan-summary">
      {summaries.map((summary, i) => (
        <div key={i} className="v3-step-summary-item">
          <div className="v3-step-summary-title">{summary.kind === 'search' ? (summary.count !== null ? tt('yanSearchResults', { n: summary.count }) : tt('yanSearch')) : summary.title}</div>
          {summary.points.length ? (
            <ul className="v3-step-summary-points">
              {summary.points.map((point, j) => <li key={j}>{point}</li>)}
            </ul>
          ) : null}
          {summary.kind === 'page' && summary.body ? <StepOutput text={summary.body} /> : null}
        </div>
      ))}
    </div>
  )
}

function syncOutputScroll(pre: HTMLPreElement): void {
  pre.toggleAttribute('data-scroll-y', pre.clientHeight > 0 && pre.scrollHeight > pre.clientHeight)
}

function StepOutput({ text, error = false, tail = false, lang = null }: { text: string; error?: boolean; tail?: boolean; lang?: string | null }): JSX.Element {
  const tt = useSessionText()
  const [expanded, setExpanded] = useState(false)
  const preRef = useRef<HTMLPreElement>(null)
  const position = useRef<{ top: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const saved = position.current
    position.current = null
    if (saved && expanded && tail && preRef.current) preRef.current.scrollTop = saved.top + preRef.current.scrollHeight - saved.height
  }, [expanded, tail])
  const preview = previewOutput(text, { tail, maxLines: OUTPUT_PREVIEW_LINES, maxChars: OUTPUT_PREVIEW_CHARS })
  const truncated = preview.text !== text
  const shown = truncated && !expanded ? preview.text : text
  useLayoutEffect(() => {
    const pre = preRef.current
    if (pre) syncOutputScroll(pre)
  }, [shown, lang])
  useLayoutEffect(() => {
    const pre = preRef.current
    if (!pre) return
    const observer = new ResizeObserver(() => syncOutputScroll(pre))
    observer.observe(pre)
    return () => observer.disconnect()
  }, [])
  const leadShown = error && (!truncated || expanded || !tail)
  const cut = shown.indexOf('\n')
  return (
    <>
      {truncated ? (
        <Button size="sm" variant="ghost" aria-expanded={expanded} data-testid="v3-step-output-toggle" onPress={() => {
          const pre = preRef.current
          if (pre) position.current = { top: pre.scrollTop, height: pre.scrollHeight }
          setExpanded((value) => !value)
        }}>
          {expanded ? tt('outputLess') : tt('outputMore', { n: preview.total })}
        </Button>
      ) : null}
      {preview.hidden > 0 && !expanded && tail ? <div className="v3-step-note" data-testid="v3-step-output-earlier">{tt('outputEarlier', { n: preview.hidden })}</div> : null}
      <div className="ui-flow-root"><pre ref={preRef} className="v3-step-pre out" data-testid="v3-step-output" data-error={error || undefined} role="group">
        {leadShown ? (
          <>
            <span className="v3-step-out-lead">{cut < 0 ? shown : shown.slice(0, cut)}</span>
            {cut < 0 ? null : shown.slice(cut)}
          </>
        ) : lang ? <HighlightedCode code={shown} lang={lang} /> : shown}
      </pre></div>
    </>
  )
}

function useCodeNowrap(): true | undefined {
  return useStore((s) => s.settings?.codeWrap === false) || undefined
}

function DiffLines({ lines }: { lines: readonly CallDiffLine[] }): JSX.Element {
  const numbered = lines.some((line) => line.num !== null)
  const nowrap = useCodeNowrap()
  return (
    <pre className="v3-step-patch" data-numbered={numbered || undefined} data-nowrap={nowrap} data-testid="v3-step-diff">
      {lines.map((line, i) => line.kind === 'skip' ? (
        <span key={i} className="v3-diff-line" data-kind="skip">{'\u22ef\n'}</span>
      ) : (
        <span key={i} className="v3-diff-line" data-kind={line.kind}>
          {numbered ? <span className="v3-diff-num" aria-hidden>{line.num ?? ''}</span> : null}
          <span className="v3-diff-sign" aria-hidden>{line.kind === 'add' ? '+' : line.kind === 'del' ? '\u2212' : ' '}</span>
          {line.text}{'\n'}
        </span>
      ))}
    </pre>
  )
}

function languageOf(path: string, source?: string): string | null {
  return pickLanguage(path, (value) => highlightLanguage(value) !== null, source)
}

function FileContentPreview({ path, content }: { path: string; content: string }): JSX.Element {
  const tt = useSessionText()
  const [all, setAll] = useState(false)
  const text = content.replace(/\r\n/g, '\n').replace(/\n$/, '')
  const preview = previewOutput(text, { tail: false, maxLines: CONTENT_PREVIEW_LINES, maxChars: CONTENT_PREVIEW_CHARS })
  const long = preview.text !== text
  const shown = all ? text : preview.text
  const nowrap = useCodeNowrap()
  return (
    <>
      {long ? (
        <Button size="sm" variant="ghost" aria-expanded={all} data-testid="v3-step-content-toggle" onPress={() => setAll((v) => !v)}>
          {all ? tt('contentLess') : tt('contentMore', { n: preview.total })}
        </Button>
      ) : null}
      <pre className="v3-step-patch v3-step-file" data-nowrap={nowrap} data-testid="v3-step-content"><HighlightedCode code={shown} lang={languageOf(path, shown)} /></pre>
    </>
  )
}

/** bare：外面已经写了文件名和行数，只画内容 */
export function ChangeDetail({ call, diff, cwd, bare = false }: { call: UIToolCall; diff: FileDiff | null; cwd?: string; bare?: boolean }): JSX.Element {
  const t = useT()
  const tt = useSessionText()
  const nowrap = useCodeNowrap()
  const denied = isDeniedCall(call)
  const failed = call.status === 'error' && !call.cancelled && !denied
  if (!diff) {
    const path = callPath(call)
    const pi = readPiDiff(call.details)
    const fallback = pi ? null : editArgLines(call.args)
    const content = pi || fallback ? null : writeArgContent(call.args)
    const contentLines = content === null ? 0 : content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length
    const showOutput = !!call.output && (failed || (!pi && !fallback && content === null))
    return (
      <>
        {bare ? null : <div className="v3-step-path">
          <Icon name="file" size={13} />
          <span title={path}>{path ? relativePath(path, cwd) : call.name}</span>
          {content !== null ? <span className="v3-step-status">{tt('contentLines', { n: contentLines })}</span> : null}
          <span className="v3-code-sp" />
          {pi ? <span className="v3-add">+{pi.added}</span> : null}
          {pi ? <span className="v3-del">−{pi.removed}</span> : null}
        </div>}
        {failed ? <div className="v3-step-note err">{t('tool.notApplied')}</div> : null}
        {showOutput ? <StepOutput text={toolOutputView(call.name, call.output ?? '').body} error={failed} tail={failed} /> : null}
        {pi ? <DiffLines lines={pi.lines} /> : fallback ? (
          <>
            <div className="v3-step-note">{t('tool.diffUnavailable')}</div>
            <DiffLines lines={fallback} />
          </>
        ) : content !== null ? <FileContentPreview path={path} content={content} /> : <div className="v3-step-note">{t('tool.diffUnavailable')}</div>}
      </>
    )
  }
  const status = diff.status === 'created' ? t('tool.diffCreated') : diff.status === 'deleted' ? t('tool.diffDeleted') : diff.status === 'unchanged' ? t('tool.diffUnchanged') : ''
  const tooLarge = diff.before.tooLarge || diff.after.tooLarge
  return (
    <>
      {bare ? null : <div className="v3-step-path">
        <Icon name="file" size={13} />
        <span title={diff.path}>{relativePath(diff.path, cwd)}</span>
        {status ? <span className="v3-step-status">{status}</span> : null}
        <span className="v3-code-sp" />
        {diff.added >= 0 ? <span className="v3-add">+{diff.added}</span> : null}
        {diff.removed >= 0 ? <span className="v3-del">−{diff.removed}</span> : null}
      </div>}
      {failed ? <div className="v3-step-note err">{t('tool.notApplied')}</div> : null}
      {tooLarge ? <div className="v3-step-note">{t('tool.diffTooLarge')}</div> : null}
      {diff.patch ? (
        <pre className="v3-step-patch" data-raw="" data-nowrap={nowrap}>
          {diff.patch.split('\n').map((line, i) => (
            <span key={i} className="v3-diff-line" data-kind={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'context'}>{line}{'\n'}</span>
          ))}
        </pre>
      ) : !tooLarge && diff.status !== 'unchanged' ? <div className="v3-step-note">{t('tool.diffNoPatch')}</div> : null}
    </>
  )
}
