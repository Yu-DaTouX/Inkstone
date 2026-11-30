import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { pick } from '../../shared/ui-lang'
import { classifyMcpResult, mcpImageParts } from '../../shared/mcp'

const MAX_WAIT_MS = 12_000

type Probe = (name: string, args: Record<string, unknown>) => Promise<unknown>
export type WindowsMcpHandoff = (probe: Probe, signal?: AbortSignal) => Promise<void>

export class WindowsMcpHandoffError extends Error {
  constructor(readonly code: 'desktop_target_changed' | 'desktop_user_control', message: string) {
    super(message)
  }
}

function targetChanged(): never {
  throw new WindowsMcpHandoffError('desktop_target_changed', pick('未执行已批准的电脑操作：无法确认目标还与批准前一致。请重新观察桌面后再发起操作。', 'The approved desktop action did not run: its target could not be confirmed unchanged. Observe the desktop before requesting it again.'))
}

function present(value: unknown): boolean {
  return value !== null && value !== undefined
}

function parse(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return undefined }
}

function requiredPoints(values: unknown[]): number[][] {
  return values.map((value) => {
    const point = parse(value)
    if (!Array.isArray(point) || !Number.isInteger(point[0]) || !Number.isInteger(point[1])) return targetChanged()
    return [point[0], point[1]]
  })
}

function snapshotTarget(text: string, labels: readonly number[]): string {
  const active = /Focused Window:\s*\r?\n([\s\S]*?)\r?\n\s*Opened Windows:/.exec(text)?.[1]?.trim()
  const display = text.match(/^Visible Displays: .+$/m)?.[0]
  const desktop = /Active Desktop:\s*\r?\n([\s\S]*?)\r?\n\s*All Desktops:/.exec(text)?.[1]?.trim()
  const tree = text.split(/^UI Tree:\s*$/m)[1]?.trim()
  if (!active || !/\bHandle\b/.test(active) || !display || !desktop || !tree) return targetChanged()
  const rows = labels.map((label) => {
    const row = tree.split(/\r?\n/).filter((line) => line.includes(`[#${label}]`))
    if (row.length !== 1 || !/\]\s*\(-?\d+,\s*-?\d+\)/.test(row[0])) return targetChanged()
    return row[0]
  })
  return JSON.stringify([display, desktop, active, ...(labels.length ? rows : [tree])])
}

function desktopWaitError(): never {
  throw new WindowsMcpHandoffError('desktop_user_control', pick('未执行已批准的电脑操作：桌面仍由用户控制或暂不可用。', 'The approved desktop action did not run: the desktop is still under user control or unavailable.'))
}

async function controlState(probe: Probe) {
  const result = classifyMcpResult(await probe('ControlStatus', {}))
  const status = !result.toolError && parse(result.text)
  if (!status || typeof status !== 'object') return desktopWaitError()
  return status as { state?: unknown; enabled?: unknown; wait_seconds?: unknown }
}

async function waitForDesktop(probe: Probe, signal?: AbortSignal) {
  let status = await controlState(probe)
  const seconds = status.wait_seconds
  if (status.enabled === true && status.state === 'user' && typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 && seconds <= (MAX_WAIT_MS - 150) / 1000) {
    await delay(Math.ceil(seconds * 1000) + 150, undefined, { signal })
    status = await controlState(probe)
  }
  if (status.enabled !== true || status.state !== 'ready') return desktopWaitError()
}

export async function captureWindowsMcpHandoff(tool: string, args: Record<string, unknown>, probe: Probe, lastSnapshot?: string): Promise<WindowsMcpHandoff> {
  const batch = tool === 'MultiSelect' || tool === 'MultiEdit'
  const rawLabels = batch ? parse(args.labels) : present(args.label) ? [args.label] : []
  if (batch && present(args.labels) && !Array.isArray(rawLabels)) return targetChanged()
  const labels: number[] = Array.isArray(rawLabels) ? rawLabels.map((value) => {
    const label = tool === 'MultiEdit' && Array.isArray(value) ? value[0] : value
    return Number.isInteger(label) && label >= 0 ? label : targetChanged()
  }) : []
  const locs = batch ? parse(args.locs) : present(args.loc) ? [args.loc] : []
  if (batch && present(args.locs) && !Array.isArray(locs)) return targetChanged()
  if (labels.length && Array.isArray(locs) && locs.length) return targetChanged()
  const points = !labels.length && Array.isArray(locs) ? requiredPoints(locs) : []
  if (tool === 'Move' && (args.drag === true || args.drag === 'true')) points.push(...requiredPoints([args.from_loc]))
  if (!points.length && !labels.length && ['Click', 'Type', 'Move', 'MultiSelect', 'MultiEdit'].includes(tool)) return targetChanged()
  const explicitApp = tool === 'App' && ((args.mode === 'launch_executable' && typeof args.executable === 'string') || (typeof args.name === 'string' && !!args.name.trim()))
  const regions = points.length ? [[
    Math.min(...points.map(([x]) => x)) - 8, Math.min(...points.map(([, y]) => y)) - 8,
    Math.max(...points.map(([x]) => x)) + 9, Math.max(...points.map(([, y]) => y)) + 9
  ]] : []
  const fingerprint = async (run: Probe, observed?: string): Promise<string> => {
    const hash = createHash('sha256')
    for (const region of regions) {
      const raw = await run('Screenshot', { use_annotation: false, region })
      const { toolError, text } = classifyMcpResult(raw)
      const image = mcpImageParts(raw)[0]
      const display = text.match(/^Visible Displays: .+$/m)?.[0]
      const desktop = /Active Desktop:\s*\r?\n([\s\S]*?)\r?\n\s*All Desktops:/.exec(text)?.[1]?.trim()
      if (toolError || !image?.data || !display || !desktop) return targetChanged()
      hash.update(JSON.stringify([display, desktop, image.data]))
    }
    if (labels.length || (!regions.length && !explicitApp)) {
      const view = observed ?? classifyMcpResult(await run('Snapshot', { use_vision: false })).text
      hash.update(snapshotTarget(view, labels))
    }
    if (tool === 'Shortcut') {
      const focus = classifyMcpResult(await run('WaitFor', { condition: 'focused_element', timeout: 0.2 }))
      const name = /: focused element matched (.+)\.\s*$/.exec(focus.text)?.[1]
      if (focus.toolError || !name || name === "''" || name === '""') return targetChanged()
      hash.update(name)
    }
    return hash.digest('hex')
  }
  if (labels.length && !lastSnapshot) return targetChanged()
  const before = await fingerprint(probe, labels.length ? lastSnapshot : undefined)
  return async (run, signal) => {
    await waitForDesktop(run, signal)
    if (await fingerprint(run) !== before) return targetChanged()
  }
}
