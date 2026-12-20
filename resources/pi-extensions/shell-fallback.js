import { spawn } from 'node:child_process'
import { loadPiCore } from './pi-core.js'
import { registerProjectTools } from './remote-project.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileTransportOperations } from './shell-transport.js'
import { autoBackgroundOperations, backgroundSeconds, createHostChannel } from './shell-background.js'
import { createPythonEnvFixer } from './windows-python.js'
import { findMsysSwitchConversion, msysSwitchReason } from './windows-msys.js'
import { findLegacyPowerShell, findPowerShellInBash, hasPwsh, legacyPowerShellReason, findPowerShellQuotingConflict, powerShellConflictReason, powerShellInBashReason } from './windows-powershell.js'

const UTF8_CONSOLE ='chcp.com 65001 >/dev/null 2>&1'

const UTF8_CONSOLE_WHITELIST = new Set(('git rg grep egrep fgrep sed awk gawk cat head tail ls find wc sort uniq cut tr diff cmp comm paste join ' +
  'echo printf cd pwd mkdir rmdir rm cp mv touch ln chmod stat du df file basename dirname realpath readlink cygpath tee ' +
  'date sleep true false test [ jq tar gzip gunzip unzip sha1sum sha256sum md5sum base64 od xxd nl column which type export set gh curl ' +
  'unset pushd popd local return exit read shopt wait kill alias yan node python python3').split(' '))

const PIPEFAIL = 'set -o pipefail'

const DRAINING_SINKS = new Set(['tail', 'tee', 'cat'])

const STATUS_PRODUCERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'diff', 'cmp', 'test', '['])

const COMPOUND_WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'select', 'function', '{', '}'])

const WRAPPER_ARGS = {
  timeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  env: new Set(['-u', '--unset', '-C', '--chdir']),
  xargs: new Set(['-I', '-n', '-P', '-d', '-L', '-s', '-E', '-a']),
  nohup: new Set(),
  time: new Set(),
  command: new Set(),
  nice: new Set(['-n'])
}

function scriptStatements(script) {
  const statements = []
  let stages = []
  let current = ''
  let quote = ''
  let atWordStart = true
  const endStage = () => {
    stages.push(current.trim())
    current = ''
  }
  const endStatement = () => {
    endStage()
    const kept = stages.filter(Boolean)
    if (kept.length) statements.push(kept)
    stages = []
  }
  for (let i = 0; i < script.length; i++) {
    const c = script[i]
    if (quote === "'") {
      current += c
      if (c === "'") quote = ''
      atWordStart = false
      continue
    }
    if (c === '\\') {
      current += c + (script[i + 1] ?? '')
      i++
      atWordStart = false
      continue
    }
    if (c === '`') return null
    if (c === '$' && script[i + 1] === '(') return null
    if (quote === '"') {
      current += c
      if (c === '"') quote = ''
      atWordStart = false
      continue
    }
    if (c === '#' && atWordStart) {
      while (i < script.length && script[i] !== '\n') i++
      i--
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      current += c
      atWordStart = false
      continue
    }
    if (c === '(' || c === ')') return null
    if (c === '<' && script[i + 1] === '<') return null
    if (c === '&' && (script[i - 1] === '>' || script[i - 1] === '<' || script[i + 1] === '>')) {
      current += c
      atWordStart = false
      continue
    }
    if (c === '|' && script[i + 1] !== '|') {
      endStage()
      if (script[i + 1] === '&') i++
      atWordStart = true
      continue
    }
    if (c === '|' || c === '&' || c === ';' || c === '\n') {
      if ((c === '|' || c === '&') && script[i + 1] === c) i++
      endStatement()
      atWordStart = true
      continue
    }
    if (c === ' ' || c === '\t') {
      current += c
      atWordStart = true
      continue
    }
    current += c
    atWordStart = false
  }
  if (quote) return null
  endStatement()
  return statements
}

function simpleCommands(script) {
  return scriptStatements(script)?.flat() ?? null
}

function wrappedPrograms(command) {
  const words = command.split(/\s+/).filter(Boolean)
  let i = 0
  for (;;) {
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++
    const wrapper = WRAPPER_ARGS[words[i]]
    if (!wrapper) break
    const name = words[i++]
    while (i < words.length && words[i].startsWith('-')) i += wrapper.has(words[i]) ? 2 : 1
    if (name === 'timeout') i++
  }
  const program = words[i]
  const programs = [program]
  if (program === 'find') {
    for (let j = i + 1; j < words.length; j++) {
      if (words[j] === '-exec' || words[j] === '-execdir' || words[j] === '-ok' || words[j] === '-okdir') {
        programs.push(words[j + 1])
        break
      }
    }
  }
  return programs
}

export function needsUtf8Console(command) {
  const script = typeof command === 'string' ? command : ''
  const commands = simpleCommands(script)
  if (commands === null) return true
  for (const simple of commands) {
    for (const program of wrappedPrograms(simple)) {
      if (program === undefined) continue
      if (!UTF8_CONSOLE_WHITELIST.has(program)) return true
    }
  }
  return false
}

function firstWord(stage) {
  return stage.split(/\s+/).find((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))
}

function reportsStatusThroughExitCode(stage) {
  const program = wrappedPrograms(stage)[0]
  if (STATUS_PRODUCERS.has(program)) return true
  return program === 'git' && /\s(grep|--exit-code|--quiet)\b/.test(stage)
}

export function needsPipefail(command) {
  const statements = scriptStatements(typeof command === 'string' ? command : '')
  if (!statements) return false
  let piped = false
  for (const stages of statements) {
    if (stages.some((stage) => COMPOUND_WORDS.has(firstWord(stage)))) return false
    if (stages.length < 2) continue
    if (reportsStatusThroughExitCode(stages[0])) return false
    if (!stages.slice(1).every((stage) => DRAINING_SINKS.has(wrappedPrograms(stage)[0]))) return false
    piped = true
  }
  return piped
}

export function withPipefail(preamble) {
  return async function pipefailPreamble(command) {
    const base = typeof preamble === 'function' ? await preamble(command) : preamble
    return [needsPipefail(command) ? PIPEFAIL : '', base].filter(Boolean).join('; ')
  }
}

function defaultQueryUtf8CodePage() {
  return new Promise((resolve) => {
    try {
      const child = spawn('chcp.com', [], { windowsHide: true })
      let out = ''
      child.stdout?.on('data', (chunk) => { out += chunk.toString() })
      child.on('error', () => resolve(false))
      child.on('close', () => resolve(/65001/.test(out)))
    } catch {
      resolve(false)
    }
  })
}

export function createUtf8ConsolePreamble({ queryUtf8CodePage = defaultQueryUtf8CodePage, env = process.env } = {}) {
  let cachedUtf8CodePage
  let pendingQuery
  function isUtf8CodePage() {
    if (cachedUtf8CodePage !== undefined) return Promise.resolve(cachedUtf8CodePage)
    if (!pendingQuery) {
      pendingQuery = Promise.resolve().then(queryUtf8CodePage).catch(() => false).then((result) => {
        cachedUtf8CodePage = !!result
        return cachedUtf8CodePage
      })
    }
    return pendingQuery
  }
  return async function utf8ConsolePreamble(command) {
    if (env.YAN_BASH_UTF8_CONSOLE === 'always') return UTF8_CONSOLE
    if (await isUtf8CodePage()) return ''
    return needsUtf8Console(command) ? UTF8_CONSOLE : ''
  }
}

const utf8ConsolePreamble = createUtf8ConsolePreamble()

function toolName(entry) {
  if (typeof entry === 'string') return entry
  if (entry && typeof entry === 'object' && typeof entry.name === 'string') return entry.name
  return ''
}

const COMMAND_DESCRIPTION = 'Short step title in the same language as your progress updates (shown instead of the raw command), e.g. "Run tests".'

export function withDescriptionParameter(parameters) {
  const plain = JSON.parse(JSON.stringify(parameters ?? { type: 'object', properties: {} }))
  return {
    ...plain,
    properties: { ...(plain.properties ?? {}), description: { type: 'string', description: COMMAND_DESCRIPTION } }
  }
}

export function registerBashFileTransport(pi, core, { fixEnv = createPythonEnvFixer({ shimDir: join(tmpdir(), 'yan-python-shim') }) } = {}) {
  const spawnHook = (context) => ({ ...context, env: fixEnv(context.env) })
  const bashTool = (cwd) => {
    const settings = core.SettingsManager.create(cwd)
    const shellPath = settings.getShellPath()
    return core.createBashToolDefinition(cwd, {
      shellPath,
      commandPrefix: settings.getShellCommandPrefix(),
      spawnHook,
      operations: autoBackgroundOperations(
        fileTransportOperations(core.createLocalBashOperations({ shellPath }), { preamble: withPipefail(utf8ConsolePreamble) }),
        { seconds: backgroundSeconds(), notify: (text) => pi.sendUserMessage(text, { deliverAs: 'steer' }), host: createHostChannel() }
      )
    })
  }
  const template = core.createBashToolDefinition(process.cwd())
  pi.registerTool({
    ...template,
    parameters: withDescriptionParameter(template.parameters),
    execute: (toolCallId, params, signal, onUpdate, ctx) => {
      const { description: _description, ...rest } = params ?? {}
      return bashTool(ctx?.cwd ?? process.cwd()).execute(toolCallId, rest, signal, onUpdate, ctx)
    }
  })
}

export function registerPowerShellEnvFix(pi, core, { fixEnv = createPythonEnvFixer({}) } = {}) {
  const spawnHook = (context) => ({ ...context, env: fixEnv(context.env) })
  const template = core.createPowerShellToolDefinition(process.cwd())
  pi.registerTool({
    ...template,
    execute: (toolCallId, params, signal, onUpdate, ctx) =>
      core.createPowerShellToolDefinition(ctx?.cwd ?? process.cwd(), { spawnHook }).execute(toolCallId, params, signal, onUpdate, ctx)
  })
}

export default async function shellFallback(pi) {
  const powershell = process.env.YAN_SHELL === 'powershell'
  const instance = !['subagent', 'fork'].includes(process.env.YAN_RUNNER_KIND) && process.env.YAN_REMOTE_PROJECTS
  if (instance) {
    const core = await loadPiCore()
    let shell
    const capture = { registerTool: tool => { shell = tool }, sendUserMessage: (...args) => pi.sendUserMessage(...args) }
    if (powershell) registerPowerShellEnvFix(capture, core)
    else if (process.platform === 'win32') registerBashFileTransport(capture, core)
    else shell = core.createBashToolDefinition(process.cwd())
    await registerProjectTools(pi, core, shell, instance)
  }
  if (powershell) {
    pi.on('before_agent_start', () => {
      try {
        const names = (pi.getActiveTools?.() ?? []).map(toolName).filter(Boolean)
        if (names.includes('powershell') && !names.includes('bash')) return
        const next = names.filter((name) => name !== 'bash')
        if (!next.includes('powershell')) next.push('powershell')
        pi.setActiveTools?.(next)
      } catch {
      }
    })
    if (!instance && typeof pi.registerTool === 'function') {
      try {
        registerPowerShellEnvFix(pi, await loadPiCore())
      } catch {
      }
    }
    return
  }
  if (process.platform !== 'win32') return
  if (!instance) {
    try {
      registerBashFileTransport(pi, await loadPiCore())
    } catch {
    }
  }
  pi.on('tool_call', (event) => {
    if (event?.toolName !== 'bash') return undefined
    const command = event.input?.command
    const token = findPowerShellQuotingConflict(command)
    if (token) return { block: true, reason: powerShellConflictReason(token) }
    const cmdlet = findPowerShellInBash(command)
    if (cmdlet) return { block: true, reason: powerShellInBashReason(cmdlet, hasPwsh() ? 'pwsh' : 'powershell') }
    const converted = findMsysSwitchConversion(command)
    if (converted) return { block: true, reason: msysSwitchReason(converted) }
    return findLegacyPowerShell(command) && hasPwsh() && hasPwsh(process.env, { fresh: true }) ? { block: true, reason: legacyPowerShellReason() } : undefined
  })
}
