import { lstatSync } from 'node:fs'
import { delimiter, join } from 'node:path'

const PWSH_TTL_MS = 60 * 1000
let pwshProbe

export function hasPwsh(env = process.env, { fresh = false, now = Date.now, ttlMs = PWSH_TTL_MS } = {}) {
  const searchPath = env.PATH ?? env.Path ?? ''
  const at = now()
  if (!fresh && pwshProbe?.searchPath === searchPath && at >= pwshProbe.at && at - pwshProbe.at < ttlMs) return pwshProbe.found
  const found = searchPath.split(delimiter).some((dir) => {
    try { return !!dir && !!lstatSync(join(dir, 'pwsh.exe')) } catch { return false }
  })
  pwshProbe = { searchPath, found, at }
  return found
}

const POWERSHELL = /(?<![\w-])(?:powershell|pwsh)(?:\.exe)?(?=\s|$)/gi
// 这些命令只把 pwsh 当搜索词或文字，不会执行它；其余位置（timeout、env、if、for 之后等）都可能真的启动 PowerShell
const TEXT_COMMANDS = new Set(['rg', 'grep', 'egrep', 'fgrep', 'ag', 'ack', 'findstr', 'echo', 'printf'])
const SHELL_LEADS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{', 'time'])
const PS_VARIABLE = /^\$(?:_(?![A-Za-z0-9_])|PSItem\b|PSVersionTable\b|PSScriptRoot\b|LASTEXITCODE\b|env:[A-Za-z_]|true\b|false\b|null\b|args\b|input\b|Matches\b|Error\b|host\b|[A-Za-z_][A-Za-z0-9_]*\s*=(?!=))/

function doubleQuotedScript(command, from) {
  for (let i = from; i < command.length; i++) {
    const ch = command[i]
    if (ch === "'" || ch === '\n' || ch === ';' || ch === '|' || ch === '&' || ch === '<') return null
    if (ch === '"') {
      for (let j = i + 1; j < command.length; j++) {
        if (command[j] === '\\') j++
        else if (command[j] === '"') return [i + 1, j]
      }
      return [i + 1, command.length]
    }
  }
  return null
}

function unquoted(command) {
  if (/<<-?\s*['"\\]?\w/.test(command)) return null
  let out = ''
  let quote = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      if (ch === '\\' && quote === '"') { i++; out += '  '; continue }
      if (ch === quote) quote = null
      out += ch === '\n' ? '\n' : ' '
    } else if (ch === '\\') { i++; out += '  ' }
    else if (ch === "'" || ch === '"') { quote = ch; out += ' ' }
    else if (ch === '#' && (i === 0 || /\s/.test(command[i - 1]))) { while (i < command.length && command[i] !== '\n') i++; out += '\n' }
    else out += ch
  }
  return out
}

function segmentProgram(text, end) {
  const words = text.slice(0, end).split(/[;&|(\n]/).pop().trim().split(/\s+/)
  const first = words.find((word) => !SHELL_LEADS.has(word) && !/^[A-Za-z_]\w*=/.test(word)) ?? ''
  return first.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase()
}

export function findPowerShellQuotingConflict(command) {
  if (typeof command !== 'string') return null
  const source = unquoted(command) ?? command
  for (const match of source.matchAll(POWERSHELL)) {
    if (TEXT_COMMANDS.has(segmentProgram(source, match.index))) continue
    const range = doubleQuotedScript(command, match.index + match[0].length)
    if (!range) continue
    const [start, end] = range
    for (let i = start; i < end; i++) {
      const ch = command[i]
      if (ch === '\\') { i++; continue }
      if (ch === '`') return '`'
      if (ch === '$') {
        const hit = PS_VARIABLE.exec(command.slice(i, end))
        if (hit) return hit[0].replace(/\s*=$/, '')
      }
    }
  }
  return null
}

export function powerShellConflictReason(token) {
  return `Not run: this command passes a double-quoted script from bash to PowerShell, and bash expands ${token === '`' ? 'the backtick (as command substitution)' : `\`${token}\` (as a bash variable)`} first, so PowerShell would not receive the original script. ` +
    'Wrap the -Command script in single quotes (write a single quote inside it as \'\\\'\'), or write the script to a .ps1 file and run it with -File; if it must stay in double quotes, escape PowerShell\'s $ and backtick as \\$ and \\`.'
}
