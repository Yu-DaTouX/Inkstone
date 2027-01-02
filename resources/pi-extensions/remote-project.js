import { createHash } from 'node:crypto'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { callHostTool, toolText } from './host-tool-call.js'

const READY_TIMEOUT_MS = 5000
const READY_RETRY_TIMEOUT_MS = 10000
const READY_RETRY_DELAY_MS = 1000

function external(scope, text) {
  // Linux 主机的别名本身就带 ssh:
  return `<external-content source="ssh:${scope.alias.replace(/^ssh:/, '')}">\n${text.replace(/<(\/?)external-content/gi, '&lt;$1external-content')}\n</external-content>`
}

function imageType(bytes) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (bytes.subarray(0, 3).toString() === 'GIF') return 'image/gif'
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
}

// No shell syntax, redirections, expansions or extra commands may run on the
// controller just because the first words look like a local CLI invocation.
export function controllerCommand(command) {
  // PowerShell may pass arguments through yan.cmd. Exclude cmd metacharacters
  // even inside quotes; never accept file flags or quote/escape concatenation.
  if (command.startsWith('yan remote run ')) {
    return /^yan remote run(?: +--canary| +--(?:timeout|parallel) +[0-9]+| +--(?:targets|command|cwd) +(?:(?!--)[\p{L}\p{N}_.:/=-]+|"(?!--)[\p{L}\p{N}_.:@/*,;= +?-]+"|'(?!--)[\p{L}\p{N}_.:@/*,;=$ +?-]+'))+$/u.test(command)
  }
  return /^yan remote (?:--help|ssh|desktop|transfer)(?: +[\p{L}\p{N}_.:@/\\=-]+| +"[\p{L}\p{N}_.:@/\\= -]+"| +'[\p{L}\p{N}_.:@/\\= -]+')*$/u.test(command)
}

async function remoteFile(core, name, scope, run, args) {
  const [id, input, signal, update, ctx] = args
  const path = input.path
  let bytes
  const operations = {
    access: async () => {},
    mkdir: async () => {},
    readFile: async () => bytes,
    detectImageMimeType: async () => imageType(bytes),
    writeFile: async (_file, content) => {
      const expected = bytes && createHash('sha256').update(bytes).digest('hex')
      await run({ tool: name, path, content, expected })
    }
  }
  if (name !== 'write') {
    const result = await run({ tool: 'read', path })
    if (typeof result.base64 !== 'string') throw new Error('Missing remote file data')
    bytes = Buffer.from(result.base64, 'base64')
    if (name === 'edit' && (bytes.includes(0) || !Buffer.from(bytes.toString()).equals(bytes))) throw new Error('Edit requires a UTF-8 text file')
  }
  const cwd = ctx.cwd
  if (name === 'read') {
    // pi probes the input path locally for Unicode alternatives before calling
    // operations. Use a synthetic name; never probe a remote UNC or drive path.
    const result = await core.createReadToolDefinition(cwd, { operations }).execute(id, { ...input, path: '.inkstone-remote-read' }, signal, update, ctx)
    for (const part of result.content) if (part.type === 'text') part.text = external(scope, part.text)
    return result
  }
  const factory = name === 'write' ? core.createWriteToolDefinition : core.createEditToolDefinition
  return factory(cwd, { operations }).execute(id, input, signal, update, ctx)
}

// Startup must not depend on a busy main process. Until the host records this
// handshake it refuses to send in a bound session, and every tool call still
// asks for the route first, so a late handshake never falls back to local.
export async function announceReady(call, instance, { timeoutMs = READY_TIMEOUT_MS, retryTimeoutMs = READY_RETRY_TIMEOUT_MS, retryDelayMs = READY_RETRY_DELAY_MS } = {}) {
  const lag = monitorEventLoopDelay({ resolution: 20 })
  lag.enable()
  const startedAt = Date.now()
  let attempt = 0
  const once = async (limit) => {
    attempt += 1
    const timing = { attempt, startedAt, sentAt: Date.now(), piLagMs: Math.round(lag.max / 1e6) }
    const result = await call({ command: 'remote.project', params: { action: 'ready', instance, timing }, toolCallId: 'project-ready', signal: AbortSignal.timeout(limit) })
    if (!result.ok && !result.timedOut) throw new Error(result.error || 'Remote project unavailable. No local fallback.')
    return result.ok
  }
  const retry = async () => {
    do await new Promise((resolve) => { setTimeout(resolve, retryDelayMs).unref() })
    while (!await once(retryTimeoutMs))
  }
  let done = true
  try {
    done = await once(timeoutMs)
  } finally {
    if (done) lag.disable()
  }
  // Other failures mean the host is gone or runs another instance: stay not ready.
  return { ready: done, settled: done ? Promise.resolve(true) : retry().then(() => true, () => false).finally(() => lag.disable()) }
}

export async function registerProjectTools(pi, core, shell, instance, call = callHostTool) {
  const request = async (params, ctx, toolCallId, signal) => {
    const sessionId = ctx?.sessionManager?.getSessionId()
    if (!sessionId) throw new Error('Missing project session')
    const result = await call({ command: 'remote.project', params: { ...params, sessionId }, cwd: ctx?.cwd, toolCallId, signal })
    if (!result.ok) throw new Error(result.error || 'Remote project unavailable. No local fallback.')
    return result
  }
  const scopeOf = async (ctx, id, signal) => {
    const { summary } = await request({ action: 'scope' }, ctx, id, signal)
    if (summary?.route !== 'local' && !(summary?.route === 'remote' && summary.revision)) throw new Error('Unknown project route. No local fallback.')
    return summary
  }
  const cwd = process.cwd()
  const tools = [core.createReadToolDefinition(cwd), core.createWriteToolDefinition(cwd), core.createEditToolDefinition(cwd), shell]
  for (const tool of tools) {
    const name = tool.name
    pi.registerTool({
      ...tool,
      async execute(...args) {
        const [id, input, signal, , ctx] = args
        const scope = await scopeOf(ctx, id, signal)
        if (scope.route === 'local') return tool.execute(...args)
        const run = async operation => {
          const { data } = await request({ ...operation, action: 'execute', revision: scope.revision }, ctx, id, signal)
          if (!data || data.truncated) throw new Error('Missing remote result. Check state before retrying.')
          return data
        }
        if (name === 'bash' || name === 'powershell') {
          if (controllerCommand(input.command)) return tool.execute(...args)
          if (/^\s*yan\b/i.test(input.command)) throw new Error('Use one standalone yan remote command without shell syntax.')
          const data = await run({ tool: name, command: input.command, timeout: input.timeout })
          const failed = data.exitCode !== 0
          const notes = [
            data.omitted && `Only the end of the output is shown (${data.omitted} earlier bytes omitted). Redirect to a remote file to keep all of it.`,
            data.timedOut && 'Timed out. The command was stopped on the remote host.',
            failed && `Exit code: ${data.exitCode}`
          ].filter(Boolean)
          return toolText([external(scope, data.output || '(no output)'), ...notes].join('\n'), { exitCode: data.exitCode }, failed || !!data.timedOut)
        }
        return remoteFile(core, name, scope, run, args)
      }
    })
  }
  pi.on('before_agent_start', async (event, ctx) => {
    const scope = await scopeOf(ctx, 'project-scope', AbortSignal.timeout(5000))
    ctx.ui?.setStatus?.('inkstone_remote_project', scope.route === 'remote' ? `@${scope.alias} ${scope.root}`.trim() : undefined)
    const sections = event?.systemPromptOptions?.sections
    const text = scope.route !== 'remote' ? '' : [
      `Bound remote project @${scope.alias}: ${JSON.stringify(scope.root).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')}.`,
      scope.root ? 'Use read, edit, write and the shell directly with relative paths. They already run there. Do not nest ssh.' : 'No project directory yet. Ask the user for @alias followed by an absolute directory before using project tools.',
      shell.name === 'powershell' && scope.alias.startsWith('ssh:') && 'This host is Linux: the powershell tool runs Bash there, so write Bash.',
      'Never use local tools, terminals or subagents as a fallback. Only standalone yan remote commands run on the controller. Only the user can switch back with @local.'
    ].filter(Boolean).join(' ')
    if (sections) {
      if (text) sections.inkstone_remote_project = text
      else delete sections.inkstone_remote_project
    } else if (text) return { systemPrompt: `${event.systemPrompt ?? ''}\n\n${text}` }
  })
  await announceReady(call, instance)
}
