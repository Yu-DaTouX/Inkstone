import { pick } from '../../shared/ui-lang'
import { APPROVAL_DETAIL_MAX, DENIED_ACTION_GUIDANCE, DENIED_WITH_FEEDBACK_GUIDANCE } from '../../shared/approval'
import { CapabilityCommandError } from '../capability-server'
import type { McpConnectionManager, McpConnectionPin } from '../mcp/connection-manager'
import { appStem } from '../mcp/cua-desktop'
import type { McpCommandHost } from './mcp-command'

type Args = Record<string, unknown>
const OBSERVE = new Set(['Snapshot', 'Screenshot', 'WaitFor'])
const PASSIVE = new Set(['DisplayInventory', 'Wait', 'ControlStatus'])

export function computerForeground(tool: string, args: Args): boolean {
  return (
    args.foreground === true ||
    (tool === 'App' && ['launch', 'launch_executable', 'switch'].includes(String(args.mode))) ||
    (tool === 'Move' && !args.drag)
  )
}

export function launchTarget(args: Args): string {
  const raw = String((args.mode === 'launch_executable' ? args.executable : args.name) ?? '').trim()
  return raw.split(/[\\/]/).pop() || raw || '?'
}

export interface ComputerCallPlan {
  foregroundApproved: boolean
  expectApp?: string
}

// Grants are keyed by the approval reason text, so each reason names the target app to scope "allow for session" per app.
export async function confirmComputerCall(
  host: McpCommandHost,
  manager: McpConnectionManager,
  connection: McpConnectionPin | undefined,
  tool: string,
  args: Args,
  signal?: AbortSignal
): Promise<ComputerCallPlan> {
  signal?.throwIfAborted()
  const mode = await host.permissionMode()
  signal?.throwIfAborted()
  if (PASSIVE.has(tool)) return { foregroundApproved: false }
  if (mode === 'all' && host.computerUseRequested?.()) return { foregroundApproved: true }
  const reads = host.computerReadApps?.()
  // Grants key on the reason text, so the first name shown for an app (launch name or executable) is reused for later prompts.
  const names = host.computerAppNames?.()
  const shown = (name: string) => names?.get(appStem(name)) ?? name
  const readable = (name?: string) => !!name && !!reads?.has(appStem(name))
  const foreground = computerForeground(tool, args)
  const observe = OBSERVE.has(tool)
  let target: string
  let app: string | undefined
  let windowInfo = ''
  if (observe) {
    const observed = await manager.cuaObserveTarget(connection, tool, args, { signal })
    if (!observed) return { foregroundApproved: false }
    if (readable(observed.app)) return { foregroundApproved: false, expectApp: observed.app }
    target = observed.app ? shown(observed.app) : observed.label
    app = observed.app
  } else if (tool === 'App' && (String(args.mode).startsWith('launch') || args.mode === 'show')) {
    target = shown(launchTarget(args))
  } else {
    windowInfo = manager.cuaApproval(connection, tool, args) ?? ''
    app = (JSON.parse(windowInfo || '{}') as { app?: string }).app || undefined
    target = app ? shown(app) : '?'
  }
  signal?.throwIfAborted()
  if (app && names && !names.has(appStem(app))) names.set(appStem(app), target)

  const byModel = mode === 'all'
  const reason = byModel
    ? pick(
        `Agent 主动请求操作「${target}」（你没有在消息里用 @电脑）。选「本会话允许」后，本会话对它的电脑操作（含前台）不再询问。`,
        `Agent wants to operate "${target}" on its own (you did not use @computer). "Allow for session" covers all computer actions on it, including foreground.`
      )
    : observe
      ? pick(
          `Agent 想读取「${target}」的窗口内容，可能包含隐私信息。`,
          `Agent wants to read the contents of "${target}", which may include private information.`
        )
      : foreground
        ? pick(
            `Agent 请求在「${target}」上前台操作，可能打断你的鼠标或键盘输入。`,
            `Agent requests foreground control of "${target}", which may interrupt your mouse or keyboard input.`
          )
        : pick(
            `Agent 想在「${target}」上执行后台操作（点击、输入、滚动等）。`,
            `Agent wants to run background actions (click, type, scroll) in "${target}".`
          )
  const detail = `Cua Driver / ${tool}\n${windowInfo ? windowInfo + '\n' : ''}${JSON.stringify(args)}`
  if (detail.length > APPROVAL_DETAIL_MAX) {
    throw new CapabilityCommandError('mcp_call_too_long', `MCP 调用参数有 ${detail.length} 字，超过 ${APPROVAL_DETAIL_MAX} 字，无法完整展示给用户确认。请缩短参数后重试`)
  }
  const answer = await host.confirmDanger({
    tool: 'computer',
    ...(foreground && !byModel ? { kind: 'foreground' as const } : {}),
    detail,
    reasons: [reason],
    cwd: host.cwd(),
    owner: host.approvalOwner(),
    signal
  })
  signal?.throwIfAborted()
  if (answer?.decision !== 'allow') {
    throw new CapabilityCommandError(
      'mcp_call_denied',
      answer?.feedback ? `用户拒绝了这次电脑操作：${answer.feedback}。${DENIED_WITH_FEEDBACK_GUIDANCE}` : `没有得到用户确认，已拒绝这次电脑操作。${DENIED_ACTION_GUIDANCE}`
    )
  }
  // Approving an action on an app implies the agent may look at that app to check the result.
  if (app && (byModel || !observe)) reads?.add(appStem(app))
  return { foregroundApproved: foreground, ...(app && observe ? { expectApp: app } : {}) }
}
