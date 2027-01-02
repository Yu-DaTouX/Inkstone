import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, posix } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { isHostAutomatedMessage } from './host-message.js'
import { posixHeredocs, posixSegments, posixSubstitutions, posixWords } from './shell-syntax.js'
import { BLOCKED_ACTION_GUIDANCE, PENDING_MAX, REVIEW_STREAK_LIMIT, REVIEW_STOP_NOTE, UNREVIEWED_REPEAT_LIMIT, parentUserMessages, reviewDeniedReason, reviewFailedReason, reviewPrompt, reviewTranscript, runReview, unreviewedRepeatReason } from './danger-review.js'

const CONFIRM_TIMEOUT_MS = 35 * 60 * 1000
const PREFS_TIMEOUT_MS = 5000
const APPROVAL_DETAIL_MAX = 20000
const CHANGE_PREVIEW_MAX = 12000
const MAX_SHELL_DEPTH = 6
const SHELL_TOO_DEEP = '命令嵌套层数过多，砚无法检查最内层的操作'
const FILE_TOOLS = new Set(['write', 'edit', 'multi_edit', 'apply_patch'])
const CHANGED_AFTER_APPROVAL = 'Not run: the operation changed while it was waiting for approval. Start it again.'
const CHANGE_CLIPPED = (rest) => `…（其余 ${rest} 字未显示，以哈希为准）`
const CHANGE_DIGEST = (length, digest) => `变更共 ${length} 字，SHA-256 ${digest}`

export function isBroadTarget(raw) {
  let target = String(raw ?? '').trim().replace(/^["']+|["']+$/g, '')
  if (!target) return false
  target = msysDrivePath(target.replace(/\\/g, '/').toLowerCase())
  if (['/', '/*', '~', '~/', '~/*', '.', './', './*', '*', '*.*', '..', '../', '../*'].includes(target)) return true
  if (/^(\$home|\$\{home\}|%userprofile%|%homepath%|\$env:userprofile)\/?$/.test(target)) return true
  if (target.split('/').includes('..')) return true
  if (/^([a-z]:)?\//.test(target)) {
    const segments = target.replace(/^[a-z]:/, '').split('/').filter(Boolean)
    return segments.length <= 2
  }
  return false
}

function heredocDelimiter(text, at) {
  const match = /^<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/.exec(text.slice(at))
  return match ? { tag: match[2], length: match[0].length, quoted: match[1] !== '' } : null
}

function endsWindowsPath(current, next) {
  if (!/[;&|]/.test(next ?? '')) return false
  const word = (/\S*$/.exec(current)?.[0] ?? '').replace(/^["']/, '')
  return /^[a-z]:/i.test(word) || word.includes('\\')
}

function dialectOf(head) {
  if (head === 'powershell' || head === 'pwsh') return 'powershell'
  return head === 'cmd' ? 'cmd' : 'posix'
}

function toolDialect(toolName) {
  return String(toolName ?? '') === 'powershell' ? 'powershell' : 'posix'
}

// bash 先按语法树切；读不通（引号没配对、PowerShell 与 cmd）才逐字扫描，宁可多看不可漏看
export function splitSegments(command, dialect = 'posix') {
  const text = String(command ?? '')
  const escapes = dialect === 'posix'
  const parsed = escapes ? posixSegments(text) : null
  if (parsed) return parsed
  const parts = []
  let current = ''
  let quote = null
  let heredoc = null
  const flush = (sep) => { parts.push({ text: current, sep }); current = '' }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      current += ch
      if (escapes && ch === '\\' && quote === '"' && i + 1 < text.length) current += text[++i]
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '\n' && heredoc) {
      const end = text.slice(i + 1).split('\n').findIndex((line) => line.trim() === heredoc)
      const lines = text.slice(i + 1).split('\n')
      const bodyLines = end < 0 ? lines : lines.slice(0, end + 1)
      const body = bodyLines.join('\n')
      current += `\n${body}`
      i += body.length + 1
      heredoc = null
      flush('\n')
      continue
    }
    if (escapes && ch === '\\' && i + 1 < text.length && !endsWindowsPath(current, text[i + 1])) { current += ch + text[++i]; continue }
    if (ch === "'" || ch === '"') { quote = ch; current += ch; continue }
    if (ch === '$' && text[i + 1] === '(') {
      const end = closingParen(text, i + 1)
      if (end > 0) { current += text.slice(i, end + 1); i = end; continue }
    }
    if (ch === '<' && text[i + 1] === '<') {
      const found = heredocDelimiter(text, i)
      if (found) { heredoc = found.tag; current += text.slice(i, i + found.length); i += found.length - 1; continue }
    }
    const two = text.slice(i, i + 2)
    if (two === '&&' || two === '||') { flush(two); i++; continue }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n') { flush(ch); continue }
    current += ch
  }
  flush('')
  return parts
}

function closingParen(text, open) {
  let depth = 0
  let quote = null
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') depth += 1
    else if (ch === ')' && --depth === 0) return i
  }
  return -1
}

function substitutions(text) {
  const parsed = posixSubstitutions(text)
  if (parsed) return parsed
  const found = []
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === "'" && quote !== '"') { quote = quote ? null : "'"; continue }
    if (quote === "'") continue
    if (ch === '"') { quote = quote ? null : '"'; continue }
    if (ch === '\\') { i += 1; continue }
    if (text.startsWith('$((', i)) {
      const end = closingParen(text, i + 1)
      if (end > 0 && text[end - 1] === ')') { found.push(...substitutions(text.slice(i + 3, end - 1))); i = end; continue }
    }
    if ((ch === '$' || (!quote && (ch === '<' || ch === '>'))) && text[i + 1] === '(') {
      const end = closingParen(text, i + 1)
      if (end > 0) { found.push(text.slice(i + 2, end)); i = end }
    } else if (ch === '`') {
      const end = text.indexOf('`', i + 1)
      if (end > 0) { found.push(text.slice(i + 1, end)); i = end }
    }
  }
  return found
}

const SEGMENT_TOKEN = /"[^"]*"|'[^']*'|\S+/g

const ASSIGNMENT_WORD = /^\w+(?:\[[^\]]*\])?\+?=/

// 引号、$(…)、数组赋值里的空格不分词；引号没配对时退回逐段匹配，宁可多看不可漏看
function wordSpans(text, escapes = false) {
  const parsed = escapes ? posixWords(text) : null
  if (parsed) return parsed
  const out = []
  let start = -1
  let quote = null
  const group = (i) => { const end = substitutionEnd(text, i); return end > i + 1 && (text[i] === '`' || text[end - 1] === ')') ? end - 1 : i }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (escapes && quote === '"' && ch === '\\') i += 1
      else if (escapes && quote === '"' && ch === '$' && text[i + 1] === '(') i = group(i)
      else if (ch === quote) quote = null
      continue
    }
    if (/\s/.test(ch)) { if (start >= 0) out.push({ 0: text.slice(start, i), index: start }); start = -1; continue }
    if (start < 0) start = i
    if (escapes && ch === '\\') i += 1
    else if (ch === '"' || ch === "'") quote = ch
    else if ((ch === '$' && text[i + 1] === '(') || (escapes && ch === '`')) i = group(i)
    else if (escapes && ch === '(' && /^\w+\+?=\($/.test(text.slice(start, i + 1))) { const end = closingParen(text, i); if (end > 0) i = end }
  }
  if (quote) return [...text.matchAll(SEGMENT_TOKEN)]
  if (start >= 0) out.push({ 0: text.slice(start), index: start })
  return out
}

function tokens(segment, dialect) {
  return wordSpans(segment.trim(), dialect === 'posix').map((span) => span[0])
}

function bareName(word) {
  return String(word ?? '').toLowerCase().replace(/^["']+|["']+$/g, '').replace(/^.*[\\/]/, '').replace(/\.exe$/, '')
}

const PREFIX_COMMANDS = new Map(Object.entries({
  sudo: { valued: ['-u', '-g', '-h', '-p', '-C', '-T', '-r', '-t', '-U', '--user', '--group', '--host', '--prompt'] },
  doas: { valued: ['-u', '-C'] },
  env: { valued: ['-u', '--unset', '-C', '--chdir'] },
  timeout: { valued: ['-k', '--kill-after', '-s', '--signal'], positionals: 1 },
  nohup: {},
  command: {},
  builtin: {},
  exec: { valued: ['-a'] },
  time: { valued: ['-f', '-o', '--format', '--output'] },
  nice: { valued: ['-n', '--adjustment'] },
  ionice: { valued: ['-c', '-n'] },
  stdbuf: { valued: ['-i', '-o', '-e'] },
  setsid: {},
  xargs: { valued: ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '--replace', '--max-lines', '--max-args', '--max-procs', '--max-chars', '--delimiter', '--eof', '--arg-file'], stdinArgs: true },
  if: {},
  then: {},
  elif: {},
  else: {},
  do: {},
  while: {},
  until: {},
  '!': {}
}))

function commandStart(parts) {
  let start = 0
  let stdinArgs = false
  while (start < parts.length) {
    if (ASSIGNMENT_WORD.test(parts[start])) { start += 1; continue }
    const prefix = PREFIX_COMMANDS.get(bareName(parts[start]))
    if (!prefix) break
    stdinArgs ||= prefix.stdinArgs === true
    start += 1
    let positionals = prefix.positionals ?? 0
    while (start < parts.length) {
      const arg = parts[start]
      if (prefix.valued?.includes(arg)) start += 2
      else if (/^-./.test(arg)) start += 1
      else if (positionals > 0) { positionals -= 1; start += 1 }
      else break
    }
  }
  return { start, stdinArgs }
}

function stripGrouping(segment) {
  return String(segment).replace(/^\s*[({]+\s*/, '')
}

function commandOf(segment, dialect) {
  const parts = tokens(stripGrouping(segment), dialect)
  const { start, stdinArgs } = commandStart(parts)
  return { head: bareName(parts[start]), args: parts.slice(start + 1), stdinArgs }
}

function deleteRoots(cwd) {
  return [cwd || process.cwd(), tmpdir(), '/tmp', '/var/tmp'].map((p) => physicalPath(normalizePath(p)).replace(/\/$/, ''))
}

function deletesOutsideProject(raw, cwd, base = cwd) {
  if (base === null && !isAbsolutePath(expandHome(expandEnv(unquote(raw))))) return true
  const target = resolveTarget(raw, base ?? cwd)
  if (!target) return false
  return !isInside(target, deleteRoots(cwd))
}

function deletesInsideAllowedFolder(raw, cwd, base = cwd) {
  if (base === null && !isAbsolutePath(expandHome(expandEnv(unquote(raw))))) return false
  const target = resolveTarget(raw, base ?? cwd)
  if (!target) return false
  return deleteRoots(cwd).some((root) => /^(?:[a-z]:)?\/[^/]/.test(root) && target.replace(/\/+$/, '').startsWith(root + '/'))
}

const PS_RECURSE = /^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?::\$?true)?$/i

function isRecursiveDelete({ head, args }) {
  if (head === 'rm') return args.some((a) => /^-[a-z]*r[a-z]*$/i.test(a) || a === '--recursive' || PS_RECURSE.test(a))
  if (['rmdir', 'rd', 'del', 'erase'].includes(head)) return args.some((a) => /^\/{1,2}s$/i.test(a) || PS_RECURSE.test(a))
  if (['remove-item', 'ri'].includes(head)) return args.some((a) => PS_RECURSE.test(a))
  if (head === 'robocopy') return args.some((a) => /^\/{1,2}(?:mir|purge)$/i.test(a))
  return false
}

function driveRootTarget(raw) {
  const text = unquote(raw)
  return /^[a-z]:[\\/]?$/i.test(text) ? `${text.slice(0, 2)}/` : raw
}

const PS_PATH_COLON = /^-(?:path|literalpath|lp|pspath):(.+)$/i
const WINDOWS_SINGLE_SWITCH = /^\/{1,2}(?:-[a-z]|[a-z](?::[^\s/\\]*)?)$/i
const ROBOCOPY_SWITCH = /^\/{1,2}[a-z]{2,10}(?::[^\s/\\]*)?$/i
const WINDOWS_SWITCH_COMMANDS = new Set(['del', 'erase', 'rd', 'rmdir', 'md', 'mkdir', 'move', 'ren', 'rename', 'copy', 'xcopy', 'robocopy'])
const WINDOWS_ONLY_SWITCH_COMMANDS = new Set(['xcopy', 'robocopy'])

function isWindowsDeleteFlag(arg, head) {
  if (/^-/.test(arg)) return true
  return head !== 'rm' && WINDOWS_SINGLE_SWITCH.test(arg)
}

function isWindowsSwitchArg(arg, head, dialect) {
  const text = String(arg ?? '')
  if (head === 'robocopy' && (WINDOWS_SINGLE_SWITCH.test(text) || ROBOCOPY_SWITCH.test(text))) return true
  if (!WINDOWS_SINGLE_SWITCH.test(text)) return false
  if (dialect === 'cmd' || text.startsWith('//')) return WINDOWS_SWITCH_COMMANDS.has(head)
  return WINDOWS_ONLY_SWITCH_COMMANDS.has(head)
}

function recursiveDeleteArgs(cmd) {
  if (cmd.head === 'robocopy') {
    const pos = cmd.args.filter((a) => !/^-/.test(a) && !/^\d?[<>]/.test(a) && !WINDOWS_SINGLE_SWITCH.test(a) && !ROBOCOPY_SWITCH.test(a))
    return pos[1] ? [driveRootTarget(pos[1])] : []
  }
  const out = []
  for (let i = 0; i < cmd.args.length; i++) {
    const a = cmd.args[i]
    const colon = PS_PATH_COLON.exec(a)
    if (colon) { out.push(colon[1]); continue }
    const lower = a.toLowerCase()
    if (PS_DELETE_PATH.has(lower)) { if (cmd.args[i + 1] !== undefined) out.push(cmd.args[++i]); continue }
    if (PS_DELETE_VALUED.has(lower)) { i += 1; continue }
    if (!isWindowsDeleteFlag(a, cmd.head) && !/^-{1,2}\w/.test(a)) out.push(a)
  }
  return out.map(driveRootTarget)
}

function riskyDeleteTarget(targets, cwd, base, filtered = false) {
  return targets.find((target) => (!filtered && isBroadTarget(target) && !deletesInsideAllowedFolder(target, cwd, base)) || deletesOutsideProject(target, cwd, base)) ?? null
}

function recursiveDeleteTarget(cmd, cwd, base = cwd) {
  const found = findDeleteRoots(cmd)
  if (found) return riskyDeleteTarget(found.roots.map(driveRootTarget), cwd, base, found.filtered)
  if (!isRecursiveDelete(cmd)) return null
  return riskyDeleteTarget(recursiveDeleteArgs(cmd), cwd, base)
}

const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])
const FIND_FILTERS = new Set(['-name', '-iname', '-path', '-ipath', '-wholename', '-iwholename', '-regex', '-iregex', '-newer', '-mtime', '-mmin', '-atime', '-amin', '-ctime', '-cmin', '-size', '-empty'])

function findRoots(cmd) {
  const args = cmd.args.map(unquote)
  let i = 0
  while (i < args.length && /^-[HLP]$/.test(args[i])) i++
  const roots = []
  for (; i < args.length && !/^[-(!]/.test(args[i]); i++) roots.push(cmd.args[i])
  return roots.length ? roots : ['.']
}

// find -delete / find -exec rm 会删掉起始目录下的整棵树，按递归删除起始目录处理
function findDeleteRoots(cmd) {
  if (cmd.head !== 'find') return null
  const args = cmd.args.map(unquote)
  const deletes = args.some((arg, i) => arg === '-delete' || (FIND_EXEC.has(arg) && DELETE_HEADS.has(bareName(args[i + 1]))))
  if (!deletes) return null
  return { roots: findRoots(cmd), filtered: args.some((arg) => FIND_FILTERS.has(arg)) }
}

// 提取 find -exec / -execdir / -ok / -okdir 中的子命令，把 {} 替换为起始目录再递归检查
function findExecCommands(cmd) {
  if (cmd.head !== 'find') return []
  const roots = findRoots(cmd)
  const firstRoot = roots[0] ?? '.'
  const out = []
  for (let i = 0; i < cmd.args.length; i++) {
    if (!FIND_EXEC.has(unquote(cmd.args[i]))) continue
    const body = []
    for (let j = i + 1; j < cmd.args.length; j++) {
      const token = cmd.args[j]
      const plain = unquote(token)
      if (plain === ';' || plain === '\\;' || plain === '+') { i = j; break }
      body.push(token === '{}' ? firstRoot : token.replace(/\{\}/g, unquote(firstRoot)))
      if (j === cmd.args.length - 1) i = j
    }
    if (!body.length) continue
    const subHead = bareName(body[0])
    if (POSIX_SHELLS.has(subHead)) {
      const cIdx = body.findIndex((t, idx) => idx > 0 && /^-[a-z]*c$/i.test(unquote(t)))
      if (cIdx >= 0 && body[cIdx + 1] !== undefined) {
        const arg1 = body[cIdx + 3] ? unquote(body[cIdx + 3]) : firstRoot
        const script = unwrapShellBody(body[cIdx + 1]).replace(/\$\{?1\}?/g, arg1)
        out.push({ command: script, dialect: 'posix' })
        continue
      }
    }
    out.push({ command: body.join(' '), dialect: dialectOf(subHead) })
  }
  return out
}

// 提取 cmd 条件/循环语句（if exist ... <cmd>、for ... do <cmd>）中真正执行的内层命令
function cmdControlBody(segment) {
  const text = stripGrouping(segment).trim()
  if (!text) return ''
  const found = [...text.matchAll(SEGMENT_TOKEN)]
  if (found.length < 3) return ''
  const head = bareName(found[0][0])
  if (head === 'if') {
    let i = 1
    if (i < found.length && /^\/i$/i.test(unquote(found[i][0]))) i++
    if (i < found.length && /^not$/i.test(unquote(found[i][0]))) i++
    if (i >= found.length) return ''
    const cond = unquote(found[i][0]).toLowerCase()
    if (['exist', 'defined', 'errorlevel', 'cmdextversion'].includes(cond)) i += 2
    else if (i + 2 < found.length && /^(?:==|equ|neq|lss|leq|gtr|geq)$/i.test(unquote(found[i + 1][0]))) i += 3
    else if (found[i][0].includes('==')) i += 1
    else return ''
    if (i >= found.length) return ''
    const rest = text.slice(found[i].index).trim()
    return rest.length < text.length ? rest.replace(/^\(([\s\S]*)\)$/, '$1').trim() : ''
  }
  if (head === 'for') {
    const doIdx = found.findIndex((m, idx) => idx > 1 && /^do$/i.test(unquote(m[0])))
    if (doIdx < 0 || doIdx + 1 >= found.length) return ''
    const rest = text.slice(found[doIdx + 1].index).trim()
    return rest.length < text.length ? rest.replace(/^\(([\s\S]*)\)$/, '$1').trim() : ''
  }
  return ''
}

// 提取 PowerShell 脚本块 { ... } 的正文，忽略引号内、${var} 与 @{ hashtable }
function psScriptBlocks(segment) {
  const text = String(segment ?? '')
  const out = []
  let quote = null
  let depth = 0
  let start = -1
  let skip = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (quote === '"' && ch === '`' && i + 1 < text.length) { i++; continue }
      if (quote === "'" && ch === "'" && text[i + 1] === "'") { i++; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '{') {
      if (depth === 0) {
        const prev = text[i - 1] ?? ''
        skip = prev === '$' || prev === '@'
        start = i + 1
      }
      depth++
    } else if (ch === '}' && depth > 0) {
      depth--
      if (depth === 0) {
        if (!skip && start >= 0) {
          const body = text.slice(start, i).trim()
          if (body && body.length < text.trim().length) out.push(body)
        }
        start = -1
        skip = false
      }
    }
  }
  return out
}

const LISTING_CHILDREN = new Set(['get-childitem', 'gci', 'ls', 'dir'])
const LISTING_SELF = new Set(['get-item', 'gi'])
const LISTING_FILTERS = new Set(['-filter', '-include', '-exclude'])
const LISTING_PATHS = new Set(['-path', '-literalpath', '-lp'])
const LISTING_VALUED = new Set(['-depth', '-attributes', '-stream', '-credential'])

const LANGUAGE_HEADS = /^(?:python[\d.]*|py|node|deno|bun|tsx|perl|ruby|php|lua|jq|psql|mysql|sqlite3)$/
const TEXT_ARG_HEADS = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'gawk', 'findstr', 'select-string', 'sls', 'cat', 'head', 'tail', 'ls'])
const GIT_TEXT_SUBCOMMANDS = new Set(['commit', 'log', 'show', 'diff', 'grep', 'tag', 'notes'])
const SHELL_FILE = /\.(?:sh|bash|zsh|ps1|psm1|cmd|bat)$/i
const RUNS_TEXT = /(?:^|[\s;&|("'`])(?:bash|sh|zsh|dash|ksh|fish|eval|source|pwsh|powershell|cmd|ssh|wsl|su|xargs|trap)(?:\.exe)?(?=\s|$)/i

// 引号里的分隔符：语言代码和纯文本参数不当 shell 看，其余命令沿用逐段拆开的保守看法
function quotedAsText(segment, dialect) {
  const { head, args } = commandOf(segment, dialect)
  return LANGUAGE_HEADS.test(head) || TEXT_ARG_HEADS.has(head) || (head === 'git' && GIT_TEXT_SUBCOMMANDS.has(args.find((arg) => !arg.startsWith('-'))))
}

function pipedSegments(command, dialect = 'posix') {
  const out = []
  let before = null
  for (const part of splitSegments(command, dialect)) {
    const pieces = quotedAsText(part.text, dialect) ? [part.text] : part.text.split(/(&&|\|\||[;&|\n])/)
    for (let i = 0; i < pieces.length; i += 2) {
      const sep = i + 1 < pieces.length ? pieces[i + 1] : part.sep
      out.push({ text: pieces[i], sep, upstream: before?.sep === '|' ? before.text : null })
      before = { text: pieces[i], sep }
    }
  }
  return out
}

function heredocUse(opener, tail, rest, nested) {
  let line = opener
  for (let before = ''; before !== line;) { before = line; line = line.replace(/\$\([^()]*\)/g, '_') }
  line = line.split(/\$\(|[|;&(`\n]/).at(-1)
  const { head, args } = commandOf(line, 'posix')
  const launched = INTERPRETER_RUNNERS.has(head) ? args.map(bareName).find((arg) => LANGUAGE_HEADS.test(arg) || POSIX_SHELLS.has(arg)) ?? head : head
  const flow = joinFdCopies(splitSegments(`_ ${tail}`))
  const stop = flow.findIndex((part) => part.sep !== '|')
  const downstream = flow.slice(1, stop < 0 ? flow.length : stop + 1).map((part) => commandOf(part.text, 'posix').head)
  if (downstream.some((next) => !LANGUAGE_HEADS.test(next) && !TEXT_ARG_HEADS.has(next) && !DISPLAY_COMMANDS.has(next))) return { run: true, dialect: downstream.some((next) => dialectOf(next) === 'powershell') ? 'powershell' : 'posix' }
  if (LANGUAGE_HEADS.test(launched) || ['git', 'gh', 'yan'].includes(launched)) return { run: false, code: LANGUAGE_HEADS.test(launched) }
  if (launched !== 'cat' && launched !== 'tee') return { run: true, dialect: dialectOf(launched) }
  const files = [...redirectTargets(`${line} ${flow[0].text.slice(1)}`), ...(launched === 'tee' ? args.filter((arg) => !/^[-<>]/.test(arg)) : [])].map(unquote)
  const shellFile = files.find((file) => SHELL_FILE.test(file))
  if (shellFile) return { run: true, file: true, dialect: /\.psm?1$/i.test(shellFile) ? 'powershell' : /\.(?:cmd|bat)$/i.test(shellFile) ? 'cmd' : 'posix' }
  if (!files.length) return nested ? { run: RUNS_TEXT.test(rest), dialect: 'posix' } : { run: false }
  const names = new Set(files.map(bareName))
  let code = false
  for (const { text } of splitSegments(rest)) {
    const later = commandOf(text, 'posix')
    if (names.has(later.head)) return { run: true, file: true, dialect: 'posix' }
    if (!later.args.some((arg) => names.has(bareName(arg)))) continue
    if (LANGUAGE_HEADS.test(later.head)) code = true
    else if (DOWNLOAD_RUNNERS.has(later.head) || later.head === 'eval') return { run: true, file: true, dialect: dialectOf(later.head) }
  }
  return { run: false, code }
}

// live 是去掉 heredoc 正文后的命令；bodies 里 run 表示正文会被 shell 执行，code 表示会被语言解释器执行。
// 语法树读不通时原样返回，整段都当命令看
function splitHeredocs(command, dialect = 'posix') {
  const text = String(command ?? '')
  const parsed = dialect === 'posix' && text.includes('<<') ? posixHeredocs(text) : null
  if (!parsed) return { live: text, bodies: [] }
  const { live, docs } = parsed
  return { live, bodies: docs.map(({ body, subs, nested, at, tail, eol }) => ({ body, subs, ...heredocUse(live.slice(live.lastIndexOf('\n', at - 1) + 1, at), live.slice(tail, eol), live.slice(eol), nested) })) }
}

function listingTargets(text) {
  const { head, args } = deleteCommand(text)
  const children = LISTING_CHILDREN.has(head)
  if (!children && !LISTING_SELF.has(head)) return null
  const targets = []
  let filtered = false
  let recursive = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (PS_RECURSE.test(arg)) { recursive = true; continue }
    const colon = /^(-[a-z]+):(.*)$/i.exec(arg)
    const name = (colon ? colon[1] : arg).toLowerCase()
    if (LISTING_FILTERS.has(name)) { filtered = true; if (!colon) i += 1; continue }
    if (LISTING_PATHS.has(name)) {
      const value = colon ? colon[2] : args[++i]
      if (value !== undefined) targets.push(...value.split(',').filter(Boolean))
      continue
    }
    if (LISTING_VALUED.has(name)) { if (!colon) i += 1; continue }
    if (/^\d?[<>]/.test(arg) || /^-/.test(arg)) continue
    targets.push(...arg.split(',').filter(Boolean))
  }
  const list = targets.length ? targets : ['.']
  return { targets: list, children, recursive, filtered: filtered || list.some((target) => /[*?]/.test(target)) }
}

function pipedDeleteReason(cmd, upstream, cwd, base) {
  if (upstream === null || cmd.stdinArgs || !DELETE_HEADS.has(cmd.head) || recursiveDeleteArgs(cmd).length) return null
  const listing = listingTargets(upstream)
  // 上游已 -Recurse 列出整棵树时，下游不带 -Recurse 也等于递归删除
  if (!isRecursiveDelete(cmd) && !listing?.recursive) return null
  if (!listing) return '递归删除的目标来自管道输入，砚无法判断范围'
  const hit = riskyDeleteTarget(listing.targets.map(driveRootTarget), cwd, base, listing.filtered)
  if (!hit) return null
  return isBroadTarget(hit) ? `递归删除大范围目录：${hit}` : `${OUTSIDE_WIPE_REASON}${hit}`
}

const POWER_COMMANDS = new Set(['shutdown', 'reboot', 'halt', 'poweroff', 'stop-computer', 'restart-computer'])

const POSIX_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash'])
const POSIX_VALUED_FLAGS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file'])
const PS_VALUED_FLAGS = ['executionpolicy', 'ep', 'windowstyle', 'inputformat', 'outputformat', 'configurationname', 'configurationfile', 'custompipename', 'psconsolefile', 'settingsfile', 'version', 'workingdirectory', 'wd']

function cmdBody(rest, text) {
  for (const token of rest) {
    const raw = token[0]
    const plain = unquote(raw)
    // Git Bash 里 /c 会被 MSYS 转成 C:/，标准写法是 //c；引号包裹的 "/c" 同样生效
    const flag = /^(?:\/{1,2}[a-z](?::\w+)?)*?\/{1,2}[ck]/i.exec(plain)
    if (flag) {
      const offset = plain !== raw && flag[0].length === plain.length ? raw.length : flag[0].length
      return text.slice(token.index + offset)
    }
    if (!plain.startsWith('/')) return ''
  }
  return ''
}

function posixBody(rest, text) {
  const after = (i) => (i < rest.length ? text.slice(rest[i].index) : '')
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i][0]
    if (POSIX_VALUED_FLAGS.has(word)) { i += 1; continue }
    if (word.startsWith('--')) continue
    if (!/^[-+][a-z]+$/i.test(word)) return ''
    const takesOption = /[oO]$/.test(word)
    if (word[0] === '-' && word.includes('c')) return after(i + 1 + (takesOption ? 1 : 0))
    if (takesOption) i += 1
  }
  return ''
}

function powershellBody(rest, text) {
  const after = (i) => (i < rest.length ? text.slice(rest[i].index) : '')
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i][0]
    if (!/^[-/]/.test(word)) return after(i)
    const [name, inlineValue] = word.slice(1).toLowerCase().split(/:(.*)/s)
    if (!name) return ''
    if ('command'.startsWith(name) || name === 'cwa' || 'commandwithargs'.startsWith(name)) {
      if (inlineValue !== undefined) {
        const tail = after(i + 1)
        return tail ? `${inlineValue} ${tail}` : inlineValue
      }
      return after(i + 1)
    }
    if (name === 'ec' || 'encodedcommand'.startsWith(name) || 'file'.startsWith(name)) return ''
    if (inlineValue === undefined && PS_VALUED_FLAGS.some((flag) => flag.startsWith(name))) i += 1
  }
  return ''
}

function shellBody(segment) {
  const text = stripGrouping(segment)
  const found = wordSpans(text)
  const { start } = commandStart(found.map((match) => match[0]))
  const head = bareName(found[start]?.[0])
  const rest = found.slice(start + 1)
  if (head === 'cmd') return cmdBody(rest, text)
  if (head === 'powershell' || head === 'pwsh') return powershellBody(rest, text)
  return POSIX_SHELLS.has(head) ? posixBody(rest, text) : ''
}

const OUTSIDE_WIPE_REASON = '递归删除项目之外的目录：'
const OUTSIDE_WRITE_REASON = '写入项目之外的路径：'
const REMOVAL_NOTE = '（删除）'
const NETWORK_EXEC = '把网络内容直接交给 shell 执行'
const AUTORUN = '设置开机、登录或定时自动运行的程序（自启动或计划任务）'
const GIT_PREFIX = String.raw`\bgit(?:\.exe|\.cmd)?["']?\s+(?:(?:-C|-c|--git-dir|--work-tree|--namespace)(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)\s+|-\S+\s+)*`
const gitRule = (rest) => new RegExp(GIT_PREFIX + rest, 'i')

const FORCE_PUSH = { re: gitRule(String.raw`push\b[^;&|\n]*\s(?:--force\b|-[a-z]*f[a-z]*\b|--mirror\b|["']?\+[^\s"']+)`), label: 'Git 强制推送，会覆盖远端历史' }
const COMMAND_RULES = [
  FORCE_PUSH,
  { re: gitRule(String.raw`push\b[^;&|\n]*\s(?:--delete\b|-[a-z]*d[a-z]*\b|--prune\b|["']?:[^\s"']+)`), label: 'Git 删除远端分支或标签' },
  { re: gitRule(String.raw`reset\b[^;&|\n]*--hard\b`), label: 'git reset --hard，会丢弃未提交的改动' },
  { re: gitRule(String.raw`clean\b[^;&|\n]*\s(?:-[a-z]*f|--force\b)`), label: 'git clean -f，会永久删除未跟踪的文件' },
  { re: gitRule(String.raw`checkout\b[^;&|\n]*(?:\s--\s+\.|\s\.)(?:\s|$)`), label: '还原整个工作区，会丢弃未提交的改动' },
  { re: gitRule(String.raw`restore\b(?:(?![^;&|\n]*\s(?:--staged|-S)\b)|(?=[^;&|\n]*\s(?:--worktree|-W)\b))[^;&|\n]*(?:\s--\s+\.|\s\.)(?:\s|$)`), label: '还原整个工作区，会丢弃未提交的改动' },
  { re: gitRule(String.raw`stash\s+(?:clear|drop)\b`), label: '删除 Git stash 里暂存的改动' },
  { re: /\b(?:drop\s+(?:database|schema|table)|truncate\s+table)\b/i, label: '删除数据库或数据表' },
  { re: /\b(?:mkfs(?:\.\w+)?|diskpart|fdisk|shred|format-volume|clear-disk|initialize-disk|remove-partition)\b|\bdd\s+[^;&|\n]*\bof=\/dev\/|\bformat\s+[a-z]:/i, label: '格式化或直接写磁盘' },
  { re: /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n]*\|\s*(?:sudo\s+)?(?:\S*[\\/])?(?:sh|bash|zsh|iex|invoke-expression|powershell|pwsh)\b/i, label: NETWORK_EXEC },
  { re: /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n]*\|\s*(?:sudo\s+)?(?:\S*[\\/])?(?:python[\d.]*|node|perl|ruby|php)(?:\.exe)?(?:\s+-)?\s*(?:$|[;&|)\n])/i, label: NETWORK_EXEC },
  { re: /(?:\b(?:iex|invoke-expression)\b|\[scriptblock\]::create\b)[^\n]*(?:\b(?:iwr|irm|curl|wget|invoke-webrequest|invoke-restmethod)\b|\.download(?:string|data)\b|net\.webclient\b)/i, label: NETWORK_EXEC },
  { re: /(?:\b(?:sh|bash|zsh|dash|ksh|source)|(?:^|[\s;&|(])\.)\s+(?:-\S+\s+)*<\(\s*(?:sudo\s+)?(?:curl|wget)\b/i, label: NETWORK_EXEC },
  { re: /\b(?:sh|bash|zsh|dash|ksh)(?:\.exe)?\s+(?:-\S+\s+)*-[a-z]*c\s+["']?(?:\$\(|`)\s*(?:sudo\s+)?(?:curl|wget)\b/i, label: NETWORK_EXEC },
  { re: /\beval\s+["']?(?:\$\(|`)\s*(?:curl|wget)\b/i, label: NETWORK_EXEC },
  { re: /\bchmod\s+-R\b[^;&|\n]*\s\/(?:\s|$)|\bchown\s+-R\b[^;&|\n]*\s\/(?:\s|$)/i, label: '递归修改根目录的权限或属主' },
  { re: /\breg(?:\.exe)?\s+delete\b/i, label: '删除注册表项' },
  { re: /\bnpm\s+publish\b/i, label: '发布 npm 包（对外发布）' },
  { re: /\breg(?:\.exe)?\s+(?:add|copy|restore|load)\b[^;&|\n]*(?:\\currentversion\\(?:run|runonce|runservices|runservicesonce)\b|\\policies\\explorer\\run\b|\\winlogon\b|\\image file execution options\b|\\active setup\\installed components\b)/i, label: AUTORUN },
  { re: /\breg(?:\.exe)?\s+import\b/i, label: '导入注册表文件，砚无法检查其中的改动' },
  { re: /\b(?:new-itemproperty|set-itemproperty|sp|new-item|ni|set-item|si|copy-itemproperty|cpp|move-itemproperty|mp)\b[^;&|\n]*(?:\\currentversion\\(?:run|runonce|runservices|runservicesonce)\b|\\policies\\explorer\\run\b|\\winlogon\b)/i, label: AUTORUN },
  { re: /\bschtasks(?:\.exe)?\b[^;&|\n]*\s[\/-](?:create|change)\b/i, label: AUTORUN },
  { re: /\b(?:register-scheduledtask|set-scheduledtask|register-scheduledjob|new-service)\b/i, label: AUTORUN },
  { re: /\bsc(?:\.exe)?\s+(?:\\\\\S+\s+)?(?:create|config)\b/i, label: AUTORUN },
  { re: /(?:^|[;&|(\n]\s*|\b(?:sudo|doas)\s+(?:-\S+\s+)*)crontab\b(?![^;&|\n]*\s-l\b)/i, label: AUTORUN },
  { re: /\bsystemctl\b[^;&|\n]*\s(?:enable|reenable|link|preset|add-wants|add-requires|set-default)\b/i, label: AUTORUN },
  { re: /\blaunchctl\s+(?:load|bootstrap|enable|submit)\b/i, label: AUTORUN },
  { re: /start menu[\\/]programs[\\/]startup\b|\bshell:(?:common )?startup\b/i, label: AUTORUN }
]

// 下载后直接运行：同一条命令里先把网络内容存成文件，再执行它（或给它加执行权限）
const DOWNLOAD_RUN = '下载文件后直接运行，砚无法检查下载到的内容'
const DOWNLOAD_RUNNERS = new Set([...POSIX_SHELLS, 'source', '.', '&', 'chmod', 'python', 'python3', 'py', 'node', 'deno', 'bun', 'perl', 'ruby', 'php', 'powershell', 'pwsh', 'cmd', 'start', 'start-process', 'saps', 'invoke-item', 'ii', 'msiexec', 'wscript', 'cscript', 'mshta', 'rundll32', 'regsvr32', 'install', 'open', 'xdg-open'])

function urlName(word) {
  const match = /^[a-z][\w+.-]*:\/\/[^\s?#]*\/([^/\s?#]+)/i.exec(String(word ?? ''))
  return match ? match[1] : ''
}

// names 区分大小写（curl -o 与 -O 不同）；prefixes 用于 PowerShell 可缩写、不分大小写的参数名
function valueAfter(words, names, prefixes = []) {
  const found = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    const lower = word.toLowerCase()
    const exact = names.includes(word) || prefixes.some((full) => lower.length > 2 && full.startsWith(lower))
    if (exact) {
      if (words[i + 1] !== undefined) found.push(words[i + 1])
      continue
    }
    for (const name of names) if (name.startsWith('--') && word.startsWith(`${name}=`)) found.push(word.slice(name.length + 1))
  }
  return found
}

function downloadedFiles(head, words) {
  if (head === 'curl') {
    const files = valueAfter(words, ['-o', '--output'])
    // 合写的短参数，如 -fsSLo run.sh 或 -orun.sh
    for (let i = 0; i < words.length; i++) {
      const match = /^-([a-zA-Z]*)o(.*)$/.exec(words[i])
      if (!match || words[i].startsWith('--') || words[i] === '-o') continue
      if (match[2]) files.push(match[2])
      else if (words[i + 1] !== undefined) files.push(words[i + 1])
    }
    if (words.some((word) => /^-[a-zA-Z]*O[a-zA-Z]*$/.test(word) || word === '--remote-name' || word === '--remote-name-all')) files.push(...words.map(urlName))
    return files
  }
  if (head === 'wget') {
    const files = valueAfter(words, ['-O', '--output-document'])
    return files.length ? files : words.map(urlName)
  }
  if (['iwr', 'invoke-webrequest', 'irm', 'invoke-restmethod'].includes(head)) return valueAfter(words, [], ['-outfile'])
  if (head === 'start-bitstransfer') return valueAfter(words, [], ['-destination'])
  if (head === 'certutil' && words.some((word) => /^[-/]urlcache$/i.test(word))) return words.slice(-1)
  if (head === 'bitsadmin' && words.some((word) => /^\/transfer$/i.test(word))) return words.slice(-1)
  return []
}

function downloadRunReasons(command, reasons, dialect) {
  const downloaded = new Set()
  for (const { text } of splitSegments(command, dialect)) {
    const { head, args } = commandOf(text)
    if (!head) continue
    const words = args.map((arg) => arg.replace(/^["']+|["']+$/g, ''))
    const files = downloadedFiles(head, words).map(bareName).filter(Boolean)
    if (files.length) {
      files.forEach((file) => downloaded.add(file))
      continue
    }
    if (downloaded.size === 0) continue
    const ran = downloaded.has(head) || (DOWNLOAD_RUNNERS.has(head) || /^python[\d.]*$/.test(head)) && args.some((arg) => downloaded.has(bareName(arg)))
    if (ran) {
      reasons.push(DOWNLOAD_RUN)
      return
    }
  }
}

const SENSITIVE_PATH =
  /\/(?:\.ssh|\.aws|\.gnupg|\.kube)(?:\/|$)|^\/(?:etc|usr|bin|sbin|boot|lib)(?:\/|$)|^[a-z]:\/windows(?:\/|$)|^[a-z]:\/program files|\/\.(?:bashrc|zshrc|profile|gitconfig|npmrc)$|\/start menu\/programs\/startup/i

const MSYS_DRIVE = /^\/(?:cygdrive\/)?([a-z])(?:\/|$)/

// 写进这些位置的内容会在开机、登录、打开终端或定时被自动运行
const AUTORUN_PATH_REASON = '写入开机、登录或定时自动运行的位置：'
const HOME_AUTORUN_PATH = /^\/(?:\.(?:bashrc|bash_profile|bash_login|profile|zshrc|zprofile|zshenv|zlogin|xprofile|xinitrc|xsessionrc)$|\.config\/(?:autostart|systemd\/user)(?:\/|$)|\.config\/fish\/(?:config\.fish$|conf\.d(?:\/|$))|library\/launchagents(?:\/|$)|appdata\/roaming\/microsoft\/windows\/start menu\/programs\/startup(?:\/|$)|(?:onedrive[^/]*\/)?documents\/(?:windows)?powershell\/[^/]*profile\.ps1$)/i
const SYSTEM_AUTORUN_PATH = /^(?:\/etc\/(?:systemd|init\.d|init|cron[^/]*|anacrontab|rc\.local|profile(?:\.d)?|bash\.bashrc|zsh\/z\w+|xdg\/autostart)(?:\/|$)|\/(?:usr\/)?lib\/systemd\/|\/var\/spool\/cron(?:\/|$)|\/library\/(?:launchagents|launchdaemons|startupitems)(?:\/|$)|[a-z]:\/programdata\/microsoft\/windows\/start menu\/programs\/startup(?:\/|$)|[a-z]:\/windows\/system32\/(?:windowspowershell\/v1\.0\/)?(?:tasks|[^/]*profile\.ps1$))/i

function autorunPath(normalized) {
  const home = normalizePath(homedir()).replace(/\/$/, '').toLowerCase()
  return windowsAliases(normalized).some((p) => {
    const lower = p.toLowerCase()
    return SYSTEM_AUTORUN_PATH.test(lower) || (lower.startsWith(`${home}/`) && HOME_AUTORUN_PATH.test(lower.slice(home.length)))
  })
}

function msysDrivePath(text) {
  return process.platform === 'win32' ? text.replace(MSYS_DRIVE, '$1:/') : text
}

function normalizePath(p) {
  const text = msysDrivePath(String(p ?? '').replace(/\\/g, '/').toLowerCase().replace(/^\/{2,}[?.]\/+unc\//, '//').replace(/^\/{2,}[?.]\/+/, ''))
  const match = /^([a-z]:)?(.*)$/.exec(text)
  const drive = match?.[1] ?? ''
  const rest = match?.[2] ?? ''
  return drive + (rest ? posix.normalize(rest) : '')
}

function windowsAliases(p) {
  if (process.platform !== 'win32') return [p]
  const noAds = p.replace(/::\$data$/i, '')
  const trimmed = noAds.split('/').map((s) => (/[^. ]/.test(s) ? s.replace(/[. ]+$/, '') : s)).join('/')
  return [...new Set([p, noAds, trimmed])]
}

function sensitiveOutside(normalized, cwd) {
  const root = canonicalRoot(cwd || process.cwd())
  if (normalized === root || normalized.startsWith(`${root}/`)) return false
  const home = normalizePath(homedir()).replace(/\/$/, '')
  return windowsAliases(normalized).some((p) => SENSITIVE_PATH.test(p) || (p.startsWith(`${home}/`) && SENSITIVE_PATH.test(p.slice(home.length))))
}

function physicalPath(normalized) {
  if (process.platform === 'win32' && !/^(?:[a-z]:|\/\/)/.test(normalized)) return normalized
  let probe = normalized
  let rest = ''
  for (let i = 0; i < 64 && probe; i++) {
    try {
      if (existsSync(probe)) {
        const real = normalizePath(realpathSync.native(probe)).replace(/\/$/, '')
        return rest ? `${real}/${rest}` : real || normalized
      }
    } catch {}
    const cut = probe.replace(/\/$/, '').lastIndexOf('/')
    if (cut < 0) break
    let parent = cut === 0 ? '/' : probe.slice(0, cut)
    if (/^[a-z]:$/.test(parent)) parent += '/'
    if (parent === probe) break
    const name = probe.replace(/\/$/, '').slice(cut + 1)
    rest = rest ? `${name}/${rest}` : name
    probe = parent
  }
  return normalized
}

function encodedPowerShell({ head, args }) {
  if (head !== 'powershell' && head !== 'pwsh') return null
  for (let i = 0; i < args.length; i++) {
    const raw = args[i]
    if (!/^[-/]/.test(raw)) continue
    const [rawName, inlineValue] = raw.slice(1).split(/:(.*)/s)
    const name = rawName.toLowerCase()
    if (name !== 'ec' && !(name && 'encodedcommand'.startsWith(name))) continue
    const value = String(inlineValue !== undefined ? inlineValue : (args[i + 1] ?? '')).replace(/^["']|["']$/g, '').replace(/\s+/g, '')
    if (!value || !/^[a-z0-9+/=]+$/i.test(value)) return ''
    const decoded = Buffer.from(value, 'base64').toString('utf16le')
    return decoded && !decoded.includes('\ufffd') ? decoded : ''
  }
  return null
}

function unwrapShellBody(body) {
  return body.trim().replace(/\\(["'])/g, '$1').replace(/^["']|["']$/g, '')
}

function isAbsolutePath(p) {
  return /^(?:[a-z]:)?[\\/]/i.test(p) || /^[a-z]:/i.test(p)
}

const INLINE_CODE = (what) => `用解释器直接执行内联代码（${what}），砚无法检查其中的操作`
const STDIN_CODE = (what) => `把管道或 heredoc 里的内容直接交给解释器执行（${what}），砚无法检查其中的操作`
const HIDDEN_COMMAND = (raw) => `命令名来自变量、命令替换或被引号/转义拆开（${raw}），砚无法判断实际执行的命令`
// 这些工具会把后面的 shell 原样拉起来，只看它们自己的名字会漏掉 uv run bash -s 一类写法
const INTERPRETER_RUNNERS = new Set(['uv', 'uvx', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye', 'conda', 'mamba', 'micromamba', 'npx', 'pnpx', 'pnpm', 'yarn', 'bunx'])
const PS_DYNAMIC_HEADS = new Map([['iex', 'Invoke-Expression'], ['invoke-expression', 'Invoke-Expression'], ['add-type', 'Add-Type 现场编译代码']])
const PS_ALIAS_HEADS = new Set(['set-alias', 'new-alias', 'sal', 'nal'])
const PS_START_HEADS = new Set(['start-process', 'saps', 'start'])
const LAUNCHED_INTERPRETERS = /^(?:powershell|pwsh|cmd|bash|sh|zsh|wsl|python[\d.]*|py|node|perl|ruby|php|wscript|cscript|mshta|rundll32|regsvr32)$/
const PS_DYNAMIC_CALLS = /\[(?:system\.)?io\.(?:file|directory)\]::(?:delete|move|replace|write|append|copy|create|open|set)\w*|\[(?:microsoft\.visualbasic\.fileio\.)?filesystem\]::(?:delete|move|copy|write)\w*|\[(?:system\.)?diagnostics\.process\]::start\b|\[(?:system\.management\.automation\.)?scriptblock\]::create\b|\[(?:system\.)?reflection\.assembly\]::load\w*|\[(?:microsoft\.win32\.)?registry\]::setvalue\b|\$executioncontext\.invokecommand\b|-comobject\s+['"]?(?:wscript\.shell|shell\.application)\b|\.downloadfile(?:taskasync)?\s*\(/i
const PS_DYNAMIC_DELETE = /\[(?:system\.)?io\.(?:file|directory)\]::delete\s*\(\s*("[^"]*"|'[^']*'|[^,)]+)/i
const SCRIPT_URL = /^["']?(?:javascript|vbscript):/i
const HTTP_URL = /^["']?https?:\/\//i

// python -c、node -e 这类语言解释器的内联代码不再单独询问：跑同样内容的脚本文件本来就不问，
// 网络内容直接交给解释器仍由 COMMAND_RULES 与下载后运行的检查拦下。
// shell 与 PowerShell 从管道或 heredoc 读到的是命令，砚扫不到才要问。
function interpreterKind(head) {
  if (POSIX_SHELLS.has(head) || head === 'fish') return 'shell'
  if (head === 'powershell' || head === 'pwsh') return 'powershell'
  return null
}

// 'stdin' 表示从标准输入读命令；'none' 表示没给脚本文件；null 表示在跑文件或 -c 命令（-c 的内层另行展开检查）
function interpreterSource(kind, args) {
  const plain = args.map(unquote).filter((arg) => !/^\d?[<>]/.test(arg))
  if (kind === 'shell') {
    for (const arg of plain) {
      if (/^-[a-z]*c/i.test(arg)) return null
      if (arg === '-s' || arg === '-') return 'stdin'
      if (!arg.startsWith('-') && !arg.startsWith('+')) return null
    }
    return 'none'
  }
  if (!plain.length) return 'none'
  const at = plain.findIndex((arg) => /^[-/](?:c|co|com|comm|comma|comman|command)$/i.test(arg))
  return at >= 0 && plain[at + 1] === '-' ? 'stdin' : null
}

function launchedInterpreter(head, args) {
  if (!INTERPRETER_RUNNERS.has(head)) return { head, args }
  const at = args.findIndex((arg) => interpreterKind(bareName(arg)))
  return at < 0 ? { head, args } : { head: bareName(args[at]), args: args.slice(at + 1) }
}

function headWord(segment, dialect) {
  const parts = tokens(stripGrouping(String(segment).split('\n')[0]), dialect)
  const { start } = commandStart(parts)
  return { raw: parts[start] ?? '', next: parts[start + 1] ?? '', rest: parts.slice(start + 1) }
}

function hiddenPosixHead(raw) {
  if (!raw || /^\$\{?(?:home|pwd)\}?\//i.test(unquote(raw))) return false
  const whole = /^"([^"]*)"$/.exec(raw)
  if (whole) return /[$`]/.test(whole[1])
  if (/^'[^']*'$/.test(raw)) return false
  if (/[$`]/.test(raw) || /["']/.test(raw)) return true
  if (/^\.\.?\\(?:[\w.-]+\\)+[\w.-]+$/.test(raw)) return false
  return /\\[A-Za-z0-9'"]/.test(raw) && !/^[a-z]:\\/i.test(raw) && !raw.startsWith('\\\\')
}

function psCallTarget(word) {
  const text = String(word ?? '')
  if (/^[($]/.test(text)) return true
  const quoted = /^"([^"]*)"$|^'([^']*)'$/.exec(text)
  if (!quoted) return false
  const inner = quoted[1] ?? quoted[2]
  return /[$+]/.test(inner) && !/[\\/]/.test(inner)
}

function loadsAssemblyOnly({ head, args }) {
  if (head !== 'add-type') return false
  const rest = args.map(unquote)
  const at = rest.findIndex((arg) => /^-a(?:s(?:s(?:e(?:m(?:b(?:l(?:y(?:n(?:a(?:m(?:e)?)?)?)?)?)?)?)?)?)?)?$/i.test(arg))
  if (at < 0) return false
  const left = rest.filter((_, i) => i !== at)
  return left.join(' ').split(/[\s,]+/).filter(Boolean).every((name) => /^[A-Za-z][\w.]*$/.test(name))
}

function startedInterpreter(args) {
  const named = psFlagValues(args, ['-filepath', '-path'])
  const target = named[0] ?? args.find((arg) => !arg.startsWith('-'))
  return target && LAUNCHED_INTERPRETERS.test(bareName(target).replace(/\.(?:exe|cmd|bat)$/, '')) ? unquote(target) : null
}

// 目录是变量、末段是字面量的路径（"$JAVA_HOME/bin/java"），命令名其实看得见
const VISIBLE_TAIL = /^["']?\$\{?\w+\}?[^$`"'*?]*[\\/][\w.+-]+["']?$/

function inlineCodeReasons(command, reasons, dialect, unknownHead = () => true) {
  const parts = splitSegments(command, dialect)
  parts.forEach((part, index) => {
    const segment = part.text
    if (!segment.trim()) return
    const firstLine = segment.split('\n')[0]
    const prev = parts[index - 1]
    const piped = prev?.sep === '|'
    const heredoc = /(?:^|\s)<<(?:<|-?\s*['"]?[A-Za-z_])/.test(firstLine)
    const word = headWord(segment, dialect)
    const cmd = commandOf(firstLine, dialect)
    const launched = launchedInterpreter(cmd.head, cmd.args)
    const kind = interpreterKind(launched.head)
    if (kind && (piped || heredoc)) {
      const source = interpreterSource(kind, launched.args)
      if (source === 'stdin' || source === 'none') reasons.push(STDIN_CODE(launched.head))
    }
    if ((cmd.head === 'mshta' || cmd.head === 'rundll32') && cmd.args.some((arg) => SCRIPT_URL.test(arg) || /\bjavascript:/i.test(arg))) reasons.push(INLINE_CODE(cmd.head))
    if (cmd.head === 'mshta' && cmd.args.some((arg) => HTTP_URL.test(arg))) reasons.push(NETWORK_EXEC)
    if (cmd.head === 'wmic' && /\bprocess\b.*\bcall\b.*\bcreate\b/i.test(cmd.args.map(bare).join(' '))) reasons.push('用 wmic process call create 启动外部进程，砚无法检查其中的操作')
    if (dialect === 'posix') {
      if (cmd.head === 'eval') reasons.push('eval 动态拼出并执行命令，砚无法检查其中的操作')
      if ((cmd.head === 'source' || cmd.head === '.') && /^["']?(?:<\(|\/dev\/stdin|\/dev\/fd\/|\/proc\/self\/fd\/)/.test(word.next)) reasons.push(STDIN_CODE(cmd.head))
      if (hiddenPosixHead(word.raw) && !VISIBLE_TAIL.test(word.raw) && (!/^["']?\$/.test(word.raw) || unknownHead(segment))) reasons.push(HIDDEN_COMMAND(word.raw))
    } else if (dialect === 'cmd') {
      if (/\^|%[^%\s]+%|![^!\s]+!/.test(word.raw)) reasons.push(HIDDEN_COMMAND(word.raw))
    } else {
      const callOperator = prev?.sep === '&' && (!prev.text.trim() || /[=(|;{]\s*$/.test(prev.text))
      const raw = String(segment).trimStart().split('\n')[0]
      const first = raw.match(SEGMENT_TOKEN)?.[0] ?? ''
      if (callOperator && psCallTarget(first)) reasons.push(`PowerShell 用 & 调用拼出来的命令（${first.slice(0, 80)}），砚无法判断实际执行的命令`)
      if (/^\.\s*[($]/.test(raw) && !/^\.\s*\$psscriptroot\b/i.test(raw)) reasons.push(`PowerShell 用 . 调用拼出来的命令（${raw.slice(0, 80)}），砚无法判断实际执行的命令`)
      if (word.raw.includes('`')) reasons.push(HIDDEN_COMMAND(word.raw))
      if (PS_DYNAMIC_HEADS.has(cmd.head) && !loadsAssemblyOnly(cmd)) reasons.push(`PowerShell 动态执行代码（${PS_DYNAMIC_HEADS.get(cmd.head)}），砚无法检查其中的操作`)
      if (PS_ALIAS_HEADS.has(cmd.head)) reasons.push('定义命令别名，可能把危险命令换个名字执行')
      if (PS_START_HEADS.has(cmd.head)) {
        const started = startedInterpreter(cmd.args)
        if (started) reasons.push(`用 Start-Process 另起解释器（${started}），砚无法检查其中的操作`)
      }
      const call = PS_DYNAMIC_CALLS.exec(segment.replace(/`(?=[A-Za-z.\[\]:])/g, ''))
      if (call) reasons.push(`PowerShell 直接调用 .NET 读写、删除或执行代码（${call[0]}），砚无法检查其中的操作`)
    }
  })
}

const MOVE_HEADS = new Set(['mv', 'move', 'ren', 'move-item', 'mi', 'rename-item', 'rni'])
const PS_MOVE_VALUED = /^-(?:destination|newname|filter|include|exclude|credential)$/i

function moveSources({ head, args }) {
  const plain = args.filter((arg) => !/^\d?[<>]/.test(arg))
  if (['move-item', 'mi', 'rename-item', 'rni'].includes(head)) {
    const flagged = psFlagValues(plain, ['-path', '-literalpath', '-lp', '-pspath'])
    if (flagged.length) return flagged.flatMap((value) => value.split(',').filter(Boolean))
    for (let i = 0; i < plain.length; i++) {
      if (PS_MOVE_VALUED.test(plain[i])) { i += 1; continue }
      if (!plain[i].startsWith('-')) return plain[i].split(',').filter(Boolean)
    }
    return []
  }
  const flag = head === 'mv' ? /^-/ : /^(?:-|\/[a-z]$)/i
  const positional = []
  let targetDir = false
  let rest = false
  for (let i = 0; i < plain.length; i++) {
    const arg = plain[i]
    if (!rest && arg === '--') { rest = true; continue }
    if (!rest && (arg === '-t' || arg === '--target-directory' || arg === '-S' || arg === '--suffix')) { targetDir ||= arg.startsWith('-t') || arg === '--target-directory'; i += 1; continue }
    if (!rest && arg.startsWith('--target-directory=')) { targetDir = true; continue }
    if (!rest && flag.test(arg)) continue
    positional.push(arg)
  }
  if (head === 'ren') return positional.slice(0, 1)
  return targetDir ? positional : positional.slice(0, -1)
}

const ROOT_REMOVAL = (target) => `删除、移动或改名整个项目目录（或它的上级目录）：${target}`
const EXPRESSION_REMOVAL = (raw) => `删除或移动的目标是表达式或命令替换（${raw}），砚无法判断会删到哪里`

function removalTargets(segment, cmd) {
  if (MOVE_HEADS.has(cmd.head)) return moveSources(cmd)
  const found = findDeleteRoots(cmd)
  if (found) return found.filtered ? [] : found.roots
  if ((DELETE_HEADS.has(cmd.head) && isRecursiveDelete(cmd))) return deleteTargets(deleteCommand(segment))
  return []
}

const TEMP_ASSIGNMENT = /^([A-Za-z_]\w*)=(.+)$/
const TEMP_REFERENCE = /^(?:\$(\w+)|\$\{(\w+)\})((?:\/[\w-][\w.-]*)*)$/
const TEMP_ABSOLUTE = /^(?:[a-z]:)?\/[\p{L}\p{N}_ ./-]+$/iu

function tempAssignment(text, sep) {
  const match = TEMP_ASSIGNMENT.exec(text)
  if (!match || ![';', '\n', '&&'].includes(sep)) return null
  const [, name, rhs] = match
  if (/^(?:_|PWD|HOME|TEMP|TMP|TMPDIR|IFS|RANDOM|SRANDOM|SECONDS|UID|EUID|BASH\w*|LINENO|EPOCH\w*)$/i.test(name)) return null
  const quoted = rhs.startsWith('"') && rhs.endsWith('"')
  const value = quoted ? rhs.slice(1, -1) : rhs
  // mktemp 失败后变量为空，分号后的 "$dir/data" 会指向 /data。只在成功分支推断。
  if (value === '$(mktemp -d)') {
    const parent = (process.env.TMPDIR || '/tmp').replace(/\\/g, '/')
    if (sep !== '&&' || !TEMP_ABSOLUTE.test(parent)) return { name, root: null }
    // 随机目录名未知，只用单层占位符检查其所在目录，不执行命令。
    return { name, root: parent + '/<mktemp>', generated: true }
  }
  const cyg = /^\$\(cygpath\s+-m\s+("?)(\$\w+|\$\{\w+\})\1\)(\/.+)$/.exec(value)
  const ref = TEMP_REFERENCE.exec(cyg ? cyg[2] + cyg[3] : value)
  if (ref) {
    const key = ref[1] ?? ref[2]
    if (!['TEMP', 'TMP'].includes(key) || !process.env[key] || !ref[3]) return null
    const parent = process.env[key].replace(/\\/g, '/')
    if (!TEMP_ABSOLUTE.test(parent) || (cyg && !cyg[1] && /\s/.test(parent))) return null
    return { name, root: parent + ref[3], fallback: cyg ? ref[3] : null, checked: sep === '&&' }
  }
  if ((!quoted && /\s/.test(value)) || !TEMP_ABSOLUTE.test(value) || !isInside(normalizePath(value), [normalizePath(tmpdir())])) return null
  return { name, root: value }
}

// 删除和写入只在取目标时查同一套顺序作用域，不改写命令文本或嵌套脚本。
function pathSegments(parts, depth, dialect) {
  if (depth || dialect !== 'posix') return parts
  let binding
  for (const [index, part] of parts.entries()) {
    const text = part.text.trim()
    if (!text) continue
    if (!binding) {
      if (/^set\s+-[euo]+(?:\s+pipefail)?$/.test(text) && [';', '\n', '&&'].includes(part.sep)) continue
      binding = tempAssignment(text, part.sep)
      if (!binding) break
      continue
    }
    // 分词器在 2>&1 的 & 处分段。
    if (text === ')' || (text === '1' && parts[index - 1].text.endsWith('2>'))) continue
    const simple = /^\(?\s*(?:rm|mkdir|touch|echo|sleep|pwsh|node|env|cat|tee|printf)\s/.test(text)
    // printf -v 和 %n 能回写变量，仅接受静态、无副作用的格式串。
    const unsafePrintf = /^\(?\s*printf\s/.test(text) && !/^\(?\s*printf\s+(['"]?)(?:[\w.\\]|%[sd])+\1(?=\s|>)/.test(text)
    const mutates = /`|\$\(|\$\[|\$\{(?!\w+\})|<<|\\\n/.test(text) || unsafePrintf
    if (!simple || mutates) binding = { name: binding.name, root: null }
    part.temp = binding
    if (part.sep !== '&&') {
      if (binding.generated) binding = { name: binding.name, root: null }
      else if (binding.checked) binding = { ...binding, checked: false }
    }
  }
  return parts
}

function tempTarget(raw, binding) {
  if (!binding) return null
  const text = String(raw)
  const quoted = text.startsWith('"') && text.endsWith('"')
  const match = TEMP_REFERENCE.exec(quoted ? text.slice(1, -1) : text)
  if (!match || (match[1] ?? match[2]) !== binding.name) return null
  if (!binding.root || (!quoted && /\s/.test(binding.root))) return undefined
  return binding.root + match[3]
}

function mkdirArgs(segment, cmd, binding) {
  if (!binding?.root || cmd.head !== 'mkdir' || !/^mkdir\s/.test(segment.trim()) || !segment.includes('/{')) return cmd
  const args = shellWords(segment).slice(1).flatMap((word) => {
    const group = /^("[^"]+"|[^"']+)\/\{([\w-]+(?:,[\w-]+)+)\}$/.exec(word)
    if (!group || !tempTarget(group[1], binding)) return tokens(word)
    return group[2].split(',').map((child) => '"' + unquote(group[1]) + '/' + child + '"')
  })
  return { ...cmd, args }
}

// 跟随 cd 判断：递归删除或移动的对象是项目目录本身或它的上级时，整个项目会从原处消失
function projectRootRemovals(command, cwd, depth = 0, scope, dialect = 'posix') {
  if (depth > MAX_SHELL_DEPTH) return [SHELL_TOO_DEEP]
  const root = canonicalRoot(String(cwd || process.cwd()))
  const out = []
  let base = scope ? scope.base : root
  const vars = scope?.vars ?? new Map()
  for (const part of pathSegments(splitSegments(command, dialect), depth, dialect)) {
    const segment = part.text.replace(/^\s*[({]+/, '')
    rememberVariables(segment, vars)
    const cmd = commandOf(segment)
    for (const raw of removalTargets(segment, cmd)) {
      const text = unquote(raw)
      if (/^\(|^\$\(|^`/.test(text)) { out.push(EXPRESSION_REMOVAL(shownTarget(raw))); continue }
      // 宽泛的删除目标已由 scanCommand 报告，这里不重复
      if (/[*?[]/.test(text) || (!MOVE_HEADS.has(cmd.head) && isBroadTarget(raw))) continue
      const target = resolveFrom(raw, base, vars, part.temp)
      if (typeof target === 'string' && target && (target === root || root.startsWith(target.endsWith('/') ? target : `${target}/`))) out.push(ROOT_REMOVAL(target))
    }
    const inner = nestedScript(segment, cmd)
    if (inner) out.push(...projectRootRemovals(inner, cwd, depth + 1, { base, vars: new Map(vars) }, encodedPowerShell(cmd) ? 'powershell' : dialectOf(cmd.head)))
    if (LOCATION_COMMANDS.has(cmd.head)) base = nextLocation(cmd, base)
  }
  return [...new Set(out)]
}

// 不加引号的 heredoc 正文里 $(…) 仍会执行
function heredocSubstitutions(live, bodies) {
  return [...substitutions(live), ...bodies.flatMap((item) => item.subs)]
}

function scanCommand(command, reasons, depth = 0, cwd = '', base = cwd, dialect = 'posix', budget = braceBudget()) {
  if (depth > MAX_SHELL_DEPTH) { reasons.push(SHELL_TOO_DEEP); return }
  const { live, bodies } = splitHeredocs(command, dialect)
  for (const inner of heredocSubstitutions(live, bodies)) scanCommand(inner, reasons, depth + 1, cwd, base, dialect, budget)
  for (const { run, file, body, dialect: inside } of bodies) {
    if (!run) continue
    const found = []
    scanCommand(body, found, depth + 1, cwd, base, inside, budget)
    reasons.push(...(file ? found.filter((reason) => !/^命令名来自变量|^PowerShell 动态执行代码/.test(reason)) : found))
  }
  const table = assignmentTable(dialect === 'posix' ? reduceSubstitutions(live) : live, dialect, budget)
  inlineCodeReasons(command, reasons, dialect, (segment) => {
    const heads = headVariants(segment, table, base, dialect)
    if (heads.limit) reasons.push(BRACE_LIMIT)
    const found = []
    for (const text of heads.texts) if (text !== segment) scanCommand(text, found, depth + 1, cwd, base, dialect, budget)
    reasons.push(...found)
    if (heads.known && heads.texts.length) return false
    const rest = heads.rest ?? segment.slice(segment.indexOf(heads.raw) + heads.raw.length)
    const guess = []
    if (depth >= MAX_SHELL_DEPTH) { reasons.push(SHELL_TOO_DEEP); return true }
    for (const name of ['git', 'bash', 'powershell', 'cmd', 'reg', 'schtasks', 'npm', ...(RM_FLAGS.test(rest) ? ['rm'] : [])]) scanCommand(`${name}${rest}`, guess, depth + 1, cwd, base, dialect, budget)
    return guess.length > 0
  })
  for (const { text: segment, upstream, expanded } of commandForms(pipedSegments(live, dialect), dialect, budget, reasons)) {
    if (expanded) commandRuleReasons(segment, dialect, reasons)
    const cmd = commandOf(segment, dialect)
    const hit = recursiveDeleteTarget(cmd, cwd, base)
    if (hit) reasons.push(isBroadTarget(hit) ? `递归删除大范围目录：${hit}` : `${OUTSIDE_WIPE_REASON}${hit}`)
    if (cmd.stdinArgs && isRecursiveDelete(cmd)) reasons.push('递归删除的目标来自管道输入，砚无法判断范围')
    const piped = pipedDeleteReason(cmd, upstream, cwd, base)
    if (piped) reasons.push(piped)
    if (POWER_COMMANDS.has(cmd.head)) reasons.push('关机或重启')
    const encoded = encodedPowerShell(cmd)
    if (encoded === '') reasons.push('PowerShell 编码命令无法解读，砚无法检查其中的操作')
    else if (encoded !== null) {
      const inner = []
      scanCommand(encoded, inner, depth + 1, cwd, base, 'powershell', budget)
      if (inner.length) reasons.push(...inner, `PowerShell 编码命令，解码后为：${encoded.slice(0, 300)}`)
    }
    const wrapped = shellBody(segment)
    if (wrapped) scanCommand(unwrapShellBody(wrapped), reasons, depth + 1, cwd, base, dialectOf(cmd.head), budget)
    if (dialect === 'cmd') {
      const ctrl = cmdControlBody(segment)
      if (ctrl) scanCommand(ctrl, reasons, depth + 1, cwd, base, 'cmd', budget)
    }
    if (dialect === 'powershell') {
      for (const block of psScriptBlocks(segment)) scanCommand(block, reasons, depth + 1, cwd, base, 'powershell', budget)
    }
    for (const sub of findExecCommands(cmd)) scanCommand(sub.command, reasons, depth + 1, cwd, base, sub.dialect, budget)
  }
  commandRuleReasons(command, dialect, reasons)
  downloadRunReasons(command, reasons, dialect)
}

function commandRuleReasons(command, dialect, reasons) {
  const ruleSource = ruleText(command, dialect)
  for (const rule of COMMAND_RULES) {
    if (!rule.re.test(ruleSource)) continue
    if (rule === FORCE_PUSH && dialect === 'posix' && !rule.re.test(withoutApprovalExample(ruleSource))) continue
    reasons.push(rule.label)
  }
}

const DELETE_HEADS = new Set(['rm', 'rmdir', 'rd', 'del', 'erase', 'remove-item', 'ri', 'robocopy'])
const SHALLOW_SAFE_DELETES = new Set(['rm', 'rmdir', 'rd', 'robocopy'])
const PS_DELETE_PATH = new Set(['-path', '-literalpath', '-lp', '-pspath'])
const PS_DELETE_VALUED = new Set(['-include', '-exclude', '-filter', '-credential', '-stream'])
const COMMON_TOP_DIRS = new Set(['bin', 'boot', 'data', 'dev', 'etc', 'home', 'lib', 'media', 'mnt', 'opt', 'proc', 'program files', 'program files (x86)', 'programdata', 'root', 'run', 'sbin', 'srv', 'sys', 'tmp', 'users', 'usr', 'var', 'volumes', 'windows'])
const DISK_WIPE = /\b(?:mkfs(?:\.\w+)?|diskpart|format-volume|clear-disk|initialize-disk|remove-partition)\b|\bdd\s+[^;&|\n]*\bof=\/dev\/|\bformat(?:\.com)?\s+[a-z]:/i
const TARGET_TOKEN = /\$\((?:[^()]|\([^()]*\))*\)|`[^`]*`|\$\{([^}]*)\}|\$env:([A-Za-z_]\w*)|\$([A-Za-z_]\w*|\d|[@*?#])|%([A-Za-z_]\w*)%|!([A-Za-z_]\w*)!/gi
const DIRECTORY_PRINTERS = /^\s*(?:pwd|git\s+rev-parse\s+--show-toplevel|get-location|\(get-location\)\.path)\s*$/i
const BASE_VALUE = Symbol('base')

function shellWords(segment, escapes = true) {
  const words = []
  let word = ''
  let quote = null
  let has = false
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]
    if (quote) {
      word += ch
      if (escapes && ch === '\\' && quote === '"' && i + 1 < segment.length) { word += segment[++i]; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') { quote = ch; word += ch; has = true; continue }
    // $(...) 与反引号里的空格不分词，否则「目标只来自命令替换」的判定会被拆散
    if ((ch === '$' && segment[i + 1] === '(') || ch === '`') {
      const end = substitutionEnd(segment, i)
      word += segment.slice(i, end)
      has = true
      i = end - 1
      continue
    }
    if (/\s/.test(ch)) {
      if (has) words.push(word)
      word = ''
      has = false
      continue
    }
    word += ch
    has = true
  }
  if (has) words.push(word)
  return words
}

function substitutionEnd(text, start) {
  if (text[start] === '`') {
    const close = text.indexOf('`', start + 1)
    return close < 0 ? text.length : close + 1
  }
  let depth = 0
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return i + 1
  }
  return text.length
}

function deleteCommand(segment, dialect = 'posix') {
  const parts = shellWords(stripGrouping(segment), dialect === 'posix')
  const { start, stdinArgs } = commandStart(parts)
  return { head: bareName(parts[start]), args: parts.slice(start + 1), stdinArgs }
}

function deleteTargets({ head, args }, dialect = 'posix') {
  const plain = args.filter((arg) => !/^\d?[<>]/.test(arg))
  if (head === 'robocopy') {
    if (!isRecursiveDelete({ head, args })) return []
    const pos = plain.filter((arg) => !/^-/.test(arg) && !WINDOWS_SINGLE_SWITCH.test(arg) && !ROBOCOPY_SWITCH.test(arg))
    return pos[1] ? [pos[1]] : []
  }
  const hasPsFlags = plain.some((arg) => PS_DELETE_PATH.has(arg.toLowerCase()) || PS_DELETE_VALUED.has(arg.toLowerCase()) || PS_PATH_COLON.test(arg))
  if (head === 'remove-item' || head === 'ri' || dialect === 'powershell' || hasPsFlags) {
    const out = []
    for (let i = 0; i < plain.length; i++) {
      const lower = plain[i].toLowerCase()
      const colon = PS_PATH_COLON.exec(plain[i])
      if (colon) { out.push(colon[1]); continue }
      if (PS_DELETE_PATH.has(lower)) { if (plain[i + 1] !== undefined) out.push(plain[++i]); continue }
      if (PS_DELETE_VALUED.has(lower)) { i += 1; continue }
      if (/^-/.test(plain[i]) || (dialect !== 'powershell' && isWindowsDeleteFlag(plain[i], head)) || (['del', 'erase', 'rd', 'rmdir'].includes(head) && /^\/[a-z]$/i.test(plain[i]))) continue
      out.push(...plain[i].split(',').filter(Boolean))
    }
    return out
  }
  let rest = false
  return plain.flatMap((arg) => {
    if (arg === '--') { rest = true; return [] }
    if (rest) return [arg]
    const colon = PS_PATH_COLON.exec(arg)
    if (colon) return [colon[1]]
    return isWindowsDeleteFlag(arg, head) ? [] : [arg]
  })
}

const UNKNOWN_VALUE = Symbol('unknown')

function plainSubstitution(body, temp) {
  if (/[\n;&|<>]/.test(body.replace(/2>\/dev\/null/g, ''))) return null
  const [head, ...args] = shellWords(reduceSubstitutions(body.trim(), temp)).filter((word) => word !== '2>/dev/null')
  const plain = args.filter((arg) => !/^-/.test(arg))
  if (head === 'cygpath') return plain.length === 1 && args.every((arg) => plain.includes(arg) || /^-[amuwls]+$/.test(arg)) ? plain[0] : null
  if (head === 'realpath' || head === 'which' || (head === 'command' && args[0] === '-v')) return plain.length === 1 ? plain[0] : null
  if (head === 'date') return args.every((arg) => !/[$`\\/]/.test(arg)) ? 'date' : null
  if (temp && head === 'mktemp' && args.every((arg) => /^-(?:d|q|u|t)$/.test(arg) || !/[\\/$`]/.test(arg)) && !args.includes('-p')) {
    return plain.length && !args.includes('-t') ? plain[0] : `${tmpdir().replace(/\\/g, '/')}/mktemp`
  }
  return null
}

function reduceSubstitutions(text, temp = false) {
  if (!text.includes('$(')) return text
  let out = ''
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote === "'") { out += ch; if (ch === "'") quote = null; continue }
    if (ch === '\\' && i + 1 < text.length) { out += ch + text[++i]; continue }
    if (ch === '"') quote = quote ? null : '"'
    else if (ch === "'" && !quote) quote = "'"
    else if (ch === '$' && text[i + 1] === '(' && text[i + 2] !== '(') {
      const end = substitutionEnd(text, i)
      const value = text[end - 1] === ')' ? plainSubstitution(text.slice(i + 2, end - 1), temp) : null
      if (value !== null) { out += quote || !/\s/.test(value) ? unquote(value) : value; i = end - 1; continue }
    }
    out += ch
  }
  return out
}

// 名字 → 命令里给它赋过的每一个值（原文）。不看先后与分支，任何一个值危险都算
const DYNAMIC_VARIABLE = /^(?:_|PWD|IFS|RANDOM|SRANDOM|SECONDS|UID|EUID|BASH\w*|LINENO|EPOCH\w*)$/
const variableKey = (name, dialect) => (dialect === 'posix' ? name : `ps:${name.toLowerCase()}`)

// 这一段执行后，哪些变量的值不再可信；null 表示全部
function clobbered(segment, dialect) {
  if (dialect !== 'posix') return []
  const { head, args } = commandOf(segment, dialect)
  if (head === 'eval' || head === 'source' || head === '.') return null
  if (head === 'printf') return args[0] === '-v' ? [unquote(args[1])] : /%n/.test(args[0] ?? '') ? null : []
  return ['unset', 'read', 'mapfile', 'readarray'].includes(head) ? args.map(unquote).filter((arg) => /^\w+$/.test(arg)) : []
}

// 列表声明本身不读写文件。第一次在检查位置取值时才展开，同一轮扫描复用结果。
function braceLoop(words, budget) {
  let cached
  return () => {
    if (cached !== undefined) return cached
    const items = []
    for (const word of words) {
      let values = expandBraces(word, budget)
      // 超长纯数字范围仍是一个普通路径段。保留外侧路径，不能把 /$i 或 $i/../.. 当成安全目标。
      if (!values && /^\{-?\d+\.\.-?\d+(?:\.\.-?\d+)?\}$/.test(word)) values = [word]
      if (!values || items.length + values.length > LOOP_VALUES_MAX) return (cached = null)
      items.push(...values)
    }
    return (cached = items)
  }
}

function assignmentTable(command, dialect, budget) {
  const table = new Map()
  const add = (name, value) => { const key = variableKey(name, dialect); table.set(key, [...(table.get(key) ?? []), DYNAMIC_VARIABLE.test(name) ? '$(' : value]) }
  if (dialect === 'cmd') return table
  for (const { text, sep } of splitSegments(command, dialect)) {
    if (sep === '&' || sep === '|') continue
    const segment = stripGrouping(text).trim()
    const ps = /^\$([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(segment)
    if (ps) { if (dialect === 'powershell') add(ps[1], ps[2].trim()); continue }
    const words = tokens(segment, dialect)
    const loop = words.indexOf('for')
    if (loop >= 0 && loop < 2 && words[loop + 2] === 'in') {
      const list = words.slice(loop + 3)
      const name = words[loop + 1]
      if (dialect === 'posix' && budget && list.some((word) => word.includes('{'))) add(name, braceLoop(list, budget))
      else for (const word of list) add(name, word)
      continue
    }
    for (const word of words) {
      if (/^(?:export|local|readonly|declare|typeset|then|do|else|if|while|-\w+)$/.test(word)) continue
      const match = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(word)
      if (!match) break
      add(match[1], match[2])
    }
  }
  return table
}

const VALUE_REFERENCE = /\$env:([A-Za-z_]\w*)|\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/i
const VALUES_MAX = 12
const LOOP_VALUES_MAX = 256

function valuesOf(name, table, base, depth = 0, state = {}) {
  const key = name.toLowerCase()
  if (key === 'pwd') return [base ?? undefined]
  const list = table.get(name) ?? table.get(`ps:${key}`)
  if (list) {
    if (depth > 4) return [undefined]
    const values = new Set()
    for (const entry of list) {
      const loop = typeof entry === 'function'
      if (loop) state.loop = true
      const items = loop ? entry() : [entry]
      if (loop && items) state.visits = (state.visits ?? 0) + items.length
      if (!items || state.visits > LOOP_VALUES_MAX) {
        state.limit = true
        return [undefined]
      }
      for (const item of items) {
        for (const value of expandValues(item, table, base, depth + 1, state)) values.add(value)
        if (state.limit || (state.loop && values.size > LOOP_VALUES_MAX)) { state.limit = true; return [undefined] }
      }
    }
    return [...values].slice(0, state.loop ? LOOP_VALUES_MAX : VALUES_MAX)
  }
  if (key === 'home' || key === 'userprofile') return [homedir()]
  const env = Object.keys(process.env).find((k) => k.toLowerCase() === key)
  return [env ? process.env[env] : undefined]
}

function expandValues(raw, table, base, depth = 0, state = {}) {
  const text = String(raw)
  if (/^'[^']*'$/.test(text)) return [text.slice(1, -1)]
  let open = [text.replace(/^~(?=[\\/]|$)/, () => homedir()).replace(/"/g, '')]
  for (let round = 0; round < 6 && open.some((item) => item !== undefined && VALUE_REFERENCE.test(item)); round++) {
    open = [...new Set(open.flatMap((item) => {
      const match = item === undefined ? null : VALUE_REFERENCE.exec(item)
      if (!match) return [item]
      const name = match[1] ?? match[2] ?? match[3]
      const values = valuesOf(name, table, base, depth, state)
      const loop = table.get(name)?.some((entry) => typeof entry === 'function')
      return values.map((value) => {
        if (value === undefined) return undefined
        // 同一次迭代里的 $i/$i 只有 N 种取值，不是 N² 种。
        if (loop) return item.replace(new RegExp(VALUE_REFERENCE.source, 'gi'), (ref, ps, braced, plain) => (ps ?? braced ?? plain) === name ? value : ref)
        return item.slice(0, match.index) + value + item.slice(match.index + match[0].length)
      })
    }))]
    if (state.loop && open.length > LOOP_VALUES_MAX) { state.limit = true; return [undefined] }
    if (!state.loop) open = open.slice(0, VALUES_MAX)
  }
  return open.map((item) => {
    const text = item === undefined ? undefined : expandEnv(item)
    return text === undefined || /[$`]|^\(|%\w+%|!\w+!/.test(text) ? undefined : text
  })
}

// 一般变量仍按原上限推演；含花括号循环的目标不能截去后面的组合。
function valueScopes(raw, table, base, vars, settled, writing = false) {
  const state = {}
  const names = [...new Set([...String(raw).matchAll(new RegExp(VALUE_REFERENCE.source, 'gi'))].map((m) => m[1] ?? m[2] ?? m[3]))].filter((name) => table.has(name) || table.has(`ps:${name.toLowerCase()}`))
  let scopes = [vars]
  for (const name of names) {
    // 还没赋值、被 unset 或改写过的变量可能是空的，连同已知的值一起检查
    const values = [...valuesOf(name, table, base, 0, state), ...(settled.has(name) || table.has(`ps:${name.toLowerCase()}`) ? [] : [undefined])]
    if (state.limit || (state.loop && scopes.length * values.length > LOOP_VALUES_MAX)) return null
    const key = writing ? name : name.toLowerCase()
    scopes = scopes.flatMap((scope) => values.flatMap((value) => {
      if (writing) return [new Map(scope).set(key, value ?? null)]
      return value === undefined ? [scope, new Map(scope).set(key, UNKNOWN_VALUE)] : [new Map(scope).set(key, value)]
    })).slice(0, state.loop ? LOOP_VALUES_MAX : VALUES_MAX * 2)
  }
  return [...new Set(scopes)]
}

// 命令名是变量时，把能算出来的值代回去再检查
function headVariants(segment, table, base, dialect) {
  if (dialect !== 'posix') return { texts: [segment], raw: '', known: true }
  const { raw } = headWord(segment, dialect)
  const name = /^"?\$\{?([A-Za-z_]\w*)\}?"?$/.exec(raw)?.[1]
  if (!name) return { texts: [segment], raw, known: !/^["']?\$/.test(raw) }
  const state = {}
  const values = valuesOf(name, table, base, 0, state)
  const at = segment.indexOf(raw)
  const texts = values.filter((value) => value !== undefined).map((value) => segment.slice(0, at) + (raw.startsWith('"') ? `"${value}"` : value) + segment.slice(at + raw.length))
  return { texts, raw, limit: state.limit, known: values.every((value) => value !== undefined), rest: segment.slice(at + raw.length) }
}

const RM_FLAGS = /(?:^|\s)(?:-(?=[a-zA-Z]*[rR])[rRfdvIi]+|--recursive)(?=\s|$)/

function assignedVariables(command) {
  const vars = new Map()
  const text = String(command ?? '')
  for (const match of text.matchAll(/(?:^|[\s;&|(])\$?([A-Za-z_]\w*)\s*=\s*["']?(\$\(([^()]*)\)|`([^`]*)`|\$\{?pwd\}?\b|\(get-location\)(?:\.path)?)/gi)) {
    const body = match[3] ?? match[4]
    if (body === undefined || DIRECTORY_PRINTERS.test(body)) vars.set(match[1].toLowerCase(), BASE_VALUE)
  }
  for (const match of text.matchAll(/(?:^|[\s;&|(])\$?([A-Za-z_]\w*)\s*=\s*(?:"([^"$`]*)"|'([^']*)'|([^\s;&|$`'"()]+))/g)) {
    const name = match[1].toLowerCase()
    if (!vars.has(name)) vars.set(name, match[2] ?? match[3] ?? match[4] ?? '')
  }
  return vars
}

function variableText(name, base, vars) {
  const lower = String(name).toLowerCase()
  if (lower === 'pwd') return base ?? undefined
  if (vars.has(lower)) {
    const value = vars.get(lower)
    if (value === UNKNOWN_VALUE) return undefined
    return value === BASE_VALUE ? base ?? undefined : value
  }
  if (lower === 'home' || lower === 'userprofile') return homedir()
  if (/^\d$|^[@*?#]$/.test(lower)) return undefined
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === lower)
  return key ? process.env[key] : undefined
}

function expandTarget(raw, base, vars) {
  const unquoted = String(raw ?? '').replace(/["']/g, '')
  if (/^\\+$/.test(unquoted)) return { path: '/', unknown: false }
  const text = unquoted.replace(/^~(?=[\\/]|$)/, homedir())
  let unknown = false
  let subst = false
  let tail = null
  const path = text.replace(TARGET_TOKEN, (match, braced, psName, plain, cmdName, cmdDelayed, offset) => {
    let value
    if (match.startsWith('$(') || match.startsWith('`')) {
      const body = match.startsWith('`') ? match.slice(1, -1) : match.slice(2, -1)
      value = DIRECTORY_PRINTERS.test(body) ? base ?? undefined : undefined
      if (value === undefined) subst = true
    } else if (braced !== undefined) {
      const parts = /^([A-Za-z_]\w*|\d|[@*])(:?[?+\-=])?(.*)$/.exec(braced)
      value = variableText(parts?.[1] ?? braced, base, vars)
      if (value === undefined && parts?.[2]?.includes('?')) value = 'guarded'
      else if (value === undefined && parts?.[2] && /[-=]/.test(parts[2]) && parts[3]) value = parts[3]
    } else {
      value = variableText(psName ?? plain ?? cmdName ?? cmdDelayed, base, vars)
    }
    if (value !== undefined) return String(value)
    if (!unknown) {
      const before = text.slice(0, offset)
      const after = text.slice(offset + match.length).replace(TARGET_TOKEN, '')
      tail = /(?:[\\/]|^[a-z]:)$/i.test(before) && /^[\\/]*\*?$/.test(after) ? before : null
    }
    unknown = true
    return ''
  })
  return { path, unknown, subst, tail, onlySubst: subst && !text.replace(TARGET_TOKEN, '').trim() }
}

function normalizeCritical(raw) {
  let text = String(raw ?? '').replace(/\\/g, '/').trim()
  if (/^\/{2,}[?.]\/+volume\{/i.test(text)) return { volume: true }
  text = text.replace(/^\/\/(?:localhost|127\.0\.0\.1|\.)\/([a-z])\$(?=\/|$)/i, '$1:')
  text = normalizePath(text)
  if (/^[a-z]:$/.test(text)) text += '/'
  return { path: text }
}

function splitGlob(path) {
  const segments = path.split('/')
  const at = segments.findIndex((segment) => /[*?[]/.test(segment))
  if (at < 0) return { folder: path, glob: false, narrowFileGlob: false }
  const folder = segments.slice(0, at).join('/')
  const pattern = segments[at]
  // 非递归 rm 配合带具体前后缀的单层文件通配（如 ./*.tmp）不会删目录也不会清空整层
  const narrowFileGlob = at === segments.length - 1 && !/^(?:\*+|\*\.\*|\.\*|\?+)$/.test(pattern) && !pattern.includes('**')
  return { folder: folder || (path.startsWith('/') ? '/' : '.'), glob: true, narrowFileGlob }
}

function absoluteFrom(folder, base) {
  if (isAbsolutePath(folder)) return folder
  if (base === null || base === undefined) return null
  return `${String(base).replace(/\\/g, '/').replace(/\/+$/, '')}/${folder}`
}

function comparable(path) {
  const normalized = normalizePath(path)
  const physical = physicalPath(normalized)
  return [...new Set([normalized, physical].flatMap(windowsAliases).map((p) => (p.length > 1 && !/^[a-z]:\/$/.test(p) ? p.replace(/\/+$/, '') : p)))]
}

function ancestorOrEqual(parent, child) {
  if (!parent || !child) return false
  if (parent === child) return true
  const prefix = parent.endsWith('/') ? parent : `${parent}/`
  return child.startsWith(prefix)
}

function isRootPath(path) {
  return path === '/' || path === '' || /^[a-z]:\/?$/.test(path)
}

function topLevelName(path) {
  const match = /^(?:[a-z]:)?\/([^/]+)$/.exec(path)
  return match ? match[1] : null
}

function criticalKind(abs, cwd, restricted, shallow) {
  const forms = comparable(abs)
  if (forms.some(isRootPath)) return '盘根或文件系统根'
  const top = shallow ? null : forms.map(topLevelName).find(Boolean)
  if (restricted) return top && COMMON_TOP_DIRS.has(top) ? '顶层目录' : null
  if (top) return '顶层目录'
  if (forms.some((p) => /^[a-z]:\/users\/[^/]*~\d+$/.test(p))) return '用户目录'
  const homes = comparable(homedir())
  if (forms.some((p) => homes.some((home) => ancestorOrEqual(p, home)))) return '用户目录'
  const cwds = cwd ? comparable(cwd) : []
  if (forms.some((p) => cwds.some((dir) => ancestorOrEqual(p, dir)))) return '工作目录或其上级'
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.inkstone', 'pi-agent')
  const dataDir = process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
  const data = [join(homedir(), '.inkstone'), join(homedir(), '.pi', 'agent'), agentDir, dataDir].flatMap(comparable)
  if (forms.some((p) => data.some((dir) => ancestorOrEqual(p, dir)))) return '砚与 pi 的数据目录'
  return null
}

function criticalTarget(raw, { base, cwd, vars, recursive, head, temp }) {
  const shown = shownTarget(String(raw).replace(/["']/g, '')) || String(raw)
  const resolved = tempTarget(raw, temp)
  // cygpath 失败时后缀仍会保留，删除整个变量可能退化成删除 /test。
  if (temp?.fallback && !temp.checked && resolved === temp.root) {
    const fallback = criticalTarget(temp.fallback, { base, cwd, vars, recursive, head })
    if (fallback) return `${fallback}（cygpath 失败时 ${shown} 的值）`
  }
  const expanded = expandTarget(resolved ?? raw, base, vars)
  if (expanded.onlySubst) return recursive ? `删除的目标只来自命令替换，无法检查：${shown}` : null
  const checks = []
  if (expanded.unknown && expanded.tail) checks.push({ text: expanded.tail, restricted: false, glob: true })
  checks.push({ text: expanded.path, restricted: expanded.unknown, glob: false })
  for (const check of checks) {
    if (!check.text.trim()) continue
    const normalized = normalizeCritical(check.text)
    if (normalized.volume) return `删除用卷 GUID 表示的路径，无法确定在哪个盘：${shown}`
    const { folder, glob, narrowFileGlob } = splitGlob(normalized.path)
    const shallow = !recursive && ((!glob && !check.glob) || (narrowFileGlob && !check.glob))
    if (shallow && SHALLOW_SAFE_DELETES.has(head)) continue
    const abs = absoluteFrom(folder, base)
    if (abs === null) {
      if (!shallow && (folder === '.' || folder === '')) return `切换目录后清空当前目录，无法确定位置：${shown}`
      continue
    }
    const kind = criticalKind(abs, cwd, check.restricted, shallow)
    if (kind) return `删除关键位置（${kind}）：${shown}`
  }
  return null
}

function pipedCriticalTargets(cmd, targets, upstream, recursive) {
  if (upstream === null || cmd.stdinArgs || targets.length) return []
  const listing = listingTargets(upstream)
  if (!listing || listing.filtered || (!recursive && !listing.recursive)) return []
  return listing.targets.map((target) => (listing.children ? `${target.replace(/[\\/]+$/, '')}/*` : target))
}

// 命令行装的技能不经过砚的内容审查，装上后下个会话就会加载，所以和砚自己的装卸一样必须由人批准
const SKILL_INSTALL_REASON = '从命令行安装技能，绕过砚的内容审查：'
// 值是会带进新内容的子命令，null 表示这个工具只做安装；list、find、check、remove 之类不问
const SKILL_INSTALLERS = new Map([
  ['skills', new Set(['add', 'a', 'install', 'i', 'experimental_install', 'update', 'upgrade', 'sync', 'experimental_sync'])],
  ['add-skill', null],
  ['openskills', new Set(['install', 'i', 'update'])],
  ['clawhub', new Set(['install', 'update'])],
  ['clawdhub', new Set(['install', 'update'])]
])
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'npm', 'pnpm', 'yarn', 'bun', 'corepack'])
const PACKAGE_RUN_WORDS = new Set(['exec', 'x', 'dlx', 'npm', 'pnpm', 'yarn'])
const RUNNER_SWITCHES = /^(?:-y|--yes|-q|--quiet|--silent|--no-install|--)$/

function packageName(word) {
  return bareName(word.replace(/^npm:/i, '')).replace(/(?:\.git)?(?:#.*)?$/, '').replace(/(.)@.*$/, '$1')
}

function skillInstallOf(tool, words) {
  const rest = words[0] === '--' ? words.slice(1) : words
  const actions = SKILL_INSTALLERS.get(tool)
  if (actions && !actions.has(rest.find((word) => !word.startsWith('-')))) return ''
  const end = rest.indexOf('--')
  const flags = end < 0 ? rest : rest.slice(0, end)
  if (flags.some((word) => word === '-h' || word === '--help')) return ''
  // 只有 skills 认 --list（列出仓库里的技能、不安装），别的工具会忽略它照样装
  if ((tool === 'skills' || tool === 'add-skill') && flags.some((word) => word === '-l' || word === '--list')) return ''
  return [tool, ...rest].join(' ')
}

function skillInstall({ head, args }) {
  const name = head.replace(/\.(?:cmd|ps1|bat)$/, '')
  const words = args.map(bare)
  if (SKILL_INSTALLERS.has(name)) return skillInstallOf(name, words)
  if (name === 'gh') return /^skills?$/.test(words[0]) && ['install', 'update'].includes(words[1]) && !words.includes('--help') ? ['gh', ...words].join(' ') : ''
  if (!PACKAGE_RUNNERS.has(name)) return ''
  for (let at = 0; at < words.length; at++) {
    const tool = words[at].startsWith('-') ? '' : packageName(words[at])
    const flag = words[at - 1] ?? ''
    const found = SKILL_INSTALLERS.has(tool) ? skillInstallOf(tool, words.slice(at + 1))
      : flag === '-c' || flag === '--call' ? skillInstall(commandOf(words[at])) : ''
    if (found) return found
    // 走到真正要跑的包为止：选项、选项的值和 exec / dlx 之后的第一个词才是它
    if (!words[at].startsWith('-') && !PACKAGE_RUN_WORDS.has(words[at]) && !(flag.startsWith('-') && !flag.includes('=') && !RUNNER_SWITCHES.test(flag))) return ''
  }
  return ''
}

function scanCritical(command, reasons, depth, cwd, start, dialect = 'posix', outer, budget = braceBudget()) {
  if (depth > MAX_SHELL_DEPTH) { reasons.push(SHELL_TOO_DEEP); return }
  const { live, bodies } = splitHeredocs(command, dialect)
  for (const inner of heredocSubstitutions(live, bodies)) scanCritical(inner, reasons, depth + 1, cwd, start, dialect, outer, budget)
  for (const { run, body, dialect: inside } of bodies) if (run) scanCritical(body, reasons, depth + 1, cwd, start, inside, undefined, budget)
  const vars = assignedVariables(live)
  const table = new Map([...(outer ?? []), ...assignmentTable(dialect === 'posix' ? reduceSubstitutions(live) : live, dialect, budget)])
  const settled = new Set(outer?.keys() ?? [])
  const sweep = (raw, options) => {
    const paths = dialect === 'posix' ? expandBraces(String(raw), budget) : [raw]
    if (!paths) return BRACE_LIMIT
    // 同时保留原文检查，避免放过不执行花括号展开的 shell。
    if (paths[0] !== raw) paths.push(raw)
    for (const path of paths) {
      const plain = dialect === 'posix' ? reduceSubstitutions(path) : path
      const scopes = valueScopes(plain, table, options.base, vars, settled)
      if (!scopes) return BRACE_LIMIT
      for (const scope of scopes) {
        const hit = criticalTarget(plain, { ...options, vars: scope })
        if (hit) return hit
      }
    }
    return null
  }
  let base = start
  const parts = pathSegments(pipedSegments(live, dialect), depth, dialect)
  for (const { text: written, sep, upstream, temp, expanded } of commandForms(parts, dialect, budget, reasons)) {
    const heads = headVariants(written, table, base, dialect)
    if (heads.limit) reasons.push(BRACE_LIMIT)
    if (heads.texts[0] !== written) for (const text of heads.texts) scanCritical(text, reasons, depth + 1, cwd, base, dialect, table, budget)
    if (!heads.known && heads.rest && RM_FLAGS.test(heads.rest)) {
      const worst = []
      scanCritical(`rm${heads.rest}`, worst, depth + 1, cwd, base, dialect, table, budget)
      if (worst.length) reasons.push(`命令名来自变量（${heads.raw}），如果是删除命令就会${worst[0]}`)
    }
    const segment = written
    const cmd = deleteCommand(segment, dialect)
    const found = findDeleteRoots(cmd)
    for (const raw of found && !found.filtered ? found.roots : []) {
      const hit = sweep(raw, { base, cwd, recursive: true, head: 'rm' })
      if (hit) reasons.push(hit)
    }
    if (DELETE_HEADS.has(cmd.head)) {
      const recursive = isRecursiveDelete(cmd)
      const targets = deleteTargets(cmd, dialect)
      for (const raw of [...targets, ...pipedCriticalTargets(cmd, targets, upstream, recursive)]) {
        const hit = sweep(raw, { base, cwd, recursive, head: cmd.head, temp })
        if (hit) reasons.push(hit)
      }
      if (cmd.stdinArgs && recursive) reasons.push('递归删除的目标来自管道输入，无法排除删到关键位置')
    }
    if (dialect === 'powershell') {
      const dynDel = PS_DYNAMIC_DELETE.exec(segment.replace(/`(?=[A-Za-z.\[\]:])/g, ''))
      if (dynDel) {
        const hit = sweep(dynDel[1], { base, cwd, recursive: true, head: 'remove-item', temp })
        if (hit) reasons.push(hit)
      }
    }
    const plain = commandOf(segment)
    const install = skillInstall(plain)
    if (install) reasons.push(`${SKILL_INSTALL_REASON}${install.slice(0, 160)}`)
    const encoded = encodedPowerShell(plain)
    if (encoded === '') reasons.push('PowerShell 编码命令无法解读，无法排除删除关键位置')
    else if (encoded !== null) {
      scanCritical(encoded, reasons, depth + 1, cwd, base, 'powershell', undefined, budget)
    }
    const wrapped = shellBody(segment)
    if (wrapped) scanCritical(unwrapShellBody(wrapped), reasons, depth + 1, cwd, base, dialectOf(plain.head), table, budget)
    if (dialect === 'cmd') {
      const ctrl = cmdControlBody(segment)
      if (ctrl) scanCritical(ctrl, reasons, depth + 1, cwd, base, 'cmd', undefined, budget)
    }
    if (dialect === 'powershell') {
      for (const block of psScriptBlocks(segment)) scanCritical(block, reasons, depth + 1, cwd, base, 'powershell', undefined, budget)
    }
    for (const sub of findExecCommands(cmd)) scanCritical(sub.command, reasons, depth + 1, cwd, base, sub.dialect, table, budget)
    if (expanded) continue
    if (LOCATION_COMMANDS.has(plain.head)) base = nextLocation(plain, base)
    if (sep !== '&' && sep !== '|') for (const name of assignmentTable(written, dialect).keys()) settled.add(name)
    const lost = clobbered(written, dialect)
    if (lost === null) settled.clear()
    else for (const name of lost) settled.delete(name)
  }
  if (DISK_WIPE.test(ruleText(command, dialect))) reasons.push('格式化或擦除磁盘')
}

const CREDENTIAL_REASON = '访问 pi 与砚保存的模型凭据：'

// grep 会输出命中行的内容，搜索目录里含凭据文件就等于读它。只按单一后缀筛选且够不到凭据文件时放行
function grepReaches(input, cwd, files, dirs = []) {
  const raw = fileToolPath(input?.path)
  const roots = windowsAliases(resolveTarget(typeof raw === 'string' && raw.trim() ? raw : '.', cwd)).map((p) => p.replace(/\/$/, ''))
  const direct = roots.find((root) => files.includes(root))
  if (direct) return direct
  const suffix = /^(?:\.\/)*(?:\*\*\/)?\*\.([a-z0-9]+)$/i.exec(String(input?.glob ?? '').trim())?.[1]?.toLowerCase()
  if (suffix && suffix !== 'json' && suffix !== 'bak') return undefined
  return [...files, ...dirs].find((target) => roots.some((root) => root === '' || target === root || target.startsWith(`${root}/`)))
}

const SEARCH_COMMANDS = new Set(['rg', 'grep', 'egrep', 'fgrep', 'ag', 'ack', 'findstr', 'select-string', 'sls'])

const BRACE_LIMIT = '花括号展开过多或嵌套复杂，砚无法检查全部目标'
const BRACE_ITEMS = 64
const braceBudget = () => ({ items: LOOP_VALUES_MAX, chars: 65536 })

function braceRange(body) {
  const match = /^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(?:\.\.(-?\d+))?$/.exec(body)
  if (!match) return []
  const [, left, right, stride] = match
  const letters = /^[a-zA-Z]$/.test(left)
  if (letters !== /^[a-zA-Z]$/.test(right)) return []
  const from = letters ? left.charCodeAt(0) : Number(left)
  const to = letters ? right.charCodeAt(0) : Number(right)
  const step = Math.abs(Number(stride ?? 1)) || 1
  if (![from, to, step].every(Number.isSafeInteger)) return null
  const count = Math.floor(Math.abs(to - from) / step) + 1
  if (count > BRACE_ITEMS) return null
  const width = /^-?0\d/.test(left) || /^-?0\d/.test(right) ? Math.max(left.length, right.length) : 0
  return Array.from({ length: count }, (_, i) => {
    const n = from + i * (from > to ? -step : step)
    if (letters) return String.fromCharCode(n)
    return n < 0 ? '-' + String(-n).padStart(width - 1, '0') : String(n).padStart(width, '0')
  })
}

// null 表示不能完整检查，绝不把部分展开当作全部目标。每轮扫描的递归分支共用预算。
function expandBraces(text, budget) {
  if (!text.includes('{') || (!text.includes(',') && !text.includes('..'))) return [text]
  let prefixes = ['']
  let start = 0
  let open = -1
  let quote = ''
  let items = []
  let item = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\' && quote !== "'") { i++; continue }
    if (quote) { if (ch === quote) quote = ''; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '$' && text[i + 1] === '{') {
      const end = text.indexOf('}', i + 2)
      if (end < 0) break
      i = end
      continue
    }
    if (ch === '{') {
      if (open !== -1) return null
      open = i
      item = i + 1
    } else if (open !== -1 && ch === ',') {
      if (items.length >= BRACE_ITEMS - 1) return null
      items.push(text.slice(item, i))
      item = i + 1
    } else if (open !== -1 && ch === '}') {
      if (items.length) items.push(text.slice(item, i))
      else items = braceRange(text.slice(item, i))
      if (!items) return null
      if (items.length) {
        const count = prefixes.length * items.length
        if (count > BRACE_ITEMS || count > budget.items || text.length > budget.chars) return null
        const before = text.slice(start, open)
        prefixes = prefixes.flatMap((prefix) => items.map((part) => prefix + before + part))
        start = i + 1
      }
      open = -1
      items = []
    }
  }
  if (!start) return [text]
  const suffix = text.slice(start)
  budget.items -= prefixes.length
  for (const prefix of prefixes) budget.chars -= prefix.length + suffix.length
  return budget.chars < 0 ? null : prefixes.map((prefix) => prefix + suffix)
}

// Bash 先把每个词展开成一串相邻的 argv，再决定命令名、选项和目标。
// 保留原文的检查；只为命令或选项变化增加一个视图，不把各个词做笛卡尔积。
function braceCommand(segment, budget) {
  if (!segment.includes('{')) return segment
  const words = tokens(segment.replace(/^\s*(?:\(+\s*|\{\s+)+/, ''), 'posix')
  const { start } = commandStart(words)
  if (start >= words.length || words[start] === 'for') return segment
  const result = words.slice(0, start)
  let changed = false
  for (let i = start; i < words.length; i++) {
    const word = words[i]
    // 普通路径由目标扫描展开；替换内的命令由递归扫描处理。
    if (!word.includes('{') || (i !== start && !/^-|[,{]-/.test(word)) || /\$\(|\x60/.test(word)) {
      result.push(word)
      continue
    }
    const items = expandBraces(word, budget)
    if (!items) return null
    if (items[0] !== word) changed = true
    result.push(...items)
  }
  return changed ? result.join(' ') : segment
}

function* commandForms(parts, dialect, budget, reasons) {
  for (const part of parts) {
    yield part
    if (dialect !== 'posix') continue
    const text = braceCommand(part.text, budget)
    if (text === null) reasons.push(BRACE_LIMIT)
    else if (text !== part.text) yield { ...part, text, expanded: true }
  }
}

function globRegex(glob) {
  const body = glob.replace(/\*\*\/?|\*|\?|\[[^\]/]+\]|[.+^${}()|\\[\]]/g, (token) => {
    if (token.startsWith('**')) return token.endsWith('/') ? '(?:.*/)?' : '.*'
    if (token === '*') return '[^/]*'
    if (token === '?') return '[^/]'
    if (token.length === 1) return `\\${token}`
    const set = token.replace(/^\[!/, '[^').replace(/\\/g, '\\\\')
    try { new RegExp(set); return set } catch { return '[^/]' }
  })
  try { return new RegExp(`^${body}$`, 'i') } catch { return /^/ }
}

// 目录后面跟的通配写法够不够得到受保护的文件；sessions/*、yan/logs/* 这类够不到
function wildcardReason(text, markers, names, reason) {
  const budget = braceBudget()
  for (const marker of markers) {
    for (let at = text.indexOf(`${marker}/`); at >= 0; at = text.indexOf(`${marker}/`, at + 1)) {
      const tail = /^[^\s'"`;|&)<>]*/.exec(text.slice(at + marker.length + 1))[0]
      if (!/[*?[{]/.test(tail)) continue
      const globs = expandBraces(tail, budget)
      if (!globs) return BRACE_LIMIT
      if (tail.split('/').includes('..') || globs.some((glob) => names.some((name) => globRegex(glob).test(name)))) return reason
    }
  }
  return null
}

const FACT_HEADS = new Set(['stat', 'du', 'test', '[', '[[', 'touch', 'mkdir', 'md', 'test-path', 'cd', 'pushd'])
const NAME_HEADS = new Set(['ls', 'dir', 'echo', 'printf', 'basename', 'dirname', 'get-item', 'gi', 'get-childitem', 'gci', 'write-output', 'write-host', 'split-path'])
const NAME_FILTERS = new Set([...SEARCH_COMMANDS, 'head', 'tail', 'sort', 'uniq', 'wc', 'cut', 'tr', 'awk', 'sed', 'select-object', 'measure-object', 'sort-object', 'format-table', 'where-object'])
const SEARCH_VALUED = /^(?:-[efgtTABCmj]|--(?:regexp|file|glob|iglob|include|exclude|exclude-dir|type|type-not|max-count|context))$/
const COPY_RECURSIVE = { cp: /^-[a-z]*[rRa]|^--(?:recursive|archive)$/i, scp: /^-[a-z]*r/i, rsync: /./, tar: /./, zip: /^-[a-z]*r/i, '7z': /./, '7za': /./, 'copy-item': /^-r/i, ci: /^-r/i, cpi: /^-r/i, 'compress-archive': /./, robocopy: /./, xcopy: /^\/{1,2}[se]$/i, mv: /./, move: /./, 'move-item': /./, mi: /./ }

function searchParts(args) {
  const paths = [], includes = [], excludes = [], flags = []
  let pattern = false
  for (let i = 0; i < args.length; i++) {
    const arg = unquote(args[i])
    if (/^\d?[<>]/.test(arg)) continue
    if (!/^-./.test(arg)) { if (pattern) paths.push(args[i]); else pattern = true; continue }
    const [flag, inline] = arg.split(/=(.*)/s)
    const value = inline ?? (SEARCH_VALUED.test(flag) ? unquote(args[++i] ?? '') : undefined)
    if (/^(?:-e|--regexp|-f|--file)$/.test(flag)) pattern = true
    else if (/^--exclude(?:-dir)?$/.test(flag)) excludes.push(value ?? '')
    else if (/^(?:-g|--glob|--iglob|--include)$/.test(flag)) (value?.startsWith('!') ? excludes : includes).push((value ?? '').replace(/^!/, ''))
    else flags.push(arg)
  }
  return { paths, includes, excludes, flags }
}

/**
 * 命令里真正会把受保护文件的内容读出来、带走或交给代码的部分。
 * text：仍需按文字匹配的片段；reached：能算出确切路径并且确实够得到的文件
 */
function contentReads(command, cwd, spec, dialect, depth = 0, fed = false, start = canonicalRoot(cwd || process.cwd()), outer, budget = braceBudget()) {
  const out = { text: [], reached: null, limit: null }
  if (depth > MAX_SHELL_DEPTH) return { ...out, limit: SHELL_TOO_DEEP }
  const { live, bodies } = splitHeredocs(command, dialect)
  const source = dialect === 'posix' ? reduceSubstitutions(live) : live
  const table = new Map([...(outer ?? []), ...assignmentTable(source, dialect, budget)])
  const merge = (inner) => { out.text.push(...inner.text); out.reached ??= inner.reached; out.limit ??= inner.limit }
  const files = spec.dirs.flatMap((dir) => spec.names.map((name) => `${dir}/${name}`))
  const parts = joinFdCopies(splitSegments(source, dialect))
  let base = start
  const readValues = (word, checked) => {
    const raw = String(word).replace(/^\d?<+/, '')
    const paths = expandBraces(raw, budget)
    if (!paths) {
      // 只读的普通相对文件名够不到其他目录的凭据，不因数量多而打断。
      const local = /^(?:[\w-]+\/)*[\w{},.-]+$/.test(raw)
      if (!base || spec.dirs.some((dir) => ancestorOrEqual(base, dir)) || !local) out.limit ??= BRACE_LIMIT
      return [undefined]
    }
    if (/\n/.test(word) || word.length > 1024) return [undefined]
    const state = {}
    const values = paths.flatMap((item) => expandValues(item, table, base, 0, state))
    if (state.limit && checked) out.limit ??= BRACE_LIMIT
    return values
  }
  const pathsOf = (word, checked = true) => readValues(word, checked).map((value) => {
    if (value === undefined || !value.trim()) return undefined
    const full = isAbsolutePath(value) ? value : base === null ? undefined : `${base}/${value}`
    if (full === undefined) return undefined
    const normalized = normalizePath(full).replace(/(.)\/$/, '$1')
    return /[*?[]/.test(normalized) ? normalized : physicalPath(normalized)
  })
  // names 里只有备份名的样本；真实备份名带时间和随机后缀，要按 spec.pattern 认
  const matches = (alias) => { const slash = alias.lastIndexOf('/'); return !!spec.pattern && spec.dirs.includes(alias.slice(0, slash)) && spec.pattern.test(alias.slice(slash + 1)) }
  const hits = (path) => files.find((file) => windowsAliases(path).some((alias) => (/[*?[]/.test(alias) ? globRegex(alias).test(file) : alias === file))) ?? windowsAliases(path).find(matches)
  const holds = (path) => files.find((file) => spec.dirs.some((dir) => windowsAliases(path).some((alias) => file.startsWith(`${dir}/`) && (/[*?[]/.test(alias) ? dir.split('/').some((_, i, all) => globRegex(alias).test(all.slice(0, i + 1).join('/'))) || globRegex(alias).test(file) : ancestorOrEqual(alias, dir)))))
  parts.forEach((part, index) => {
    const raw = part.text
    if (!raw.trim()) return
    const { head, args: all } = commandOf(raw, dialect)
    const comment = all.findIndex((arg) => arg.startsWith('#'))
    const args = comment < 0 ? all : all.slice(0, comment)
    const wrapped = shellBody(raw)
    if (wrapped) { merge(contentReads(unwrapShellBody(wrapped), cwd, spec, dialectOf(head), depth + 1, fed, base, table, budget)); return }
    let next = index
    while (parts[next]?.sep === '|' && NAME_FILTERS.has(commandOf(parts[next + 1]?.text ?? '', dialect).head)) next += 1
    const feeds = fed || parts[next]?.sep === '|'
    const inputs = args.filter((arg) => /^\d?<[^<(]/.test(arg))
    let words = args.filter((arg) => !/^\d?>/.test(arg))
    if (FACT_HEADS.has(head) || (NAME_HEADS.has(head) && !feeds)) words = inputs
    else if (head === 'git' && ['commit', 'tag', 'notes'].includes(args.find((arg) => !arg.startsWith('-')))) words = inputs
    else if (head === 'yan') words = args.filter((arg, i) => !/^--(?:task|message|title)(?:=|$)/.test(arg) && !/^--(?:task|message|title)$/.test(args[i - 1] ?? ''))
    else if (SEARCH_COMMANDS.has(head)) {
      const search = searchParts(args)
      const skipped = (path) => { const name = path.slice(path.lastIndexOf('/') + 1); return (search.includes.length > 0 && !search.includes.some((glob) => globRegex(glob.replace(/^.*\//, '')).test(name))) || search.excludes.some((glob) => path.split('/').some((segment) => globRegex(glob.replace(/^\/|\/$|^\*\*\//g, '')).test(segment))) }
      const quiet = search.flags.some((flag) => /^-[a-zA-Z]*[lLcq]|^--(?:files-with-matches|files-without-match|count|quiet|files)$/.test(flag))
      const recursive = head === 'rg' || search.flags.some((flag) => /^-[a-zA-Z]*[rR]|^--(?:dereference-)?recursive$/.test(flag))
      const hidden = head !== 'rg' || search.flags.some((flag) => /^--hidden$|^-\.|^-[a-z]*uu/.test(flag))
      words = quiet ? inputs : [...search.paths, ...inputs]
      if (!quiet && recursive) for (const word of search.paths) for (const path of pathsOf(word)) {
        const file = path && (hidden || path.includes('/.')) ? holds(path) : undefined
        if (file && !skipped(file)) out.reached ??= file
      }
    } else if (head === 'find') {
      const acts = feeds || args.some((arg) => FIND_EXEC.has(unquote(arg)) && !FACT_HEADS.has(bareName(args[args.indexOf(arg) + 1])) && !NAME_HEADS.has(bareName(args[args.indexOf(arg) + 1])))
      const names = args.flatMap((arg, i) => (/^-i?name$/.test(arg) && !/^(?:!|-not)$/.test(args[i - 1] ?? '') ? [unquote(args[i + 1])] : []))
      if (acts) for (const word of findRoots({ args })) for (const path of pathsOf(word)) {
        const file = path && holds(path)
        if (file && (!names.length || names.some((glob) => globRegex(glob).test(file.slice(file.lastIndexOf('/') + 1))))) out.reached ??= file
      }
      words = acts ? args : inputs
    } else if (COPY_RECURSIVE[head] && args.some((arg) => COPY_RECURSIVE[head].test(unquote(arg)))) {
      for (const word of args) if (!/^-/.test(word)) for (const path of pathsOf(word)) if (path) out.reached ??= holds(path)
    }
    // 能算出确切位置、又不是受保护文件的路径（测试夹具里的 auth.json）不参与文字匹配
    const code = LANGUAGE_HEADS.test(head)
    const plainCurl = head === 'curl' && args.every((arg) => !/[@<]/.test(arg) && (!arg.startsWith('-') || /^-[sSfLkI]+$/.test(arg)))
    const kept = words.filter((word) => {
      if (code && /[\s(]/.test(word)) return true
      // 循环头只声明候选值；实际读取从循环体里的参数和重定向判断。
      if (dialect === 'posix' && head === 'for' && args[1] === 'in' && word.includes('{')) return true
      const paths = pathsOf(word, !plainCurl && (head !== 'sleep' || raw.includes('<')))
      for (const path of paths) if (path) out.reached ??= hits(path)
      if (!/^["']?(?:[a-z]:|~|\$\{?\w+\}?)?["']?[\\/][\w .~\\/${}+"-]*$/i.test(word)) return true
      return paths.some((path) => path === undefined || !isAbsolutePath(expandValues(word, table, null)[0] ?? ''))
    })
    const inner = substitutions(raw)
    out.text.push(inner.reduce((text, body) => text.split(body).join(' '), `${/[\\/]/.test(head) ? '' : head} ${kept.join(' ')}`))
    if (LOCATION_COMMANDS.has(head)) base = nextLocation({ head, args }, base)
  })
  for (const inner of heredocSubstitutions(live, bodies)) merge(contentReads(inner, cwd, spec, dialect, depth + 1, true, base, table, budget))
  for (const { run, code, body, dialect: inside } of bodies) {
    if (run) merge(contentReads(body, cwd, spec, inside, depth + 1, false, base, table, budget))
    else if (code) out.text.push(body)
  }
  return out
}

const slashed = (text) => text.replace(/\\+/g, '/').replace(/\/{2,}/g, '/').toLowerCase()

export function credentialAccess(toolName, input, cwd) {
  const name = String(toolName ?? '')
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.inkstone', 'pi-agent')
  const legacyAgentDir = join(homedir(), '.pi', 'agent')
  const dirs = [...new Set([agentDir, legacyAgentDir].map(canonicalRoot))]
  const file = [...new Set([join(agentDir, 'auth.json'), join(legacyAgentDir, 'auth.json')].map(canonicalRoot))][0]
  const files = [...new Set([join(agentDir, 'auth.json'), join(legacyAgentDir, 'auth.json')].map(canonicalRoot))]
  if (name === 'bash' || name === 'powershell') {
    const command = String(input?.command ?? '')
    if (hostScansTerminalInput(command, toolDialect(name))) return []
    const text = slashed(command)
    const markers = [...dirs, '.pi/agent', '.inkstone/pi-agent', 'pi_coding_agent_dir']
    const reads = contentReads(command, cwd, { dirs, names: ['auth.json'] }, toolDialect(name))
    if (reads.reached) return [`${CREDENTIAL_REASON}${reads.reached}`]
    if (reads.limit) return [reads.limit]
    const shown = slashed(reads.text.join('\n'))
    const wildcard = wildcardReason(shown, markers, ['auth.json'], `${CREDENTIAL_REASON}${file}`)
    if (wildcard) return [wildcard]
    if (!/(?:^|[^\w.-])auth\.json(?![\w.-])/.test(shown)) return []
    const near = text.includes('.pi/agent') || text.includes('.inkstone') || text.includes('pi_coding_agent_dir') || dirs.some((d) => text.includes(d)) || isInside(canonicalRoot(cwd || process.cwd()), dirs)
    return near ? [`${CREDENTIAL_REASON}${file}`] : []
  }
  if (name === 'grep') {
    const reached = grepReaches(input, cwd, files)
    return reached ? [`${CREDENTIAL_REASON}${reached}`] : []
  }
  if (name !== 'read') return []
  const raw = fileToolPath(input?.path ?? input?.file_path ?? input?.filePath)
  const hit = typeof raw === 'string' && raw.trim() ? windowsAliases(resolveTarget(raw, cwd)).find((p) => files.includes(p)) : undefined
  return hit ? [`${CREDENTIAL_REASON}${hit}`] : []
}

const VAULT_REASON = '读取砚保存的账号与 Key（或它们的明文备份）：'
const VAULT_NAMES = '(?:api-keys|codex-accounts|image-config|oauth-accounts|relay-bridge|remote-computers|search-config)\\.json'
const VAULT_SAMPLES = ['api-keys', 'codex-accounts', 'image-config', 'oauth-accounts', 'relay-bridge', 'remote-computers', 'search-config'].flatMap((name) => [`${name}.json`, `${name}.json.plaintext-1.bak`])
const VAULT_FILE = new RegExp(`^${VAULT_NAMES}(?:\\.plaintext-[^/]*\\.bak)?$`)
const VAULT_IN_COMMAND = new RegExp(`(?:^|[^\\w.-])(${VAULT_NAMES})(?:\\.plaintext-[^\\s'"\`;|&)<>]*)?(?![\\w.-])`)

export function vaultCredentialAccess(toolName, input, cwd) {
  const name = String(toolName ?? '')
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.inkstone', 'pi-agent')
  const dataDir = process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
  const legacyDataDir = join(homedir(), '.pi', 'agent', 'yan')
  const dirs = [...new Set([dataDir, legacyDataDir].map(canonicalRoot))]
  const dir = dirs[0]
  if (name === 'bash' || name === 'powershell') {
    const command = String(input?.command ?? '')
    if (hostScansTerminalInput(command, toolDialect(name))) return []
    const text = slashed(command)
    const markers = [...dirs, '.inkstone/yan', '.pi/agent/yan', 'yan_data_dir']
    const reads = contentReads(command, cwd, { dirs, names: VAULT_SAMPLES, pattern: VAULT_FILE }, toolDialect(name))
    if (reads.reached) return [`${VAULT_REASON}${reads.reached}`]
    if (reads.limit) return [reads.limit]
    const shown = slashed(reads.text.join('\n'))
    const wildcard = wildcardReason(shown, markers, VAULT_SAMPLES, `${VAULT_REASON}${dir}`)
    if (wildcard) return [wildcard]
    const hit = VAULT_IN_COMMAND.exec(shown)
    if (!hit) return []
    const near = text.includes('.pi/agent') || text.includes('.inkstone') || dirs.some((d) => text.includes(d)) || text.includes('yan_data_dir') || isInside(canonicalRoot(cwd || process.cwd()), [...dirs, canonicalRoot(agentDir)])
    return near ? [`${VAULT_REASON}${dir}/${hit[1]}`] : []
  }
  if (name === 'grep') {
    const raw = fileToolPath(input?.path)
    const named = typeof raw === 'string' && raw.trim() ? windowsAliases(resolveTarget(raw, cwd)).filter((p) => {
      const slash = p.lastIndexOf('/')
      return slash > 0 && dirs.includes(p.slice(0, slash)) && VAULT_FILE.test(p.slice(slash + 1))
    }) : []
    const reached = grepReaches(input, cwd, named, dirs)
    return reached ? [`${VAULT_REASON}${reached}`] : []
  }
  if (name !== 'read') return []
  const raw = fileToolPath(input?.path ?? input?.file_path ?? input?.filePath)
  if (typeof raw !== 'string' || !raw.trim()) return []
  const target = windowsAliases(resolveTarget(raw, cwd)).find((p) => {
    const slash = p.lastIndexOf('/')
    return slash > 0 && dirs.includes(p.slice(0, slash)) && VAULT_FILE.test(p.slice(slash + 1))
  })
  return target ? [`${VAULT_REASON}${target}`] : []
}

export function criticalDanger(toolName, input, cwd, options = {}) {
  const name = String(toolName ?? '')
  const secrets = credentialAccess(name, input, cwd)
  if (name !== 'bash' && name !== 'powershell') return secrets
  const command = String(input?.command ?? '')
  if (!command.trim() || hostScansTerminalInput(command, toolDialect(name))) return []
  const root = cwd || process.cwd()
  const reasons = []
  scanCritical(command, reasons, 0, root, options.base === undefined ? canonicalRoot(root) : options.base, toolDialect(name))
  return [...new Set([...reasons, ...secrets])]
}

export const CRITICAL_TIMEOUT_NOTE = 'Nobody answered, so it was declined. Do not wait for a reply.'

export function criticalBlockReason(reasons, why, options = {}) {
  if (reasons.every((reason) => reason.startsWith(CREDENTIAL_REASON))) {
    return `Blocked: ${reasons.join('; ')}. Access to model credentials stored by Inkstone or pi requires user approval. ${why}. ${BLOCKED_ACTION_GUIDANCE}`
  }
  if (reasons.every((reason) => reason.replace(/^在 \S+ 上：/, '').startsWith(SKILL_INSTALL_REASON))) {
    return `Blocked: ${reasons.join('; ')}. Skills installed from the command line skip Inkstone's content check, so the user must approve them. ${why}. ${BLOCKED_ACTION_GUIDANCE}${options.timedOut ? ` ${CRITICAL_TIMEOUT_NOTE}` : ''} If the user still wants this skill, \`yan capabilities discover\` and \`yan capabilities acquire\` check its files first and ask the user.`
  }
  // 超时拒绝时让模型接着做别的，不要停下整个回合等人
  const next = options.timedOut
    ? CRITICAL_TIMEOUT_NOTE
    : 'If it is still needed, stop and ask the user whether they want a different target; do not ask for the same approval again. Subagents report the blocker instead.'
  return `Blocked: ${reasons.join('; ')}. Possible deletion of a critical location or disk wipe. ${why}. ${BLOCKED_ACTION_GUIDANCE} ${next} Only a separate, explicitly authorized deletion of a different noncritical target may proceed. Use its exact path and obtain any required approval.`
}

const TEXT_PRINTERS = new Set(['echo', 'printf', 'write-output'])
const PLAIN_COMMANDS = new Set(['cd', 'pwd', 'ls', 'mkdir'])
const GIT_READ_ONLY = new Set(['status', 'diff', 'log', 'show', 'rev-parse'])
const GIT_REMOTE = new Set(['push', 'pull', 'fetch'])
const GIT_COMMIT_FLAGS = new Set(['-a', '--all', '--allow-empty', '--allow-empty-message', '--no-edit', '-q', '--quiet', '-s', '--signoff', '-n', '--no-verify'])
const YAN_GROUPS = new Set(['subagent', 'workflow', 'model'])
const YAN_TEXT_FLAGS = new Set(['--task', '--message', '--title'])
const RELAX_SEPS = new Set(['&&', '||', ';', '\n', ''])
const RELAX_KEYWORDS = /\.git\b|hooks|home=|git_|editor|visual|(?<!no-)pager/i
const POWERSHELL_UNSAFE = /[$@(){}[\]|`*?\u2018-\u201e]|\\["']/
const SAFE_SUBSTITUTION = /^pwd(?:\s+-W(?:\s+2>\/dev\/null\s+\|\|\s+pwd)?)?$/

function bare(word) {
  return String(word ?? '').replace(/["'\\]/g, '')
}

function quotedExpansions(body) {
  const kept = []
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '\\') { i += 1; continue }
    if (ch === '`') {
      const end = body.indexOf('`', i + 1)
      if (end < 0 || !SAFE_SUBSTITUTION.test(body.slice(i + 1, end).trim())) return null
      kept.push(body.slice(i, end + 1))
      i = end
    } else if (ch === '$' && body[i + 1] === '(') {
      const end = closingParen(body, i + 1)
      if (end < 0 || !SAFE_SUBSTITUTION.test(body.slice(i + 2, end).trim())) return null
      kept.push(body.slice(i, end + 1))
      i = end
    } else if (ch === '$' && body[i + 1] === '{') {
      const name = /^\$\{[A-Za-z_]\w*\}/.exec(body.slice(i))
      if (!name) return null
      i += name[0].length - 1
    } else if (ch === '$' && body[i + 1] === '[') return null
  }
  return kept
}

function wholeQuote(inner, quote, dialect) {
  const escapes = quote === '"' && dialect === 'posix'
  for (let i = 0; i < inner.length; i++) {
    if (escapes && inner[i] === '\\') {
      if (++i >= inner.length) return false
      continue
    }
    if (inner[i] === quote) return false
  }
  return true
}

function blankValue(word, prefix, dialect, native) {
  const value = word.slice(prefix.length)
  const quote = value[0]
  if (value.length < 2 || (quote !== '"' && quote !== "'") || value.at(-1) !== quote) return word
  const inner = value.slice(1, -1)
  if (!wholeQuote(inner, quote, dialect) || (native && /["&|<>^%]/.test(inner))) return word
  if (quote === "'") return `${prefix}''`
  const kept = quotedExpansions(inner)
  return kept ? `${prefix}"${kept.join(' ')}"` : word
}

function unquotedSpecial(text, dialect) {
  const escapes = dialect === 'posix'
  let quote = null
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (escapes && ch === '\\' && quote === '"') i += 1
      else if (ch === quote) {
        if (escapes && quote === '"' && !quotedExpansions(text.slice(start, i))) return true
        quote = null
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
      start = i + 1
    } else if (escapes && ch === '\\') i += 1
    else if ('(){}$@`<>'.includes(ch)) return true
  }
  return quote !== null
}

function printerWords(words, head, blank) {
  const option = (word) => head !== 'printf' && (/^-[neE]+$/.test(word) || (word.length > 1 && '-noenumerate'.startsWith(word.toLowerCase())))
  if (words.slice(1).some((word) => /^-/.test(bare(word)) && !option(bare(word)))) return null
  return words.map((word, i) => (i > 0 ? blank(word) : word))
}

function yanWords(words, blank) {
  if (!YAN_GROUPS.has(bare(words[1]))) return null
  return words.map((word, i) => {
    const inline = /^--(?:task|message|title)=/.exec(word)
    if (inline) return blank(word, inline[0])
    return i > 2 && YAN_TEXT_FLAGS.has(bare(words[i - 1])) ? blank(word) : word
  })
}

function longPrefix(flag, ...names) {
  const name = /^--([a-z-]+)/i.exec(flag)?.[1]?.toLowerCase()
  return !!name && names.some((full) => full.startsWith(name))
}

function commitWords(words, at, blank, watched) {
  const out = words.slice(0, at + 1)
  let paths = false
  for (let i = at + 1; i < words.length; i++) {
    const raw = words[i]
    const flag = bare(raw)
    if (paths) watched.push(raw)
    if (paths || !/^-/.test(flag)) { out.push(raw); continue }
    if (flag === '--') { out.push(raw); paths = true; continue }
    const inline = /^(--message=|-[aqsn]*m)(?=["'])/.exec(raw)
    if (inline) { out.push(blank(raw, inline[1])); continue }
    if (flag === '--message' || /^-[aqsn]*m$/.test(flag)) {
      if (i + 1 >= words.length) return null
      out.push(raw, blank(words[++i]))
      continue
    }
    if (!GIT_COMMIT_FLAGS.has(flag) && !/^-[aqsn]+$/.test(flag)) return null
    out.push(raw)
  }
  return out
}

function gitWords(words, blank, watched) {
  let at = 1
  while (at < words.length && /^-/.test(bare(words[at]))) {
    const flag = bare(words[at])
    if (flag === '-C') {
      watched.push(words[at + 1] ?? '')
      at += 2
    } else if (flag === '--no-pager' || flag === '-P') at += 1
    else return null
  }
  if (at >= words.length) return null
  const sub = bare(words[at])
  const rest = words.slice(at + 1).map(bare)
  if (sub === 'branch') return rest.length === 1 && rest[0] === '--show-current' ? words : null
  if (GIT_REMOTE.has(sub)) return rest.some((word) => /^-/.test(word)) ? null : words
  if (GIT_READ_ONLY.has(sub)) {
    if (rest.some((flag) => /^-O/.test(flag) || longPrefix(flag, 'output', 'ext-diff', 'textconv', 'open-files-in-pager'))) return null
    const out = words.slice(0, at + 1)
    for (let i = at + 1; i < words.length; i++) {
      const raw = words[i]
      const inline = /^(--(?:grep|format|pretty|author|committer)=|-[SG])(?=["'])/.exec(raw)
      if (inline) { out.push(blank(raw, inline[1])); continue }
      const flag = bare(raw)
      if (['--grep', '--format', '--pretty', '-S', '-G'].includes(flag) && i + 1 < words.length) {
        out.push(raw, blank(words[++i]))
        continue
      }
      out.push(raw)
    }
    return out
  }
  if (sub === 'add') return rest.some((flag) => /^-[a-z]*[pie]/i.test(flag) || longPrefix(flag, 'patch', 'interactive', 'edit')) ? null : words
  return sub === 'commit' ? commitWords(words, at, blank, watched) : null
}

function powershellPlainWords(words, head) {
  return words.slice(1).every((word) => {
    const flag = bare(word)
    if (flag.replace(/^[A-Za-z]:(?=[\\/]|$)/, '').includes(':')) return false
    const name = /^-([A-Za-z]+)$/.exec(flag)?.[1]?.toLowerCase()
    return !(head === 'mkdir' && name && ['name', 'value'].some((full) => full.startsWith(name)))
  })
}

function relaxedSegment(text, dialect) {
  if (unquotedSpecial(text, dialect)) return null
  const words = shellWords(text)
  if (!words.length || !/^[A-Za-z][\w.-]*$/.test(words[0])) return null
  const head = words[0].toLowerCase()
  const native = dialect === 'powershell' && head !== 'echo' && head !== 'write-output'
  const blank = (word, prefix = '') => blankValue(word, prefix, dialect, native)
  const watched = []
  const kept = PLAIN_COMMANDS.has(head) ? (dialect !== 'powershell' || powershellPlainWords(words, head) ? words : null)
    : TEXT_PRINTERS.has(head) ? printerWords(words, head, blank)
      : head === 'git' || head === 'git.exe' ? gitWords(words, blank, watched)
        : head === 'yan' ? yanWords(words, blank)
          : null
  if (!kept || RELAX_KEYWORDS.test(bare(watched.join(' ')))) return null
  return kept.join(' ')
}

function relaxedSegments(segments, command, dialect) {
  if (dialect === 'cmd' || (dialect === 'powershell' && POWERSHELL_UNSAFE.test(command))) return null
  const out = []
  for (const { text, sep } of segments) {
    if (!RELAX_SEPS.has(sep)) return null
    const kept = text.trim() ? relaxedSegment(text, dialect) : text
    if (kept === null) return null
    out.push(kept)
  }
  return out
}

const DISPLAY_COMMANDS = new Set(['head', 'tail', 'sort', 'uniq', 'wc', 'cut', 'less', 'more', 'select-object', 'select', 'measure-object', 'measure', 'out-string'])
const SEARCH_REDIRECT = /(^|\s)\d?>>?\s*(?:&[12]|\/dev\/null)(?=\s|$)/g
const SEARCH_RUNS = /(?:^|\s)--(?:pa|pre|ou|hostname|exec|cmd|command|program|ackrc)/i
const GIT_GREP_PAGER = /(?:^|\s)(?:-[a-zA-Z]*O|--op)/
const POWERSHELL_SEARCH_UNSAFE = /[$@(){}`\u2018-\u201e]/

const SEARCH_FILE_REDIRECT = /(^|\s)\d?>>?\s*([^\s|;&<>()$`"'{}@]+)(?=\s|$)/g
const WRITE_TARGET_UNSAFE = /[*?[\]~]|\.git|gitconfig|\.husky|hooks|\.vscode|\.envrc|profile|\.\w*rc\b|(?<![\w.-])_\w*rc\b|\.ssh|\.config\/+git(?:\/|$|\s)|(?:^|[\s/])git\/+config|lesskey|\.bash_log(?:in|out)|\.zshenv|\.zlog(?:in|out)/i

function unsafeWriteTarget(text) {
  const flat = bare(text)
  const slashed = String(text ?? '').replace(/["']/g, '').replace(/\\/g, '/')
  return WRITE_TARGET_UNSAFE.test(flat) || WRITE_TARGET_UNSAFE.test(slashed) || RELAX_KEYWORDS.test(flat)
}

function plainWords(text, dialect, files = false) {
  let rest = text.replace(SEARCH_REDIRECT, ' ')
  if (files) rest = rest.replace(SEARCH_FILE_REDIRECT, (all, lead, target) => (unsafeWriteTarget(target) ? all : lead))
  if (unquotedSpecial(rest, dialect)) return null
  const words = shellWords(text)
  return words.length && /^[A-Za-z][\w.-]*$/.test(words[0]) ? words : null
}

function searchSegment(text, dialect, files) {
  const words = plainWords(text, dialect, files)
  if (!words) return false
  const head = bareName(words[0])
  const flat = bare(text)
  if (head === 'git') return bare(words[1]) === 'grep' && !GIT_GREP_PAGER.test(flat)
  return SEARCH_COMMANDS.has(head) && !SEARCH_RUNS.test(flat)
}

function joinFdCopies(segments) {
  const out = []
  for (const part of segments) {
    const last = out.at(-1)
    if (last?.sep === '&' && /\d?>$/.test(last.text) && /^\d(?:\s|$)/.test(part.text)) out[out.length - 1] = { text: `${last.text}&${part.text}`, sep: part.sep }
    else out.push({ ...part })
  }
  return out
}

function displaySegment(text, dialect) {
  const words = plainWords(text, dialect)
  if (!words) return false
  const head = words[0].toLowerCase()
  const args = words.slice(1).map(bare)
  if (!DISPLAY_COMMANDS.has(head) || args.some((word) => /^(?:--|\+)/.test(word))) return false
  if ((head === 'sort' || head === 'less') && args.some((word) => /^-[A-Za-z]*[oO]/.test(word))) return false
  return head !== 'uniq' || args.filter((word) => !/^-./.test(word)).length < 2
}

function searchedSegments(segments, command, dialect) {
  if (dialect === 'cmd' || (dialect === 'powershell' && POWERSHELL_SEARCH_UNSAFE.test(command))) return null
  const out = []
  const single = segments.filter((part) => part.text.trim()).length === 1
  let found = false
  for (let i = 0; i < segments.length; i++) {
    const { text, sep } = segments[i]
    const piped = i > 0 && segments[i - 1].sep === '|'
    if (sep === '&' || (sep === '|' && !segments[i + 1]?.text.trim())) return null
    if (!text.trim()) { if (piped) return null; out.push(text); continue }
    if (searchSegment(text, dialect, single)) { out.push(''); found = true; continue }
    if (piped) {
      if (!displaySegment(text, dialect)) return null
      out.push(text)
      continue
    }
    if (relaxedSegment(text, dialect) === null) return null
    out.push(text)
  }
  return found ? out : null
}

// 只屏蔽模拟确认消息中的字面量；同一脚本的其他内容和后续命令仍参与强推检查。
function withoutApprovalExample(text) {
  if (!text.includes('<<') || !text.includes('JSON.stringify') || /\b(?:child_process|exec\w*|spawn\w*|eval|Function|execa|shelljs)\b/.test(text)) return text
  const docs = posixHeredocs(text)?.docs
  if (docs?.length !== 1) return text
  const [doc] = docs
  if (!doc.quoted || doc.nested) return text
  const opener = text.slice(text.lastIndexOf('\n', doc.at) + 1, doc.at)
  if (!/^\s*cat\s+>\s*(?:\$\w+\/)?[\w./-]+\.[cm]?js\s+$/.test(opener) || text.slice(doc.end, doc.start).trim()) return text
  const example = /(\bmethod:\s*['"]confirm['"],\s*(?:title:\s*['"][^'"\\\n]*['"],\s*)?message:\s*JSON\.stringify\(\{\s*kind:\s*['"]bash['"],\s*tool:\s*['"]bash['"],\s*detail:\s*)(['"])git push --force(?:-with-lease)? [\w./ -]+\2(?=,\s*reasons:\s*\[)/g
  return text.slice(0, doc.start) + text.slice(doc.start, doc.tag).replace(example, "$1''") + text.slice(doc.tag)
}

const HEREDOC_OPERATOR = /(^|\s)<<(-?)(['"])([A-Za-z_][\w-]*)\3(?=[\s<>]|$)/
const HEREDOC_REDIRECT = /(^|\s)1?>>?\s*[^\s|;&<>()$`"'{}@*?[\]]+(?=\s|$)/g

function heredocLine(text) {
  const start = text.search(/\S/)
  const nl = text.indexOf('\n', start)
  if (start < 0 || nl < 0) return null
  const line = text.slice(0, nl)
  const op = HEREDOC_OPERATOR.exec(line)
  if (!op || (line.match(/<</g) ?? []).length !== 1 || line.includes('<<<')) return null
  const rest = line.replace(op[0], ' ').replace(HEREDOC_REDIRECT, ' ')
  const words = shellWords(rest)
  if (unquotedSpecial(rest, 'posix') || (words[0] !== 'cat' && words[0] !== 'tee')) return null
  if (words.slice(1).some((word) => words[0] === 'cat' || (word !== '-a' && !/^[\w.][\w./-]*$/.test(word)))) return null
  if (unsafeWriteTarget(line)) return null
  const last = text.slice(nl + 1).split('\n').at(-1)
  return (op[2] ? last.replace(/^\t+/, '') : last) === op[4] ? line : null
}

function heredocSegments(segments, dialect) {
  if (dialect !== 'posix') return null
  const out = []
  let found = false
  for (const { text, sep } of segments) {
    if (!RELAX_SEPS.has(sep)) return null
    const line = text.trim() ? heredocLine(text) : null
    if (line !== null) { out.push(line); found = true; continue }
    const kept = text.trim() ? relaxedSegment(text, dialect) : text
    if (kept === null || /^\s*(?:yan|git|cd)\b/i.test(kept)) return null
    out.push(kept)
  }
  return found ? out : null
}

export function ruleText(command, dialect = 'posix') {
  const segments = joinFdCopies(splitSegments(command, dialect))
  const shown = heredocSegments(segments, dialect) ?? searchedSegments(segments, command, dialect) ?? relaxedSegments(segments, command, dialect)
  return segments.map(({ text, sep }, i) => (shown ? shown[i] : text) + sep).join('')
}

// 双引号里的 $(…)、反引号和进程替换由本机 shell 先执行，终端那边只看得到结果；PowerShell 的括号表达式同理
function expandsLocally(command, dialect) {
  if (dialect !== 'powershell') return substitutions(command).length > 0
  const bare = command.replace(/`[\s\S]/g, '  ').replace(/'(?:[^']|'')*'/g, "''")
  return /[$@]\(/.test(bare) || bare.replace(/"[^"]*"/g, '""').includes('(')
}

export function hostScansTerminalInput(command, dialect = 'posix') {
  const segments = splitSegments(command, dialect).filter((part) => part.text.trim())
  if (segments.length !== 1 || expandsLocally(String(command), dialect)) return false
  const { head, args } = commandOf(segments[0].text)
  return /^yan(?:\.cmd|\.ps1)?$/.test(head) && args[0] === 'terminal' && ['run', 'write', 'keys'].includes(args[1])
}

const PROJECT_HOOK_REASON = '修改项目里会自动运行的钩子、扩展或任务配置：'
const GIT_EXEC_CONFIG_REASON = '修改会执行命令的 git 设置：'
// 这些位置写进去的内容会在 git 操作、打开项目或加载 pi 时被自动执行
const PROJECT_HOOK_PATHS = [['.git', 'hooks'], ['.git', 'config'], ['.husky'], ['.pi', 'extensions'], ['.pi', 'settings.json'], ['.pi', 'mcp.json'], ['.vscode', 'tasks.json']]
const GIT_EXEC_CONFIG_KEYS = /^(?:core\.(?:hookspath|fsmonitor|pager|editor|sshcommand|askpass|gitproxy)|sequence\.editor|diff\.external|gpg\.(?:[^.]+\.)?program|credential\.(?:.+\.)?helper|include\.path|includeif\..+\.path|alias\..+|pager\..+|filter\..+\.(?:clean|smudge|process)|diff\..+\.(?:textconv|command)|(?:diff|merge)tool\..+\.cmd|merge\..+\.driver|uploadpack\.packobjectshook|remote\..+\.(?:uploadpack|receivepack)|protocol\.(?:ext\.)?allow)$/i
const GIT_GLOBAL_VALUED = new Set(['-C', '-c', '--exec-path', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env'])
const GIT_CONFIG_VALUED = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment', '--value', '--url'])
const GIT_CONFIG_READS = /^(?:--get(?:-all|-regexp|-urlmatch|-color|-colorbool)?|-l|--list|--unset(?:-all)?|--remove-section|--rename-section|-e|--edit)$/
const GIT_CONFIG_SUBCOMMANDS = new Set(['get', 'list', 'unset', 'rename-section', 'remove-section', 'edit', 'get-color', 'get-colorbool'])

const PROJECT_HOOK_DIRS = new Set(['.git/hooks', '.husky', '.pi/extensions'])

// 'folder' 表示目标正好是钩子文件夹本身（如 mkdir -p .git/hooks），'inside' 表示写进了钩子文件或钩子文件夹里面
function projectHookTarget(target) {
  let found = null
  for (const path of windowsAliases(normalizePath(target))) {
    const parts = path.replace(/\/+$/, '').split('/')
    for (let at = 0; at < parts.length; at++) {
      for (const hook of PROJECT_HOOK_PATHS) {
        if (!hook.every((part, i) => parts[at + i] === part)) continue
        if (at + hook.length < parts.length || !PROJECT_HOOK_DIRS.has(hook.join('/'))) return 'inside'
        found = 'folder'
      }
      // 子模块与 worktree 下的 .git/modules/<name>/{hooks,config}、.git/worktrees/<name>/{hooks,config}
      if (parts[at] === '.git' && (parts[at + 1] === 'modules' || parts[at + 1] === 'worktrees')) {
        for (let j = at + 3; j < parts.length; j++) {
          if (parts[j] === 'config' && j === parts.length - 1) return 'inside'
          if (parts[j] === 'hooks') {
            if (j + 1 < parts.length) return 'inside'
            found = 'folder'
          }
        }
      }
    }
  }
  return found
}

// 把单纯建文件夹的片段换成空命令，再看还有没有别的写入落在钩子文件夹上
function withoutFolderCreation(command, dialect) {
  return splitSegments(command, dialect).map(({ text, sep }) => {
    const { head, args } = commandOf(text)
    const words = args.map(bare)
    const psFolder = (head === 'new-item' || head === 'ni') && words.some((word, i) => /^-i(?:t|temtype)$/i.test(words[i - 1] ?? '') && /^directory$/i.test(word))
    return (head === 'mkdir' || head === 'md' || psFolder ? 'true' : text) + sep
  }).join('')
}

function gitExecConfigKeys(command, dialect) {
  const keys = []
  for (const { text } of splitSegments(command, dialect)) {
    const rawParts = tokens(stripGrouping(text))
    for (const part of rawParts) {
      const keyEnv = /^GIT_CONFIG_KEY_\d+=(.+)$/i.exec(part)
      if (keyEnv) {
        const key = unquote(keyEnv[1])
        if (GIT_EXEC_CONFIG_KEYS.test(key)) keys.push(key)
        continue
      }
      const paramEnv = /^GIT_CONFIG_PARAMETERS=(.+)$/i.exec(part)
      if (paramEnv) {
        const val = unquote(paramEnv[1])
        for (const m of val.matchAll(/['"]?([a-z0-9._-]+)=/gi)) {
          if (GIT_EXEC_CONFIG_KEYS.test(m[1])) keys.push(m[1])
        }
      }
    }
    const { head, args } = commandOf(text)
    if (head !== 'git') continue
    const words = args.map(bare)
    let at = 0
    while (at < words.length && words[at].startsWith('-')) {
      const [flag, inline] = words[at].split(/=(.*)/s)
      if (flag === '-c' || flag === '--config-env') {
        const pair = inline ?? words[at + 1] ?? ''
        const key = pair.split('=')[0]
        if (GIT_EXEC_CONFIG_KEYS.test(key)) keys.push(key)
      } else if (/^-c.+/.test(words[at])) {
        const key = words[at].slice(2).split('=')[0]
        if (GIT_EXEC_CONFIG_KEYS.test(key)) keys.push(key)
      }
      at += GIT_GLOBAL_VALUED.has(flag) && inline === undefined ? 2 : 1
    }
    if (words[at] !== 'config') continue
    const positional = []
    let reads = false
    for (let i = at + 1; i < words.length; i++) {
      const [flag, inline] = words[i].split(/=(.*)/s)
      if (GIT_CONFIG_READS.test(flag)) reads = true
      const beforeKey = positional.length === 0 || (positional.length === 1 && positional[0] === 'set')
      if ((flag.startsWith('-') && beforeKey) || (/^--?[a-z]/i.test(flag) && GIT_CONFIG_VALUED.has(flag))) {
        if (GIT_CONFIG_VALUED.has(flag) && inline === undefined) i++
        continue
      }
      positional.push(words[i])
    }
    if (GIT_CONFIG_SUBCOMMANDS.has(positional[0])) continue
    const [key, value] = positional[0] === 'set' ? positional.slice(1) : positional
    if (!reads && key && value !== undefined && GIT_EXEC_CONFIG_KEYS.test(key)) keys.push(key)
  }
  return keys
}

export function detectDanger(toolName, input, cwd, options = {}) {
  const reasons = []
  const name = String(toolName ?? '')
  if (name === 'bash' || name === 'powershell') {
    const command = String(input?.command ?? '')
    const dialect = toolDialect(name)
    if (!hostScansTerminalInput(command, dialect)) {
      scanCommand(command, reasons, 0, cwd, options.base === undefined ? cwd : options.base, dialect)
      const scope = options.base === undefined ? undefined : { base: options.base, vars: new Map() }
      reasons.push(...projectRootRemovals(command, cwd, 0, scope, dialect))
      reasons.push(...gitExecConfigKeys(command, dialect).map((key) => `${GIT_EXEC_CONFIG_REASON}${key}`))
    }
    const writeScope = () => (options.base === undefined ? undefined : { base: options.base, vars: new Map() })
    let intoFolders
    for (const { target, limit } of shellWrites(command, cwd, 0, writeScope(), dialect)) {
      if (limit) reasons.push(limit)
      const hook = target ? projectHookTarget(target) : null
      if (hook === 'folder') intoFolders ??= new Set(shellWrites(withoutFolderCreation(command, dialect), cwd, 0, writeScope(), dialect).map((write) => write.target))
      if (touchesHostConfig(target, cwd)) reasons.push(`${HOST_CONFIG_REASON}${target}`)
      else if (hook === 'inside' || (hook === 'folder' && intoFolders.has(target))) reasons.push(`${PROJECT_HOOK_REASON}${target}`)
      if (target && autorunPath(target)) reasons.push(`${AUTORUN_PATH_REASON}${target}`)
      if (target && sensitiveOutside(target, cwd)) reasons.push(`修改项目之外的系统或凭证文件：${target}`)
    }
    if (/\bsudo\b/i.test(command) && reasons.length === 0 && /\brm\b/i.test(command)) reasons.push('以管理员身份删除文件')
  } else if (FILE_TOOLS.has(name)) {
    const raw = fileToolPath(input?.path ?? input?.file_path ?? input?.filePath)
    if (typeof raw === 'string' && raw.trim()) {
      const base = cwd || process.cwd()
      const abs = isAbsolutePath(raw) ? raw : `${String(base).replace(/[\\/]+$/, '')}/${raw}`
      const normalized = physicalPath(normalizePath(abs))
      if (touchesHostConfig(normalized, base)) reasons.push(`${HOST_CONFIG_REASON}${normalized}`)
      else if (projectHookTarget(normalized)) reasons.push(`${PROJECT_HOOK_REASON}${abs}`)
      if (autorunPath(normalized)) reasons.push(`${AUTORUN_PATH_REASON}${abs}`)
      if (sensitiveOutside(normalized, base)) reasons.push(`修改项目之外的系统或凭证文件：${abs}`)
    }
  }
  reasons.push(...credentialAccess(name, input, cwd), ...vaultCredentialAccess(name, input, cwd))
  return [...new Set(reasons)]
}

// 砚的远程控制给每台电脑写的 ssh 别名；连到这些别名和设置里添加的 Linux 主机的 ssh 才按远端命令判断
const SSH_ALIAS = /^inkstone-[a-z0-9-]{1,40}$/
const LINUX_HOST = /^[a-z0-9][a-z0-9._-]{0,127}$/
const SSH_VALUED_FLAGS = new Set('BbcDEeFIiJLlmOoPpQRSWw'.split(''))
const SSH_EXEC_OPTIONS = /^(?:proxycommand|localcommand|permitlocalcommand|remotecommand|knownhostscommand|match)\b/i
// 远端路径不在本机；相对路径落在远端家目录里，按「项目内」看待，绝对路径和 ~ 按项目外
const SSH_REMOTE_HOME = '/inkstone-ssh-remote-home'

function sshWord(word) {
  const text = String(word ?? '')
  if (text.length >= 2 && text[0] === "'" && text.endsWith("'")) return text.slice(1, -1)
  if (text.length >= 2 && text[0] === '"' && text.endsWith('"')) return text.slice(1, -1).replace(/\\(["\\$`])/g, '$1')
  return text
}

function sshInvocation(args) {
  const options = []
  let i = 0
  const readOptions = () => {
    for (; i < args.length; i++) {
      const arg = sshWord(args[i])
      if (arg === '--') { i += 1; break }
      if (!arg.startsWith('-') || arg.length < 2) break
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j]
        if (!SSH_VALUED_FLAGS.has(flag)) continue
        const value = arg.slice(j + 1) || sshWord(args[++i] ?? '')
        options.push({ flag, value })
        break
      }
    }
  }
  readOptions()
  const destination = sshWord(args[i++] ?? '').replace(/^ssh:\/\//i, '')
  const host = destination.slice(destination.lastIndexOf('@') + 1).replace(/:\d+$/, '').toLowerCase()
  // OpenSSH 允许参数写在主机名后面：ssh devbox -t "<命令>"
  readOptions()
  return { options, host, rest: args.slice(i) }
}

/**
 * 经 SSH 在另一台电脑上跑的命令：引号里的远端命令按本机规则判断，危险的照常问；用户在本会话 @ 过的只免去「看不到远端内容」的询问。
 * hosts 是设置里添加的 Linux 主机；null 表示名单读不出来，这时每个 ssh 目标都按远端命令判断
 */
export function sshRemoteDanger(toolName, input, allowed = [], hosts = []) {
  const name = String(toolName ?? '')
  const out = { reasons: [], critical: [] }
  if (name !== 'bash' && name !== 'powershell') return out
  const home = normalizePath(homedir()).replace(/\/$/, '')
  const inspect = ({ options, host, rest }, piped) => {
    const known = SSH_ALIAS.test(host) || hosts?.includes(host)
    // 主机名来自变量时分不清是哪台，只看得见的远端命令照样判断
    if (!known && hosts !== null && !(hosts.length && /[$`%]/.test(host))) return
    const place = known || LINUX_HOST.test(host) ? host : '远程主机'
    if (known) {
      for (const { flag, value } of options) {
        if (flag === 'o' && SSH_EXEC_OPTIONS.test(value.trim())) out.reasons.push(`SSH 参数会另外执行命令：-o ${value}`)
      }
    }
    const redirect = rest.findIndex((word) => /^\d*[<>]/.test(word))
    const words = (redirect < 0 ? rest : rest.slice(0, redirect)).map(sshWord)
    const stdin = redirect >= 0 && rest.slice(redirect).some((word) => /^\d*</.test(word))
    const remote = words.join(' ').trim()
    if (known && (!remote || piped || stdin) && !allowed.includes(host)) {
      out.reasons.push(`经 SSH 在 ${host} 上运行的命令看不到（交互登录，或经管道、重定向送进去的脚本）`)
    }
    if (!remote) return
    // 规则会把 ~ 展开成本机家目录，理由里换回来；远端命令自己写了同样路径时不动
    const expanded = home && !normalizePath(remote).includes(home) ? home : null
    const say = (reason) => `在 ${place} 上：${expanded ? reason.split(expanded).join('~') : reason}`
    for (const tool of ['bash', 'powershell']) {
      const found = dangerReasons(tool, { command: remote }, SSH_REMOTE_HOME)
      out.reasons.push(...found.reasons.map(say))
      out.critical.push(...found.critical.map(say))
    }
  }
  const scan = (command, dialect, depth) => {
    if (depth > MAX_SHELL_DEPTH) { out.reasons.push(SHELL_TOO_DEEP); out.critical.push(SHELL_TOO_DEEP); return }
    const segments = splitSegments(command, dialect)
    segments.forEach(({ text }, index) => {
      const { head, args } = commandOf(text)
      if (head === 'ssh') inspect(sshInvocation(args), index > 0 && segments[index - 1].sep === '|')
      for (const inner of substitutions(text)) scan(inner, dialect, depth + 1)
      const wrapped = shellBody(text)
      if (wrapped) scan(unwrapShellBody(wrapped), dialectOf(head), depth + 1)
    })
  }
  scan(String(input?.command ?? ''), toolDialect(name), 0)
  return { reasons: [...new Set(out.reasons)], critical: [...new Set(out.critical)] }
}

export function mcpApprovalNeeded(annotations) {
  const hints = annotations && typeof annotations === 'object' ? annotations : {}
  if (hints.destructiveHint === true) return true
  if (hints.readOnlyHint === true) return false
  const mayDestroy = hints.destructiveHint ?? true
  const mayReachOutside = hints.openWorldHint ?? true
  return mayDestroy || mayReachOutside
}

export function mcpTarget(toolName) {
  const match = /^mcp__(.+?)__(.+)$/.exec(String(toolName ?? ''))
  return { server: match?.[1] ?? '', tool: match?.[2] ?? String(toolName ?? '') }
}

export function mcpCallDanger(toolName, annotations) {
  const name = String(toolName ?? '')
  if (!name.startsWith('mcp__')) return []
  if (!mcpApprovalNeeded(annotations)) return []
  const { server, tool } = mcpTarget(name)
  const target = [server, tool].filter(Boolean).join(' / ')
  return [`MCP 工具可能修改数据或对外操作：${target}`]
}

function toolAnnotations(pi, toolName) {
  try {
    const tools = pi?.getAllTools?.()
    if (!Array.isArray(tools)) return undefined
    const found = tools.find((item) => (typeof item === 'string' ? item : item?.name) === toolName)
    return found && typeof found === 'object' ? found.annotations : undefined
  } catch {
    return undefined
  }
}

const WRITE_COMMANDS_ALL_ARGS = new Set([
  'rm', 'rmdir', 'del', 'erase', 'rd', 'mkdir', 'md', 'touch', 'chmod', 'chown', 'mv', 'move', 'ren', 'rename',
  'remove-item', 'ri', 'new-item', 'ni', 'move-item', 'mi', 'rename-item', 'rni', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'clear-content',
  'export-csv', 'epcsv', 'export-clixml', 'tee-object'
])
const WRITE_COMMANDS_LAST_ARG = new Set(['cp', 'copy', 'xcopy', 'robocopy', 'ln', 'install', 'copy-item', 'ci', 'cpi', 'rsync', 'scp'])
const PS_PATH_FLAGS = new Set(['-path', '-literalpath', '-lp', '-filepath', '-destination', '-name', '-pspath'])
const PS_VALUE_AFTER_PATH = new Set(['set-content', 'sc', 'add-content', 'ac', 'out-file', 'export-csv', 'epcsv', 'export-clixml', 'tee-object'])
const PS_WRITE_COMMANDS = new Set([
  'remove-item', 'ri', 'new-item', 'ni', 'move-item', 'mi', 'rename-item', 'rni', 'copy-item', 'ci', 'cpi',
  'set-content', 'sc', 'add-content', 'ac', 'out-file', 'clear-content', 'export-csv', 'epcsv', 'export-clixml', 'tee-object'
])
const PS_NON_PATH_VALUED = new Set([
  '-value', '-v', '-val', '-valu',
  '-filter', '-fi', '-fil', '-filt', '-filte',
  '-include', '-inc', '-incl', '-inclu', '-includ',
  '-exclude', '-exc', '-excl', '-exclu', '-exclud',
  '-encoding', '-enc', '-enco', '-encod', '-encodi', '-encodin',
  '-credential', '-cred', '-stream', '-itemtype', '-type', '-width', '-delimiter', '-newname', '-inputobject', '-depth', '-attributes'
])

function isPsPathFlag(flag) {
  const lower = String(flag ?? '').toLowerCase()
  if (PS_PATH_FLAGS.has(lower)) return true
  if (/^-p(?:a(?:t(?:h)?)?)?$/.test(lower)) return true
  if (/^-lit(?:e(?:r(?:a(?:l(?:p(?:a(?:t(?:h)?)?)?)?)?)?)?)?$/.test(lower)) return true
  if (/^-filep(?:a(?:t(?:h)?)?)?$/.test(lower)) return true
  if (/^-dest(?:i(?:n(?:a(?:t(?:i(?:o(?:n)?)?)?)?)?)?)?$/.test(lower)) return true
  if (/^-na(?:m(?:e)?)?$/.test(lower)) return true
  return false
}

function expandHome(text) {
  return String(text)
    .replace(/^(~|\$home|\$\{home\}|%userprofile%|%homepath%|!userprofile!|!homepath!|\$env:userprofile)(?=[\\/]|$)/i, homedir())
}

function expandEnv(text) {
  const lookup = (name) => {
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase())
    return key ? process.env[key] : undefined
  }
  return String(text)
    .replace(/^\$env:([a-z_]\w*)/i, (all, name) => lookup(name) ?? all)
    .replace(/^%([a-z_]\w*)%/i, (all, name) => lookup(name) ?? all)
    .replace(/^!([a-z_]\w*)!/i, (all, name) => lookup(name) ?? all)
    .replace(/^\$\{?(TMPDIR|TEMP|TMP)\}?(?=[\\/]|$)/, (all, name) => lookup(name) ?? all)
}

function resolveTarget(raw, cwd) {
  const cleaned = expandHome(expandEnv(String(raw ?? '').trim().replace(/^["']+|["']+$/g, '')))
  if (!cleaned) return ''
  const fixed = cleaned.replace(/[*?].*$/, '')
  const base = String(cwd || process.cwd()).replace(/[\\/]+$/, '')
  return physicalPath(normalizePath(isAbsolutePath(fixed) ? fixed : `${base}/${fixed}`))
}

const HOST_CONFIG_REASON = '修改 pi 或砚的配置、凭据或扩展：'
const UNKNOWN_BASE_NOTE = '（命令切换目录后无法确定写入位置）'

function canonicalRoot(p) {
  return physicalPath(normalizePath(p)).replace(/\/$/, '')
}

function hostConfigAreas() {
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.inkstone', 'pi-agent')
  const dataDir = process.env.YAN_DATA_DIR?.trim() || join(homedir(), '.inkstone', 'yan')
  return {
    roots: [join(homedir(), '.pi'), join(homedir(), '.inkstone'), agentDir, dataDir].map(canonicalRoot),
    outputs: [join(dataDir, 'tmp'), join(dataDir, 'artifacts')].map(canonicalRoot)
  }
}

function touchesHostConfig(target, cwd) {
  if (!target) return false
  const { roots, outputs } = hostConfigAreas()
  if (!windowsAliases(target).some((t) => isInside(t, roots) && !isInside(t, outputs))) return false
  return !isInside(canonicalRoot(cwd || process.cwd()), roots)
}

function allowedRoots(cwd, prefs) {
  const list = [cwd, tmpdir(), '/tmp', '/var/tmp', ...hostConfigAreas().outputs, ...(prefs.allowRoots ?? [])]
  return list.filter((p) => typeof p === 'string' && p.trim()).map(canonicalRoot)
}

function isInside(target, roots) {
  return roots.some((root) => root && (target === root || target.startsWith(`${root}/`)))
}

const REDIRECT = /(?<![<>=-])\d?>{1,2}(?![&=>])\s*("[^"]+"|'[^']+'|[^\s;&|<>]+)/g
const LOCATION_COMMANDS = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'push-location', 'pop-location'])
const CLONE_VALUE_FLAGS = new Set(['-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '-j', '--jobs', '--reference', '--separate-git-dir', '--template', '-u', '--upload-pack', '--filter'])

function unquote(text) {
  return String(text ?? '').trim().replace(/^["']+|["']+$/g, '')
}

function flagValues(args, names, { ignoreCase = false } = {}) {
  const wanted = names.map((name) => (ignoreCase ? name.toLowerCase() : name))
  const out = []
  args.forEach((arg, index) => {
    const flag = ignoreCase ? arg.toLowerCase() : arg
    for (const name of wanted) {
      if (flag === name && args[index + 1] !== undefined) out.push(args[index + 1])
      else if (name.startsWith('--') && flag.startsWith(`${name}=`)) out.push(arg.slice(name.length + 1))
    }
  })
  return out
}

function nextLocation({ head, args }, base) {
  if (head === 'popd' || head === 'pop-location') return null
  const plain = args.filter((arg) => !/^\d?[<>]/.test(arg))
  const flagged = flagValues(plain, ['-path', '-literalpath'], { ignoreCase: true })
  const skipDriveFlag = (head === 'cd' || head === 'chdir') && /^\/d$/i.test(plain[0] ?? '') && plain.length > 1
  const target = flagged[0] ?? (skipDriveFlag ? plain[1] : plain.find((arg) => !/^-./.test(arg)))
  if (target === undefined) return head === 'cd' || head === 'chdir' ? canonicalRoot(homedir()) : base
  const cleaned = expandHome(expandEnv(unquote(target)))
  if (!cleaned || cleaned === '-' || /[$%`(]/.test(cleaned)) return null
  if (base === null && !isAbsolutePath(cleaned)) return null
  return resolveTarget(cleaned, base ?? '')
}

function psColonValues(args, names) {
  return args.flatMap((arg) => {
    const colon = /^(-[a-z]+):(.+)$/i.exec(arg)
    return colon && names.includes(colon[1].toLowerCase()) ? [colon[2]] : []
  })
}

function psFlagValues(args, names) {
  return [...flagValues(args, names, { ignoreCase: true }), ...psColonValues(args, names)]
}

function withoutRedirects(args) {
  const out = []
  for (let i = 0; i < args.length; i++) {
    if (/^\d?(?:>{1,2}|<)&?$/.test(args[i])) { i += 1; continue }
    if (/^\d?[<>]/.test(args[i])) continue
    out.push(args[i])
  }
  return out
}

function inPlaceTargets(head, raw) {
  const args = withoutRedirects(raw)
  const cluster = head === 'sed' ? /^-[nrEsuz]*i/ : /^-[anpslwWTtUuXv]*i/
  const inPlace = args.some((arg) => (head === 'sed' && /^--in-place(?:=|$)/.test(arg)) || cluster.test(arg))
  if (!inPlace) return []
  const files = []
  let script = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') { files.push(...args.slice(i + 1)); break }
    if (/^--(?:expression|file)=/.test(arg)) { script = true; continue }
    if (['--expression', '--file', '--line-length'].includes(arg)) { script ||= arg !== '--line-length'; i += 1; continue }
    if (/^-[a-zA-Z]/.test(arg)) {
      const letters = arg.slice(1).split('i')[0]
      const takesScript = head === 'sed' ? /^[a-zA-Z]*[ef]$/.test(letters) : /[eE]$/.test(letters)
      if (takesScript && !arg.slice(1).includes('i')) { script = true; i += 1 }
      else if (head === 'sed' && /^[a-zA-Z]*l$/.test(letters) && !arg.slice(1).includes('i')) i += 1
      continue
    }
    if (/^-/.test(arg)) continue
    files.push(arg)
  }
  return script ? files : files.slice(1)
}

// 按引号边界扫描真正的输出/读写重定向目标，避免把字符串字面量里的 > 当成写文件
function redirectTargets(segment, dialect = 'posix') {
  const text = withoutHeredocBodies(segment)
  const escapes = dialect === 'posix'
  const out = []
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (escapes && quote === '"' && ch === '\\' && i + 1 < text.length) { i++; continue }
      if (dialect === 'powershell' && quote === '"' && ch === '`' && i + 1 < text.length) { i++; continue }
      if (ch === quote) quote = null
      continue
    }
    if (escapes && ch === '\\' && i + 1 < text.length) { i++; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    let opLen = 0
    if (ch === '<' && text[i + 1] === '>') {
      const prev = i > 0 ? text[i - 1] : ''
      if (!/[<>=-]/.test(prev)) opLen = 2
    } else if (ch === '>') {
      const prev = i > 0 ? text[i - 1] : ''
      const prev2 = i > 1 ? text[i - 2] : ''
      const badPrev = /[<>=-]/.test(prev) || (/\d/.test(prev) && /[<>=-]/.test(prev2))
      if (!badPrev) {
        const next = text[i + 1] ?? ''
        if (next === '>') {
          const after = text[i + 2] ?? ''
          if (!/[&=>]/.test(after)) opLen = 2
        } else if (escapes && next === '&' && /^&\s*[^\s\d-]/.test(text.slice(i + 1))) {
          opLen = 2
        } else if (!/[&=>]/.test(next)) {
          opLen = 1
        }
      }
    }
    if (!opLen) continue
    let j = i + opLen
    while (j < text.length && /\s/.test(text[j])) j++
    if (j >= text.length) break
    let word = ''
    let wq = null
    while (j < text.length) {
      const c = text[j]
      if (wq) {
        word += c
        if (escapes && wq === '"' && c === '\\' && j + 1 < text.length) { word += text[++j]; j++; continue }
        if (c === wq) wq = null
        j++
        continue
      }
      if (c === '"' || c === "'") { wq = c; word += c; j++; continue }
      if (c === '$' && text[j + 1] === '(') { const end = substitutionEnd(text, j); word += text.slice(j, end); j = end; continue }
      if (/[\s;&|<>)]/.test(c)) break
      word += c
      j++
    }
    if (word) out.push(word)
    i = j - 1
  }
  return out
}

function toolWriteTargets(head, args, dialect = 'posix') {
  if (head === 'sed' || head === 'perl') return inPlaceTargets(head, args)
  if (head === 'dd') return args.filter((arg) => /^of=./i.test(arg)).map((arg) => arg.slice(3))
  if (head === 'truncate') {
    const files = []
    for (let i = 0; i < args.length; i++) {
      if (['-s', '--size', '-r', '--reference'].includes(args[i])) { i += 1; continue }
      if (!/^-/.test(args[i]) && !/^\d?[<>]/.test(args[i])) files.push(args[i])
    }
    return files
  }
  if (['7z', '7za', '7zr'].includes(head)) {
    const verb = String(args[0] ?? '').toLowerCase()
    const outputs = args.filter((arg) => /^-o./i.test(arg)).map((arg) => arg.slice(2))
    if (['a', 'u', 'd', 'rn'].includes(verb)) return [args.slice(1).find((arg) => !/^-/.test(arg)), ...outputs].filter(Boolean)
    if (['x', 'e'].includes(verb)) return outputs.length ? outputs : ['.']
    return outputs
  }
  if (head === 'curl') {
    const bundled = args.flatMap((arg, index) => (/^-[a-zA-Z]+o$/.test(arg) && args[index + 1] !== undefined ? [args[index + 1]] : []))
    const attached = args.flatMap((arg) => (/^-o./.test(arg) ? [arg.slice(2)] : []))
    const psOut = dialect === 'powershell' ? psFlagValues(args, ['-o', '-ou', '-out', '-outf', '-outfi', '-outfil', '-outfile']) : []
    const files = [...flagValues(args, ['-o', '--output']), ...bundled, ...attached, ...psOut]
    const dirs = flagValues(args, ['--output-dir'])
    const remoteName = args.some((arg) => arg === '--remote-name' || arg === '--remote-name-all' || /^-[a-zA-Z]*O[a-zA-Z]*$/.test(arg))
    return [...files, ...dirs, ...(remoteName && !dirs.length ? ['.'] : [])]
  }
  if (head === 'wget') {
    const bundled = args.flatMap((arg, index) => (/^-[a-zA-Z]+O$/.test(arg) && args[index + 1] !== undefined ? [args[index + 1]] : []))
    const attached = args.flatMap((arg) => (/^-O./.test(arg) ? [arg.slice(2)] : []))
    const psOut = dialect === 'powershell' ? psFlagValues(args, ['-o', '-ou', '-out', '-outf', '-outfi', '-outfil', '-outfile']) : []
    const files = [...flagValues(args, ['-O', '--output-document']), ...bundled, ...attached, ...psOut]
    const dirs = flagValues(args, ['-P', '--directory-prefix'])
    return files.length || dirs.length ? [...files, ...dirs] : ['.']
  }
  if (head === 'certutil') {
    if (!args.some((arg) => /^[-/]urlcache$/i.test(unquote(arg)))) return []
    const nonFlags = args.filter((arg) => !/^[-/]/.test(unquote(arg)) && !HTTP_URL.test(arg))
    return nonFlags.length ? [nonFlags[nonFlags.length - 1]] : []
  }
  if (head === 'bitsadmin') {
    if (!args.some((arg) => /^[-/](?:transfer|addfile)$/i.test(unquote(arg)))) return []
    const nonFlags = args.filter((arg) => !/^[-/]/.test(unquote(arg)) && !HTTP_URL.test(arg))
    return nonFlags.length ? [nonFlags[nonFlags.length - 1]] : []
  }
  if (['iwr', 'invoke-webrequest', 'irm', 'invoke-restmethod'].includes(head)) {
    return psFlagValues(args, ['-o', '-ou', '-out', '-outf', '-outfi', '-outfil', '-outfile'])
  }
  if (head === 'git') {
    const cloneAt = args.findIndex((arg) => arg === 'clone')
    if (cloneAt >= 0) {
      const rest = args.slice(cloneAt + 1)
      const sepDirs = flagValues(rest, ['--separate-git-dir'])
      const positional = []
      for (let i = 0; i < rest.length; i++) {
        if (CLONE_VALUE_FLAGS.has(rest[i])) { i++; continue }
        if (!/^-/.test(rest[i])) positional.push(rest[i])
      }
      return [positional[1] ?? '.', ...sepDirs]
    }
    const wtAt = args.findIndex((arg) => arg === 'worktree')
    if (wtAt >= 0 && args[wtAt + 1] === 'add') {
      const rest = args.slice(wtAt + 2)
      const positional = []
      for (let i = 0; i < rest.length; i++) {
        if (['-b', '-B', '--reason'].includes(rest[i])) { i++; continue }
        if (!/^-/.test(rest[i])) positional.push(rest[i])
      }
      return positional[0] ? [positional[0]] : []
    }
    const archAt = args.findIndex((arg) => arg === 'archive')
    if (archAt >= 0) return flagValues(args.slice(archAt + 1), ['-o', '--output'])
    const bunAt = args.findIndex((arg) => arg === 'bundle')
    if (bunAt >= 0 && args[bunAt + 1] === 'create') {
      const file = args.slice(bunAt + 2).find((arg) => !/^-/.test(arg))
      return file ? [file] : []
    }
    return []
  }
  if (head === 'tar') {
    const dirs = flagValues(args, ['-C', '--directory'])
    const extract = /^[a-wyzA-Z]*x[a-zA-Z]*$/.test(args[0] ?? '') || args.some((arg) => arg === '--extract' || arg === '--get' || /^-[a-zA-Z]*x[a-zA-Z]*$/.test(arg))
    const bundles = args.flatMap((arg, index) => (/^-[a-zA-Z]+$/.test(arg) || (index === 0 && /^[a-zA-Z]+$/.test(arg)) ? [{ letters: arg.replace(/^-/, ''), index }] : []))
    const creates = bundles.some(({ letters }) => /[cru]/.test(letters)) || args.some((arg) => ['--create', '--append', '--update', '--concatenate'].includes(arg))
    const archives = creates
      ? [...flagValues(args, ['--file']), ...bundles.filter(({ letters }) => letters.includes('f')).flatMap(({ index }) => (args[index + 1] !== undefined ? [args[index + 1]] : []))]
      : []
    return [...(dirs.length ? dirs : extract ? ['.'] : []), ...archives]
  }
  if (head === 'unzip') {
    const dirs = flagValues(args, ['-d'])
    return dirs.length ? dirs : ['.']
  }
  if (head === 'expand-archive') {
    const dirs = psFlagValues(args, ['-destinationpath'])
    if (dirs.length) return dirs
    const plain = withoutRedirects(args)
    const named = plain.some((arg) => /^-(?:path|literalpath)(?::|$)/i.test(arg))
    const positional = plain.filter((arg, index) => !/^-/.test(arg) && !/^-(?:path|literalpath)$/i.test(plain[index - 1] ?? ''))
    return [positional[named ? 0 : 1] ?? '.']
  }
  return []
}

export function withoutHeredocBodies(segment, quotedOnly = false) {
  let text = String(segment ?? '')
  let from = 0
  for (;;) {
    const at = text.indexOf('<<', from)
    if (at < 0) return text
    const found = heredocDelimiter(text, at)
    if (!found || (quotedOnly && !found.quoted)) { from = at + 2; continue }
    const lineEnd = text.indexOf('\n', at + found.length)
    if (lineEnd < 0) return text
    const lines = text.slice(lineEnd + 1).split('\n')
    const end = lines.findIndex((line) => line.trim() === found.tag)
    const rest = end < 0 ? '' : lines.slice(end + 1).join('\n')
    text = `${text.slice(0, lineEnd)}${rest ? `\n${rest}` : ''}`
    from = lineEnd
  }
}

function psWriteSplit(args) {
  const flagged = []
  const positional = []
  const plain = withoutRedirects(args)
  for (let i = 0; i < plain.length; i++) {
    const arg = plain[i]
    const colon = /^(-[a-z]+):(.+)$/i.exec(arg)
    if (colon) {
      if (isPsPathFlag(colon[1])) flagged.push(colon[2])
      continue
    }
    const lower = arg.toLowerCase()
    if (isPsPathFlag(lower)) {
      if (plain[i + 1] !== undefined) flagged.push(plain[++i])
      continue
    }
    if (PS_NON_PATH_VALUED.has(lower)) { i += 1; continue }
    if (/^-/.test(arg)) continue
    positional.push(arg)
  }
  return { flagged, positional }
}

function segmentWriteTargets(segment, { head, args }, dialect = 'posix') {
  const out = []
  for (const target of redirectTargets(segment, dialect)) out.push(target)
  if (head === 'yan') {
    args.forEach((arg, index) => { if (arg === '--output' && args[index + 1]) out.push(args[index + 1]) })
  }
  const usePsSplit = PS_WRITE_COMMANDS.has(head) || (dialect === 'powershell' && (WRITE_COMMANDS_ALL_ARGS.has(head) || WRITE_COMMANDS_LAST_ARG.has(head)))
  const psParsed = usePsSplit ? psWriteSplit(args) : null
  const positional = psParsed
    ? psParsed.positional
    : withoutRedirects(args).filter((a) => !/^-/.test(a) && !isWindowsSwitchArg(a, head, dialect))
  if (head === 'tee') out.push(...positional)
  else if (head === 'robocopy') {
    if (positional[1]) out.push(positional[1])
  } else if (WRITE_COMMANDS_ALL_ARGS.has(head)) {
    const flagged = psParsed ? psParsed.flagged : flagValues(args, [...PS_PATH_FLAGS], { ignoreCase: true }).filter(Boolean)
    const colonFlags = psParsed ? [] : psColonValues(args, [...PS_PATH_FLAGS])
    out.push(...(flagged.length ? flagged : PS_VALUE_AFTER_PATH.has(head) ? positional.slice(0, 1) : positional), ...colonFlags)
  } else if (WRITE_COMMANDS_LAST_ARG.has(head)) {
    const flagged = psParsed ? psParsed.flagged : flagValues(args, ['-destination', '-path'], { ignoreCase: true }).filter(Boolean)
    const destination = flagValues(args, ['-destination'], { ignoreCase: true }).length > 0 || args.some((a) => /^-dest/i.test(a))
    const colonFlags = psParsed ? [] : psColonValues(args, ['-destination', '-path'])
    out.push(...(flagged.length ? flagged : positional.slice(-1)), ...colonFlags, ...flagValues(args, ['-t', '--target-directory']), ...(destination ? [] : positional.slice(-1)))
  }
  out.push(...toolWriteTargets(head, args, dialect))
  return out
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g

function fileToolPath(raw) {
  if (typeof raw !== 'string') return raw
  let text = raw.replace(UNICODE_SPACES, ' ')
  if (text.trimStart().startsWith('@')) text = text.trimStart().slice(1)
  if (process.platform === 'win32') text = text.replace(/^\/mnt\/([a-z])(?=\/|$)/i, '$1:')
  if (/^~(?:[\\/]|$)/.test(text)) return homedir() + text.slice(1)
  if (!/^file:\/\//i.test(text)) return text
  try {
    return fileURLToPath(text)
  } catch {
    return text
  }
}

const LOOP_ITEM = Symbol('loop-item')
const TEMP_DIR = Symbol('temp-dir')
const UNKNOWN_VARIABLE_NOTE = '（写入目标含无法静态确定的变量或表达式，无法判断位置）'
const RAW_TARGET_MAX = 80

function shownTarget(raw) {
  const text = unquote(raw).replace(/\s+/g, ' ').trim()
  return text.length > RAW_TARGET_MAX ? `${text.slice(0, RAW_TARGET_MAX)}…` : text
}

function variableValue(rawValue) {
  const value = unquote(rawValue).replace(/"/g, '')
  if (/^(?:\$\(mktemp\)|`mktemp`)$/.test(value)) return TEMP_DIR
  // 算术结果只会是整数，不会带出目录
  if (/^\$\(\((?:(?!\$\(|\)\))[^`])*\)\)$/.test(value)) return LOOP_ITEM
  if (/New-TemporaryFile|GetTemp(?:Path|FileName)|^\$env:(?:TEMP|TMP)\b/i.test(value)) return TEMP_DIR
  if (/\$\(|`|^\(|^\[/.test(value)) return null
  return value
}

function loopValue(list) {
  return /(?:^|\s|["'(])(?:[a-z]:|[\\/]|~)/i.test(list) ? null : LOOP_ITEM
}

function rememberVariables(segment, vars, upstream = null, budget) {
  const text = segment.trim()
  let match = /^\$([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(text)
  if (match) { vars.set(match[1].toLowerCase(), variableValue(match[2])); return }
  match = /\bfor\s+([A-Za-z_]\w*)\s+in\b([\s\S]*)$/.exec(text)
  if (match) {
    let value = loopValue(match[2])
    if (budget && match[2].includes('{') && /^(?:(?:do|then|else)\s+)?for\s/.test(text)) {
      value = braceLoop(tokens(match[2], 'posix'), budget)
    }
    vars.set(match[1], value)
    return
  }
  match = /\bforeach\s*\(\s*\$([A-Za-z_]\w*)\s+in\b([^)]*)\)/i.exec(text)
  if (match) vars.set(match[1].toLowerCase(), loopValue(match[2]))
  match = /\bread\s+(?:-\w+\s+)*([A-Za-z_]\w*)\s*$/.exec(text)
  if (match) vars.set(match[1], upstream ? loopValue(upstream) : LOOP_ITEM)
  const parts = tokens(text)
  let index = /^(?:export|local|readonly|declare)$/.test(parts[0] ?? '') ? 1 : 0
  for (; index < parts.length; index++) {
    const assignment = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(parts[index])
    if (!assignment) break
    vars.set(assignment[1], DYNAMIC_VARIABLE.test(assignment[1]) ? null : variableValue(assignment[2]))
  }
  if (parts[0] === 'unset') for (const name of parts.slice(1)) vars.set(name, null)
}

function lookupVariable(name, vars) {
  if (vars.has(name)) return vars.get(name)
  if (vars.has(name.toLowerCase())) return vars.get(name.toLowerCase())
  if (name === '_' || name === 'RANDOM' || /^psitem$/i.test(name)) return LOOP_ITEM
  const key = Object.keys(process.env).find((k) => k === name) ?? Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? process.env[key] : undefined
}

function substituteVariables(text, base, vars, depth = 0, dialect = 'posix') {
  let unknown = false
  const varRe = dialect === 'cmd'
    ? /\$(?:\{([A-Za-z_]\w*)[^}]*\}|([A-Za-z_]\w*))|!([A-Za-z_]\w*)!/g
    : /\$(?:\{([A-Za-z_]\w*)[^}]*\}|([A-Za-z_]\w*))/g
  const replaced = text.replace(varRe, (_all, braced, plain, delayed) => {
    const name = braced ?? plain ?? delayed
    if (/^pwd$/i.test(name)) {
      if (base === null) unknown = true
      return base ?? ''
    }
    if (/^(?:home|userprofile)$/i.test(name)) return homedir().replace(/\\/g, '/')
    const value = lookupVariable(name, vars)
    if (value === LOOP_ITEM) return 'item'
    if (value === TEMP_DIR) return tmpdir().replace(/\\/g, '/')
    if (typeof value !== 'string' || depth > 4) { unknown = true; return '' }
    const inner = /[$`]/.test(value) ? substituteVariables(value, base, vars, depth + 1, dialect) : value
    if (inner === null) { unknown = true; return '' }
    return inner
  })
  const unresolved = dialect === 'cmd' ? /[$`]|%[A-Za-z_]\w*%|![A-Za-z_]\w*!/ : /[$`]|%[A-Za-z_]\w*%/
  if (unknown || unresolved.test(replaced)) return null
  return replaced
}

const ARITHMETIC_BODY = /^[\w\s+\-*/%<>=!&|^~?()]*$/
const ARITHMETIC_OPERATOR = /[+\-*/%<>=!&|^~]/

function integerVariable(name, vars) {
  const value = vars.get(name)
  return value === LOOP_ITEM || (typeof value === 'string' && /^-?\d+$/.test(value))
}

function arithmeticBody(body, vars) {
  const bare = body.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (all, braced, plain) => (integerVariable(braced ?? plain, vars) ? 'n' : all))
  return ARITHMETIC_BODY.test(bare) && ARITHMETIC_OPERATOR.test(bare)
}

function replaceArithmetic(text, vars) {
  let out = ''
  let index = 0
  while (index < text.length) {
    if (!text.startsWith('$((', index)) {
      out += text[index++]
      continue
    }
    let depth = 2
    let end = index + 3
    while (end < text.length && depth > 0) {
      if (text[end] === '(') depth++
      else if (text[end] === ')') depth--
      end++
    }
    const body = text.slice(index + 3, end - 2)
    if (depth !== 0 || text.slice(end - 2, end) !== '))' || !arithmeticBody(body, vars)) {
      out += text[index++]
      continue
    }
    out += '0'
    index = end
  }
  return out
}

function resolveFrom(raw, base, vars = new Map(), temp, dialect = 'posix') {
  const resolved = tempTarget(raw, temp)
  if (resolved === undefined) return undefined
  let cleaned = expandHome(expandEnv(unquote(resolved ?? raw).replace(/"/g, '')))
  if (!cleaned) return ''
  if (cleaned.includes('$((')) cleaned = replaceArithmetic(cleaned, vars)
  const hasVar = dialect === 'cmd' ? /[$`]|%[A-Za-z_]\w*%|![A-Za-z_]\w*!/ : /[$`]|%[A-Za-z_]\w*%/
  if (hasVar.test(cleaned)) {
    const substituted = substituteVariables(cleaned, base, vars, 0, dialect)
    if (substituted === null) return undefined
    cleaned = expandHome(substituted)
  }
  if (isAbsolutePath(cleaned)) return resolveTarget(cleaned, base ?? '')
  return base === null ? null : resolveTarget(cleaned, base)
}

function nestedScript(segment, cmd) {
  const encoded = encodedPowerShell(cmd)
  if (encoded) return encoded
  const wrapped = shellBody(segment)
  return wrapped ? unwrapShellBody(wrapped) : ''
}

function bothStreamsTarget(part, next) {
  if (part.sep !== '&' || !/(?<![<>&\d])\d?>\s*$/.test(part.text)) return null
  const word = tokens(next?.text ?? '')[0]
  return word && !/^(?:\d+|-)$/.test(word) ? word : null
}

function writeScopes(raw, vars, base) {
  if (!raw.includes('$')) return [vars]
  const loops = new Map()
  for (const [name, value] of vars) if (typeof value === 'function') loops.set(name, [value])
  return loops.size ? valueScopes(raw, loops, base, vars, new Set(loops.keys()), true) : [vars]
}

export function shellWrites(command, cwd, depth = 0, scope, dialect = 'posix', budget = braceBudget()) {
  if (depth > MAX_SHELL_DEPTH) return [{ raw: SHELL_TOO_DEEP, target: undefined, limit: SHELL_TOO_DEEP }]
  const out = []
  let base = scope ? scope.base : canonicalRoot(String(cwd || process.cwd()))
  const vars = scope?.vars ?? new Map()
  const source = String(command ?? '').replace(/>\|/g, '>')
  const parts = pathSegments(splitSegments(dialect === 'posix' ? reduceSubstitutions(source, true) : source, dialect), depth, dialect)
  parts.forEach((part, index) => {
    const segment = part.text.replace(/^\s*[({]+/, '')
    const prev = parts[index - 1]
    const upstream = prev?.sep === '|' ? prev.text : null
    rememberVariables(segment, vars, upstream, dialect === 'posix' ? budget : undefined)
    const cmd = mkdirArgs(segment, commandOf(segment), part.temp)
    const both = bothStreamsTarget(part, parts[index + 1])
    const collect = (segment, cmd, both) => {
      const removes = DELETE_HEADS.has(cmd.head)
      const redirected = removes ? redirectTargets(segment, dialect) : []
      for (const word of [...segmentWriteTargets(segment, cmd, dialect), ...(both ? [both] : [])]) {
        const paths = dialect === 'posix' ? expandBraces(word, budget) : [word]
        if (!paths) { out.push({ raw: BRACE_LIMIT, target: undefined, limit: BRACE_LIMIT }); continue }
        for (const raw of paths) {
          const scopes = writeScopes(raw, vars, base)
          if (!scopes) { out.push({ raw: BRACE_LIMIT, target: undefined, limit: BRACE_LIMIT }); continue }
          for (const scope of scopes) out.push({ raw, target: resolveFrom(raw, base, scope, tempTarget(raw, part.temp) === undefined ? undefined : part.temp, dialect), ...(removes && !redirected.includes(raw) ? { removal: isRecursiveDelete(cmd) ? 'tree' : 'file' } : {}) })
        }
      }
    }
    collect(segment, cmd, both)
    if (dialect === 'posix') {
      const expanded = braceCommand(part.text, budget)
      if (expanded === null) out.push({ raw: BRACE_LIMIT, target: undefined, limit: BRACE_LIMIT })
      else if (expanded !== part.text) collect(expanded, commandOf(expanded, dialect), null)
    }
    const inner = nestedScript(segment, cmd)
    if (inner) out.push(...shellWrites(inner, cwd, depth + 1, { base, vars: new Map(vars) }, encodedPowerShell(cmd) ? 'powershell' : dialectOf(cmd.head), budget))
    if (dialect === 'cmd') {
      const ctrl = cmdControlBody(segment)
      if (ctrl) out.push(...shellWrites(ctrl, cwd, depth + 1, { base, vars: new Map(vars) }, 'cmd', budget))
    }
    if (dialect === 'powershell') {
      for (const block of psScriptBlocks(segment)) out.push(...shellWrites(block, cwd, depth + 1, { base, vars: new Map(vars) }, 'powershell', budget))
    }
    for (const sub of findExecCommands(cmd)) out.push(...shellWrites(sub.command, cwd, depth + 1, { base, vars: new Map(vars) }, sub.dialect, budget))
    for (const sub of substitutions(withoutHeredocBodies(part.text, true))) out.push(...shellWrites(sub, cwd, depth + 1, { base, vars: new Map(vars) }, dialect, budget))
    if (LOCATION_COMMANDS.has(cmd.head)) base = nextLocation(cmd, base)
  })
  return out
}

export function shellLocationAfter(command, base, toolName) {
  let current = base
  for (const part of splitSegments(String(command ?? ''), toolDialect(toolName))) {
    const cmd = commandOf(part.text)
    if (LOCATION_COMMANDS.has(cmd.head)) current = nextLocation(cmd, current)
  }
  return current
}

function writeTargets(toolName, input, cwd, base) {
  const name = String(toolName ?? '')
  if (FILE_TOOLS.has(name)) {
    const raw = fileToolPath(input?.path ?? input?.file_path ?? input?.filePath)
    return typeof raw === 'string' && raw.trim() ? [{ raw, target: resolveTarget(raw, cwd) }] : []
  }
  if (name === 'bash' || name === 'powershell') return shellWrites(String(input?.command ?? ''), cwd, 0, base === undefined ? undefined : { base, vars: new Map() }, toolDialect(name))
  return []
}

function outsideTargets(toolName, input, cwd, prefs) {
  const roots = allowedRoots(cwd || process.cwd(), prefs)
  return writeTargets(toolName, input, cwd, prefs.base)
    .filter(({ raw, target }) => !/^(?:\/dev\/(?:null|stdout|stderr)|(?:\\\\[.?]\\)?nul|\$null|&\d|-)$/i.test(unquote(raw)) && (!target || !isInside(target, roots)))
    .map(({ raw, target, removal, limit }) => ({
      limit,
      target: limit ?? (target === null ? `${shownTarget(raw)}${UNKNOWN_BASE_NOTE}` : target === undefined ? `${shownTarget(raw)}${UNKNOWN_VARIABLE_NOTE}` : target),
      known: !!target,
      removal
    }))
    .filter(({ target }) => target)
}

export function outsideWrites(toolName, input, cwd, prefs = {}) {
  return prefs.outsideWrites ? [...new Set(outsideTargets(toolName, input, cwd, prefs).map(({ target }) => target))] : []
}

// 致命的在前两档都问；all 档只留确定危险，danger 档全列。终端与工具调用共用这一份判定
export function dangerReasons(toolName, input, cwd, prefs = {}) {
  const options = prefs.base === undefined ? {} : { base: prefs.base }
  const certainOnly = prefs.mode === 'all'
  const targets = outsideTargets(toolName, input, cwd, prefs)
  // 算出真实路径后再看一遍递归删除：cd 到别处再删、目标写成变量时，只看原文认不出在项目外
  const wiped = targets.filter(({ known, removal }) => known && removal === 'tree').map(({ target }) => target)
  const writes = prefs.outsideWrites && !certainOnly ? targets.filter(({ limit }) => !limit) : []
  const found = [
    ...detectDanger(toolName, input, cwd, options),
    ...wiped.map((target) => `${OUTSIDE_WIPE_REASON}${target}`),
    ...writes.filter(({ target }) => !wiped.includes(target)).map(({ target, removal }) => `${OUTSIDE_WRITE_REASON}${target}${removal ? REMOVAL_NOTE : ''}`)
  ]
  // 两个档位都要询问检查不完整的命令，不能被 all 对 unclear 的过滤吞掉。
  const limits = found.filter((reason) => reason === BRACE_LIMIT || reason === SHELL_TOO_DEEP)
  return {
    critical: [...new Set([...criticalDanger(toolName, input, cwd, options), ...limits])],
    reasons: [...new Set(certainOnly ? found.filter((reason) => reasonLevel(reason) === 'certain') : found)],
    outside: [...new Set(writes.map(({ target }) => target))]
  }
}

const UNCLEAR_REASON = /无法检查|无法判断|无法解读|命令看不到|^SSH 参数会另外执行命令|^定义命令别名|^PowerShell 编码命令，解码后为/
const MILD_REASON = /^写入项目之外的路径|^修改 pi 或砚的配置|^修改项目里会自动运行|^修改会执行命令的 git|^MCP 工具可能/

// 只定等级，问不问由权限档位决定。认不出的理由一律算确定危险，新加理由忘了归类时只会多问
export function reasonLevel(reason) {
  const text = String(reason ?? '').replace(/^在 \S+ 上：/, '')
  if (UNCLEAR_REASON.test(text)) return 'unclear'
  return MILD_REASON.test(text) ? 'mild' : 'certain'
}

const STRICT_PREFS = { mode: 'danger', outsideWrites: true, allowRoots: [], subagentUserMessages: [], subagentUserTurn: 0, sshAllowed: [], sshHosts: null }

// 存储值沿用旧名：danger 有疑问就问，all 只拦危险操作，open 全部放开
const GUARD_MODES = new Set(['danger', 'all', 'open'])

async function hostPrefs() {
  const url = process.env.YAN_CLI_URL
  const token = process.env.YAN_CLI_TOKEN
  const sessionId = process.env.YAN_SESSION_ID
  const projectId = process.env.YAN_PROJECT_ID
  if (!url || !token || !sessionId || !projectId) return STRICT_PREFS
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ apiVersion: 1, command: 'danger.prefs', params: {}, sessionId, projectId }),
      signal: AbortSignal.timeout(PREFS_TIMEOUT_MS)
    })
    const summary = (await response.json())?.summary
    if (!summary || !GUARD_MODES.has(summary.mode)) return STRICT_PREFS
    const subagentUserMessages = Array.isArray(summary.subagentUserMessages)
      ? summary.subagentUserMessages.filter((item) => typeof item === 'string' && item.trim())
      : []
    const subagentUserTurn = typeof summary.subagentUserTurn === 'number' && Number.isInteger(summary.subagentUserTurn) && summary.subagentUserTurn >= 0
      ? summary.subagentUserTurn
      : subagentUserMessages.length
    // 名单读不出来时宿主给 null
    const sshHosts = summary.sshHosts === null ? null : Array.isArray(summary.sshHosts) ? summary.sshHosts.filter((host) => LINUX_HOST.test(host)) : []
    return {
      mode: summary.mode,
      outsideWrites: summary.outsideWrites !== false,
      allowRoots: Array.isArray(summary.allowRoots) ? summary.allowRoots.filter((p) => typeof p === 'string') : [],
      subagentUserMessages,
      subagentUserTurn,
      sshAllowed: Array.isArray(summary.sshAllowed) ? summary.sshAllowed.filter((alias) => typeof alias === 'string' && (SSH_ALIAS.test(alias) || sshHosts?.includes(alias))) : [],
      sshHosts
    }
  } catch {
    return STRICT_PREFS
  }
}

// 砚已不再提供 pi-claude-bridge 插件。早先装过它的电脑上 pi 仍可能加载它的 AskClaude 工具，
// 砚看不到它在 Claude Code 里做的每一步，所以只认这个固定名字并照旧逐次询问；不再读取任何 claude-bridge.json
function claudeDelegationDanger(toolName) {
  if (toolName !== 'AskClaude') return []
  return ['Claude Code 原生工具委派（旧版 pi-claude-bridge 插件，砚已不再支持，建议在插件页卸载）：砚无法逐条检查内部操作；允许将授权本次完整任务']
}

export function inputDigest(input) {
  return createHash('sha256').update(JSON.stringify(input ?? {})).digest('hex')
}

function changeText(input) {
  if (typeof input?.content === 'string') return input.content
  const pair = (edit) => `- ${String(edit?.oldText ?? edit?.old_string ?? '')}\n+ ${String(edit?.newText ?? edit?.new_string ?? '')}`
  if (Array.isArray(input?.edits)) return input.edits.map(pair).join('\n\n')
  if (['oldText', 'newText', 'old_string', 'new_string'].some((key) => typeof input?.[key] === 'string')) return pair(input)
  if (typeof input?.patch === 'string') return input.patch
  if (typeof input?.input === 'string') return input.input
  const { path: _path, file_path: _filePath, filePath: _camelPath, ...rest } = input ?? {}
  return JSON.stringify(rest)
}

export function approvalDetail(toolName, input) {
  const name = String(toolName ?? '')
  if (name === 'bash' || name === 'powershell') return String(input?.command ?? '')
  if (FILE_TOOLS.has(name)) {
    const path = String(input?.path ?? input?.file_path ?? input?.filePath ?? '')
    const change = changeText(input)
    const shown = change.length > CHANGE_PREVIEW_MAX ? `${change.slice(0, CHANGE_PREVIEW_MAX)}\n${CHANGE_CLIPPED(change.length - CHANGE_PREVIEW_MAX)}` : change
    return `${path}\n\n${shown}\n\n${CHANGE_DIGEST(change.length, inputDigest(input))}`
  }
  if (typeof input?.prompt === 'string' || name.startsWith('mcp__')) return JSON.stringify(input ?? {})
  return String(input?.path ?? input?.file_path ?? input?.filePath ?? '') ||
    (typeof input?.code === 'string' ? input.code : JSON.stringify(input ?? {}))
}

async function askHost(toolName, input, reasons, outsideDirs = [], toolCallId = '', options = {}) {
  const url = process.env.YAN_CLI_URL
  const token = process.env.YAN_CLI_TOKEN
  const sessionId = process.env.YAN_SESSION_ID
  const projectId = process.env.YAN_PROJECT_ID
  if (!url || !token || !sessionId || !projectId) return { allowed: false, why: 'The approval channel is unavailable' }
  const detail = approvalDetail(toolName, input)
  if (detail.length > APPROVAL_DETAIL_MAX) return { allowed: false, why: `The approval detail is ${detail.length} characters, over the ${APPROVAL_DETAIL_MAX} limit, so it cannot be shown to the user in full. Shorten it or split the work` }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        apiVersion: 1,
        command: 'danger.confirm',
        params: { tool: toolName, detail, reasons, ...(outsideDirs.length ? { outsideDirs } : {}), ...(toolCallId ? { toolCallId } : {}), ...(options.critical ? { critical: true } : {}) },
        sessionId,
        projectId
      }),
      signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS)
    })
    const payload = await response.json()
    if (payload?.ok && payload?.summary?.allowed === true) return { allowed: true }
    if (payload?.summary?.decision === 'timeout') return { allowed: false, timedOut: true, why: 'The user did not answer within 1 minute' }
    const feedback = typeof payload?.summary?.feedback === 'string' ? payload.summary.feedback.trim() : ''
    if (feedback) return { allowed: false, why: `The user declined this operation and said: ${feedback}. Honour the refusal` }
    const reason = typeof payload?.summary?.reason === 'string' ? payload.summary.reason.trim() : ''
    if (reason) return { allowed: false, why: reason }
    return { allowed: false, why: payload?.summary?.decision === 'no-answer' ? 'No answer from the user' : 'The user declined this operation' }
  } catch (err) {
    return { allowed: false, why: `Could not get the user's confirmation (${String(err?.message ?? err).slice(0, 80)})` }
  }
}

async function reportReview(review) {
  const url = process.env.YAN_CLI_URL
  const token = process.env.YAN_CLI_TOKEN
  const sessionId = process.env.YAN_SESSION_ID
  const projectId = process.env.YAN_PROJECT_ID
  if (!url || !token || !sessionId || !projectId || !review.toolCallId) return
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ apiVersion: 1, command: 'danger.review', params: review, sessionId, projectId }),
      signal: AbortSignal.timeout(PREFS_TIMEOUT_MS)
    })
  } catch {}
}

async function reviewAction(ctx, toolName, input, reasons, prefs) {
  const detail = approvalDetail(toolName, input)
  if (detail.length > PENDING_MAX) {
    return { decision: 'error', reason: `action detail exceeds automated review limit (${detail.length} > ${PENDING_MAX} chars)` }
  }
  const runnerKind = process.env.YAN_RUNNER_KIND
  const subagent = runnerKind === 'subagent' || runnerKind === 'fork'
  const fork = runnerKind === 'fork'
  const baseParent = subagent ? parentUserMessages(process.env.YAN_PARENT_SESSION_FILE) : undefined
  if (subagent && !baseParent?.earlier && !(baseParent?.users?.length)) {
    return { decision: 'error', reason: 'parent user messages are unavailable for review' }
  }
  const directUserMessages = subagent && Array.isArray(prefs?.subagentUserMessages) ? prefs.subagentUserMessages : []
  const parent = baseParent
    ? { earlier: baseParent.earlier, users: [...baseParent.users, ...directUserMessages] }
    : undefined
  const entries = typeof ctx?.sessionManager?.getBranch === 'function' ? ctx.sessionManager.getBranch() : []
  const prompt = reviewPrompt({
    transcript: reviewTranscript(entries),
    parent,
    subagent,
    fork,
    toolName,
    detail,
    reasons,
    cwd: ctx?.cwd
  })
  return runReview(ctx, prompt)
}

function stopRun(ctx) {
  try { ctx?.abort?.() } catch {}
}

export default function dangerGuardExtension(pi) {
  let criticalTimeouts = 0
  let reviewStreak = 0
  let seenSubagentUserTurn = 0
  const unreviewed = new Map()

  const resetCounters = () => {
    criticalTimeouts = 0
    reviewStreak = 0
    unreviewed.clear()
  }

  pi.on('before_agent_start', (event) => {
    if (event?.messageType === 'custom') return undefined
    const runnerKind = process.env.YAN_RUNNER_KIND
    if (runnerKind === 'subagent' || runnerKind === 'fork') return undefined
    if (isHostAutomatedMessage(String(event?.prompt ?? ''))) return undefined
    resetCounters()
    return undefined
  })

  pi.on('tool_call', async (event, ctx) => {
    if (process.env.YAN_DANGER_GUARD === '0') return undefined
    const name = String(event?.toolName ?? '')
    if (!name) return undefined
    const input = event?.input ?? {}
    const toolCallId = typeof event?.toolCallId === 'string' ? event.toolCallId : ''
    const prefs = await hostPrefs()
    if (prefs.mode === 'open') return undefined
    const certainOnly = prefs.mode === 'all'
    const runnerKind = process.env.YAN_RUNNER_KIND
    if ((runnerKind === 'subagent' || runnerKind === 'fork') && prefs.subagentUserTurn > seenSubagentUserTurn) {
      seenSubagentUserTurn = prefs.subagentUserTurn
      resetCounters()
    }
    // 致命操作（删根目录、家目录、工作目录及其上级，抹盘，读模型凭据）和命令行装技能在前两档都必须由人批准：
    // 没人应答就拒绝，不交给模型自审，也不停下本回合
    const askCritical = async (critical, reasons, outsideDirs = []) => {
      if (criticalTimeouts >= REVIEW_STREAK_LIMIT) return { block: true, reason: criticalBlockReason(critical, 'The user has left several of these requests unanswered, so it was declined without asking', { timedOut: true }) }
      const digest = inputDigest(input)
      const answer = await askHost(name, input, reasons, outsideDirs, toolCallId, { critical: true })
      if (answer.allowed) return inputDigest(input) === digest ? undefined : { block: true, reason: CHANGED_AFTER_APPROVAL }
      if (answer.timedOut) criticalTimeouts += 1
      return { block: true, reason: criticalBlockReason(critical, answer.why, { timedOut: answer.timedOut === true }) }
    }
    const remote = sshRemoteDanger(name, input, prefs.sshAllowed, prefs.sshHosts)
    const delegation = certainOnly ? [] : claudeDelegationDanger(name)
    if (delegation.length && JSON.stringify(input).length > 20000) return { block: true, reason: 'The Claude Code delegation is too long to show in full for approval. Use an Inkstone subagent instead.' }
    const mcpReasons = !certainOnly && name.startsWith('mcp__') ? mcpCallDanger(name, toolAnnotations(pi, name)) : []
    const danger = dangerReasons(name, input, ctx?.cwd, prefs)
    const { outside } = danger
    const remoteReasons = certainOnly ? remote.reasons.filter((reason) => reasonLevel(reason) === 'certain') : remote.reasons
    const reasons = [...danger.reasons, ...delegation, ...mcpReasons, ...remoteReasons]
    const critical = [...danger.critical, ...remote.critical]
    if (critical.length) return askCritical(critical, [...new Set([...critical, ...reasons])], outside)
    if (reasons.length === 0) return undefined
    const unique = [...new Set(reasons)]
    const approvedDigest = inputDigest(input)
    const unreviewedKey = `${name}\u0000${approvedDigest}`
    if ((unreviewed.get(unreviewedKey) ?? 0) >= UNREVIEWED_REPEAT_LIMIT) return { block: true, reason: unreviewedRepeatReason(unique) }
    const askedAt = Date.now()
    const answer = await askHost(name, input, unique, outside, toolCallId)
    if (answer.allowed) {
      reviewStreak = 0
      return inputDigest(input) === approvedDigest ? undefined : { block: true, reason: CHANGED_AFTER_APPROVAL }
    }
    if (!answer.timedOut) return { block: true, reason: `High-risk operation not confirmed by the user: ${unique.join('; ')}. ${answer.why}. ${BLOCKED_ACTION_GUIDANCE}` }
    const verdict = await reviewAction(ctx, name, input, unique, prefs)
    const allowed = verdict.decision === 'allow'
    await reportReview({ toolCallId, tool: name, reasons: unique, allowed, reason: verdict.reason, askedAt })
    if (allowed) {
      reviewStreak = 0
      return inputDigest(input) === approvedDigest ? undefined : { block: true, reason: CHANGED_AFTER_APPROVAL }
    }
    if (verdict.decision !== 'deny') {
      unreviewed.set(unreviewedKey, (unreviewed.get(unreviewedKey) ?? 0) + 1)
      return { block: true, reason: reviewFailedReason(unique, verdict.reason) }
    }
    reviewStreak += 1
    const reason = reviewDeniedReason(unique, verdict.reason)
    if (reviewStreak < REVIEW_STREAK_LIMIT) return { block: true, reason }
    reviewStreak = 0
    stopRun(ctx)
    return { block: true, reason: `${reason} ${REVIEW_STOP_NOTE}` }
  })
}
