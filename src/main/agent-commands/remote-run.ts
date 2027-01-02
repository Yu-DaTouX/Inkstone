import { APPROVAL_DETAIL_MAX } from '../../shared/approval'
import { pick } from '../../shared/ui-lang'
import { CapabilityCommandError } from '../capability-server'
import { inspectLinuxHost, outputTail, runLinuxOperation } from '../linux-host'
import { wrapExternalMcpText } from '../mcp/tool-service'
import { absoluteProjectRoot } from '../remote-project'
import { runProjectSsh } from '../remote-project-ssh'
import { remoteTargets } from '../remote-targets'
import type { RemoteCommandHost } from './remote-command'

const MAX_TARGETS = 32
const OUTPUT_CHARS = 48_000
type Target = Awaited<ReturnType<typeof remoteTargets>>[number]
type Result = {
  target: string
  status: 'ok' | 'failed' | 'skipped'
  exitCode: number | null
  timedOut: boolean
  error: string | null
  output: string
  omitted: number
}

function integer(value: unknown, fallback: number, max: number, name: string) {
  if (value === undefined) return fallback
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > max) throw new Error(`Expected ${name} between 1 and ${max}`)
  return n
}

// Match literal segments in order, without regex backtracking on repeated wildcards.
function matches(alias: string, pattern: string) {
  const [first, ...parts] = pattern.split('*')
  if (!parts.length) return alias === first
  const last = parts.pop()!
  if (!alias.startsWith(first) || !alias.endsWith(last)) return false
  let offset = first.length
  for (const part of parts) {
    const index = alias.indexOf(part, offset)
    if (index < 0) return false
    offset = index + part.length
  }
  return offset <= alias.length - last.length
}

function selectTargets(all: Target[], input: unknown) {
  if (typeof input !== 'string' || input.length > 8192) throw new Error('Expected comma-separated remote targets')
  const selected = new Map<string, Target>()
  const errors = new Set<string>()
  for (const pattern of input.split(',').map(s => s.trim())) {
    const found = pattern ? all.filter(t => matches(t.alias, pattern)) : []
    if (!found.length) errors.add(`Unmatched: ${pattern || '(empty target)'}`)
    for (const t of found) {
      if (!t.linuxHost && !t.online) errors.add(`Offline: ${t.alias}`)
      if (selected.has(t.alias) && selected.get(t.alias) !== t) errors.add(`Ambiguous: ${t.alias}`)
      selected.set(t.alias, t)
    }
  }
  if (errors.size) throw new CapabilityCommandError('remote_target_unavailable', [...errors].join('; '))
  if (selected.size > MAX_TARGETS) throw new Error(`At most ${MAX_TARGETS} remote targets per batch`)
  return [...selected.values()]
}

export async function runRemoteBatch(host: RemoteCommandHost, params: Record<string, unknown>, signal?: AbortSignal) {
  const session = host.session().sessionId
  const owner = { ...host.approvalOwner() }
  const cwd = host.cwd()
  const { command, canary = false } = params
  if (typeof command !== 'string' || !command.trim() || /[\0\u202a-\u202e\u2066-\u2069]/.test(command)) throw new Error('Expected a remote shell command')
  if (typeof canary !== 'boolean') throw new Error('Expected boolean canary')
  const timeout = integer(params.timeout, 120, 900, 'timeout')
  const parallel = integer(params.parallel, 5, 10, 'parallel')
  const targets = selectTargets(await remoteTargets(), params.targets)
  const windows = targets.find(t => !t.linuxHost)
  if (windows && targets.some(t => t.linuxHost)) throw new Error('Use separate batches for Windows and Linux working directories')
  if (typeof params.cwd !== 'string' && (windows || params.cwd !== undefined)) throw new Error(`Expected absolute --cwd for ${windows?.alias ?? targets[0].alias}`)
  const directory = typeof params.cwd === 'string' ? absoluteProjectRoot(params.cwd, !!windows) : '~'
  const check = async (expected: Target[]) => {
    const all = await remoteTargets()
    const now = host.approvalOwner()
    signal?.throwIfAborted()
    if (!session || session !== host.session().sessionId || cwd !== host.cwd() || now.instanceId !== owner.instanceId || now.generation !== owner.generation) {
      throw new CapabilityCommandError('remote_changed', 'Session or approval owner changed')
    }
    for (const t of expected) {
      const found = all.filter(entry => entry.alias === t.alias)
      const current = found[0]
      if (found.length !== 1 || current.id !== t.id || current.linuxHost !== t.linuxHost || current.computer !== t.computer || current.nickname !== t.nickname || (!current.linuxHost && !current.online)) {
        throw new CapabilityCommandError('remote_changed', `Remote target changed: ${t.alias}`)
      }
    }
  }
  const detail = JSON.stringify({ command, cwd: directory, timeout, parallel, canary,
    targets: targets.map(({ alias, computer, nickname }) => ({ alias, computer, nickname })) }, null, 2)
  if (detail.length > APPROVAL_DETAIL_MAX) throw new CapabilityCommandError('remote_too_long', 'Remote batch too large for approval')
  await check(targets)
  const answer = await host.confirmDanger({ tool: 'remote.run', owner, cwd, detail, signal, sessionGrant: false,
    reasons: [pick(`在 ${targets.length} 台远程电脑上运行命令，请核对完整名单和命令。`, `Run on ${targets.length} remote computers. Check all targets and the command.`)] })
  if (answer?.decision !== 'allow') throw new CapabilityCommandError('remote_denied', 'Remote operation denied. Do not retry or substitute another tool.')
  await check(targets)

  const limit = Math.floor(OUTPUT_CHARS / targets.length)
  const results: Result[] = targets.map(t => ({ target: t.alias, status: 'skipped', exitCode: null, timedOut: false, error: 'Canary failed', output: '', omitted: 0 }))
  const run = async (i: number) => {
    const t = targets[i]
    const row = results[i]
    const recheck = () => check([t])
    try {
      await recheck()
      let result
      if (t.linuxHost) {
        const info = await inspectLinuxHost(t.linuxHost, directory, signal, recheck)
        if (!info.root || !info.bash) throw new Error('Remote directory or Bash unavailable')
        const root = absoluteProjectRoot(info.root, false)
        await recheck()
        result = await runLinuxOperation(t.linuxHost, root, { tool: 'bash', command, timeout }, signal, recheck)
      } else {
        result = await runProjectSsh({ alias: t.alias, id: t.id, root: directory, revision: '' }, { tool: 'powershell', command, timeout }, signal, recheck)
      }
      const tail = outputTail(result.output ?? '', undefined, limit)
      row.output = wrapExternalMcpText(tail.output, t.alias, 'run')
      row.omitted = (result.omitted ?? 0) + (tail.omitted ?? 0)
      row.exitCode = result.exitCode ?? null
      row.timedOut = !!result.timedOut
      row.error = row.timedOut ? 'Timed out' : row.exitCode === 0 ? null : `Exit code: ${row.exitCode}`
      row.status = row.error ? 'failed' : 'ok'
    } catch (error) {
      row.status = 'failed'
      row.timedOut = error instanceof Error && 'timedOut' in error && error.timedOut === true
      const tail = outputTail(error instanceof Error ? error.message : String(error), undefined, Math.min(limit, 1000))
      row.omitted = tail.omitted ?? 0
      row.error = `Check remote state before retrying. ${wrapExternalMcpText(tail.output, t.alias, 'run')}`
    }
  }
  let next = 0
  if (canary) await run(next++)
  if (!canary || results[0].status === 'ok') {
    await Promise.all(Array.from({ length: Math.min(parallel, targets.length - next) }, async () => {
      while (!signal?.aborted && next < targets.length) await run(next++)
    }))
  }
  signal?.throwIfAborted()
  // In a bound session read() is remote and cannot open the controller's resultFile.
  return { data: { results }, summary: { results } }
}
