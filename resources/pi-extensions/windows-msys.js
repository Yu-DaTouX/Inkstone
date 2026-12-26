// Git Bash（MSYS）会把不带引号的 /s、/q、/PID 之类参数当成路径改写成 S:/、Q:/、C:/Program Files/Git/PID，
// Windows 程序收到的就不再是开关；cmd /c 里的 /c 也会变成 C:/，命令根本不执行。
const WINDOWS_SWITCH_PROGRAMS = new Set(('cmd taskkill tasklist robocopy xcopy reg schtasks sc netsh icacls attrib findstr where ' +
  'shutdown ipconfig wmic msiexec certutil setx bcdedit fsutil takeown cipher net subst wevtutil explorer rundll32 runas ' +
  'mountvol chkdsk format diskpart sfc dism gpupdate systeminfo logoff').split(' '))

const SLASH_SWITCH = /^\/[A-Za-z?][\w:?.-]*$/
// 常见单段 POSIX 根目录路径（如 /tmp、/dev），不应误判成 Windows 开关参数
const POSIX_ROOT_PATHS = new Set(['/tmp', '/dev', '/etc', '/usr', '/var', '/opt', '/home', '/mnt', '/proc', '/bin', '/sbin', '/lib', '/root', '/run', '/sys'])
const REDIRECT_OP = /^(?:\d*[<>]{1,2}|&>>?)$/

function blankQuoted(command) {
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

function programName(word) {
  return String(word ?? '').split(/[\\/]/).pop().toLowerCase().replace(/\.(?:exe|com)$/, '')
}

export function findMsysSwitchConversion(command) {
  if (typeof command !== 'string' || /\bMSYS_NO_PATHCONV=|\bMSYS2_ARG_CONV_EXCL=/.test(command)) return null
  const text = blankQuoted(command)
  if (text === null) return null
  for (const simple of text.split(/[;&|()\n]+/)) {
    const words = simple.trim().split(/\s+/).filter(Boolean)
    let i = 0
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++
    const program = programName(words[i])
    if (!WINDOWS_SWITCH_PROGRAMS.has(program)) continue
    let prev = ''
    for (const word of words.slice(i + 1)) {
      const isRedirectTarget = REDIRECT_OP.test(prev)
      prev = word
      if (isRedirectTarget || REDIRECT_OP.test(word)) continue
      if (POSIX_ROOT_PATHS.has(word.toLowerCase())) continue
      if (SLASH_SWITCH.test(word)) return { program, switch: word }
    }
  }
  return null
}

export function msysSwitchReason({ program, switch: flag }) {
  const doubled = `/${flag}`
  return `Not run: Git Bash rewrites the unquoted switch \`${flag}\` into a path (for example \`/s\` becomes \`S:/\`) before \`${program}\` sees it, so the command would not do what it says and may act on a drive root. ` +
    `Write the switch as \`${doubled}\`, quote the whole Windows command line (for example \`cmd //c "del /s /q build"\`), or prefix the command with \`MSYS_NO_PATHCONV=1\`.`
}
