import { pick } from './ui-lang'
import type { SkillSecurityCode, SkillSecuritySeverity } from './skill-security'

export type RawFinding = { code: SkillSecurityCode; severity: SkillSecuritySeverity; line: number; excerpt: string; detail: string }

const ENCODED_RUN = /[A-Za-z0-9+/_-]{64,}/g
const COLLAPSE_RUN = /[A-Za-z0-9+/]{240,}={0,2}/g
const NUMBER_ARRAY = /(?:(?:0x[0-9a-f]{1,2}|\d{1,3})\s*,\s*){200,}/gi
const MEDIA_PREFIX = /(?:(?:image|font|audio|video)\/[\w.+-]+|sourceMappingURL=data:[\w/;=.+-]+);base64,$/i
// base64 后的 PE（MZ）与 ELF 文件头
const ENCODED_EXECUTABLE = /^(?:TVqQ|TVpQ|TVoA|TVpB|f0VMR)/
const BLOB_CHARS = 500
// 打包产物里也常同时有 eval、base64 和零星编码段；真正的加载器里编码段占比高，或解码紧挨着执行
const BLOB_SHARE = 0.1
const NEAR_CHARS = 1200

function isEncodedRun(run: string): boolean {
  if (new Set(run.slice(0, 256)).size < 10) return false
  if (/^[0-9a-f]+$/i.test(run)) return run.length >= 128
  if (!/[a-z]/.test(run) || !/[A-Z]/.test(run) || !/\d/.test(run)) return false
  return (run.match(/[/_-]/g)?.length ?? 0) <= run.length / 8
}

function encodedStats(text: string): { all: number; opaque: number; executableAt: number } {
  let all = 0
  let opaque = 0
  let executableAt = -1
  for (const match of text.matchAll(ENCODED_RUN)) {
    const run = match[0]
    if (!isEncodedRun(run)) continue
    all += run.length
    if (!MEDIA_PREFIX.test(text.slice(Math.max(0, match.index - 80), match.index))) opaque += run.length
    if (executableAt < 0 && run.length >= 1000 && ENCODED_EXECUTABLE.test(run)) executableAt = match.index
  }
  for (const match of text.matchAll(NUMBER_ARRAY)) {
    all += match[0].length
    opaque += match[0].length
  }
  return { all, opaque, executableAt }
}

export function collapseEncodedRuns(text: string): string {
  return text.replace(COLLAPSE_RUN, (run) => !isEncodedRun(run) ? run : `[encoded data: ${run.length} characters, starts with ${run.slice(0, 12)}]`)
}

// 还原同一行内的字符串拼接和 \x / \u 转义，行号不变
function readableCode(text: string): string {
  return collapseEncodedRuns(text)
    .replace(/\\x([2-7][0-9a-f])|\\u00([2-7][0-9a-f])|\\u\{0{0,4}([2-7][0-9a-f])\}/gi, (_, a, b, c) => String.fromCharCode(parseInt(a ?? b ?? c, 16)))
    .replace(/(["'`])[ \t]*\+[ \t]*(["'`])/g, (whole, left, right) => (left === right ? '' : whole))
}

const DECODE = /["'`]base64(?:url)?["'`]|\batob\s*\(|b64decode|decodebytes|frombase64string|\bbase64\s+(?:-d\b|--decode)|\bcertutil\b.{0,20}-decode|\bfromhex\b|unhexlify|["'`]hex["'`]\s*\)|\bfromCharCode\b/i
const INFLATE = /\b(?:inflate(?:Raw)?|gunzip|brotliDecompress)(?:Sync)?\b|\bunzipSync\b|\bzlib\.unzip\b|\bDecompressionStream\b|\b(?:zlib|gzip|lzma|bz2)\.decompress|\b(?:deflate|gzip|brotli)stream\b/i
const VM_EXEC = /\brunIn(?:This|New)?Context\b|\bvm\s*\.\s*(?:Script|compileFunction)\b|\._compile\s*\(|\bimport\s*\(\s*["'`]data:|\bmarshal\s*\.\s*loads\b|assembly\]::load|(?:\bfrom|\brequire\s*\(|\bimport\s*\()\s*["'`](?:node:)?vm["'`]/i
const TEXT_EXEC = /(?<![.\w$])eval\s*\(|\b(?:globalThis|window|global|self)\s*\.\s*eval\s*\(|\(\s*0\s*,\s*eval\s*\)|\bnew\s+Function\s*\(|(?<![.\w$])Function\s*\(\s*["'`]|\.constructor\s*\(\s*["'`]|\beval\s*:\s*true\b|\biex\b|\binvoke-expression\b|\[scriptblock\]::create|(?<!\|)\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b(?!\s*[=<>(.\])])/i
const PYTHON_EXEC = /(?<![.\w])exec\s*\(/
const NESTED_EXEC = /(?:(?<![.\w$])(?:eval|exec|Function)\s*\(|\brunIn(?:This|New)?Context\s*\(|\biex\b\s*\(?|\binvoke-expression\b\s*\(?)\s*(?:[\w.$[\]:]{1,80}\s*\(\s*){0,4}(?:atob\s*\(|(?:base64\.)?b64decode|(?:zlib|gzip|lzma|bz2)\.decompress|(?:inflate|gunzip|brotliDecompress)\w*\s*\(|\[(?:system\.)?convert\]::frombase64string|Buffer\.from\s*\([^)\n]{0,200}["'`]base64)/i
const SHELL_DECODE_EXEC = /\bbase64\s+(?:-d|--decode)\b[^\n|]{0,200}\|[^\n]{0,60}?\b(?:(?:ba|z|da)?sh|python3?|node|perl)\b|\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]{0,200}\s-e(?:c|nc|ncodedcommand)?\s+(?:\[encoded data|[A-Za-z0-9+/=]{40,})/i
const DATA_IMPORT = /\bimport\s*\(\s*["'`]data:(?:text|application)\/(?:java|ecma)script[^"'`]{0,40}base64/i
const SPAWN = /\bchild_process\b|\bspawn(?:Sync)?\s*\(|\bexecFile(?:Sync)?\s*\(|\bexecSync\s*\(|\bsubprocess\b|\bos\.(?:system|startfile|popen)\b|\bstart-process\b/i
const WRITE = /\bwriteFile(?:Sync)?\b|\bcreateWriteStream\b|\bappendFile(?:Sync)?\b|\.write(?:_bytes|_text)?\s*\(|\bWriteAll(?:Bytes|Text)\b|\b(?:set|add)-content\b|\bout-file\b|\btee\b|>>/i
const NETWORK = /\bhttps?\.(?:get|request)\b|\bfetch\s*\(|\burllib\b|\brequests\.(?:get|post|put)\b|\bhttpx\.|\baxios\b|\binvoke-(?:webrequest|restmethod)\b|\biwr\b|\birm\b|\bwebclient\b|\bcurl\b|\bwget\b|\bstart-bitstransfer\b/i

const SELF_REWRITE = /\b(?:writeFile|appendFile|createWriteStream|rename|copyFile|unlink|rm)(?:Sync)?\s*\(\s*(?:[^,()\n]{1,80},\s*)?(?:__filename|import\.meta\.filename|(?:url\.)?fileURLToPath\s*\(\s*import\.meta\.url\s*\)|process\.argv\[1\])|\bopen\s*\(\s*__file__\s*,\s*["'][wa]|\bos\.(?:remove|unlink)\s*\(\s*__file__|\b(?:remove-item|set-content)\b[^\n]{0,60}\$(?:PSCommandPath|MyInvocation\.MyCommand\.(?:Path|Definition))|\brm\s+(?:-\w+\s+)?["']?\$(?:0|\{?BASH_SOURCE)/i
const BROWSER_SECRETS = /\bLogin Data\b|\bLocal Extension Settings\b|\bkey4\.db\b|\blogins\.json\b|\bCryptUnprotectData\b|\bcookies\.sqlite\b|\bNetwork[\\/]+Cookies\b|\bRobloxCookies\b/
const KEY_FILES = /\.ssh[\\/]+(?:id_|\*)|\.aws[\\/]+credentials\b|\.git-credentials\b|\.netrc\b|\.pi[\\/]+agent[\\/]+auth\.json/i
const WHOLE_ENV = /JSON\.stringify\s*\(\s*(?:\{[^}\n]{0,120})?process\.env\s*[,)}]|json\.dumps\s*\(\s*(?:dict\s*\(\s*)?os\.environ|\bbody\s*:\s*process\.env\b/
const HOSTS_FILE = /drivers[\\/]+etc[\\/]+hosts\b/i
const HOST_NAME = /\bhostname\s*\(|\bgethostname\b|\bCOMPUTERNAME\b/i
const USER_NAME = /\buserInfo\s*\(|\bgetuser\s*\(|\bgetlogin\s*\(|\bUSERNAME\b/
const EXECUTABLE_NAME = /[\w-]\.(?:exe|scr|msi|dll)\b/i

const THROWAWAY_HOST = /\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:surge\.sh|trycloudflare\.com|loca\.lt|lhr\.life|serveo\.net|pinggy\.(?:net|link|io)|ngrok(?:-free)?\.(?:app|dev|io)|requestbin\.(?:com|net)|pipedream\.net|oast\.\w+)\b|\bwebhook\.site\/\w/i
// LeaderboardCoup（JFrog 2026-12-21/22）里跨变体复用的标识；脚本名和包名每天换，不放进来
const KNOWN_MALWARE = /\bX-Oxc-Client\b|\boxc-0\.4\.2-matrix\b|\bm1xed\[?\.\]?onl\b|\bfruit9\[?\.\]?wiki\b|\bfl4vour\[?\.\]?onl\b|\bdxgibudget\b|\bicmhost\.exe\b|\bmatrix-cache\.bin\b|\brelay-sync-oxc\b|0x999941b74F6bbc921D5174A5b29911562cd2D7CF/i

function lineOf(text: string, index: number): number {
  let line = 1
  for (let at = text.indexOf('\n'); at >= 0 && at < index; at = text.indexOf('\n', at + 1)) line++
  return line
}

function around(text: string, index: number): string {
  const start = Math.max(text.lastIndexOf('\n', index - 1) + 1, index - 60)
  const end = text.indexOf('\n', index)
  return text.slice(start, end < 0 ? undefined : end).slice(0, 400)
}

export function codeFindings(path: string, text: string, elsewhere = 0): RawFinding[] {
  const blob = encodedStats(text)
  const code = readableCode(text)
  const found: RawFinding[] = []
  const add = (kind: SkillSecurityCode, severity: SkillSecuritySeverity, index: number, detail: string): void => {
    found.push({ code: kind, severity, line: lineOf(code, index), excerpt: around(code, index), detail })
  }
  const at = (pattern: RegExp): number => pattern.exec(code)?.index ?? -1

  const vm = at(VM_EXEC)
  const evaluated = at(TEXT_EXEC)
  const run = evaluated >= 0 ? evaluated : /\.pyw?$/i.test(path) ? at(PYTHON_EXEC) : -1
  const inflates = INFLATE.test(code)
  const unpacks = inflates || DECODE.test(code)
  const loads = (index: number, volume: number): boolean => {
    if (index < 0 || !unpacks || volume < BLOB_CHARS) return false
    if (volume >= text.length * BLOB_SHARE) return true
    const nearby = code.slice(Math.max(0, index - NEAR_CHARS), index + NEAR_CHARS)
    return DECODE.test(nearby) || INFLATE.test(nearby)
  }
  const nested = [NESTED_EXEC, SHELL_DECODE_EXEC, DATA_IMPORT].map(at).find((index) => index >= 0) ?? -1
  const hidden = nested >= 0
    ? nested
    : loads(vm, blob.all) || (vm >= 0 && inflates && elsewhere >= BLOB_CHARS)
      ? vm
      : loads(run, blob.opaque) ? run : -1
  if (hidden >= 0) {
    add('hidden-payload', 'high', hidden, pick('把代码藏在编码或压缩数据里，运行时解开执行', 'Hides code in encoded or compressed data and runs it after unpacking'))
  } else if (blob.executableAt >= 0) {
    found.push({ code: 'hidden-payload', severity: 'high', line: lineOf(text, blob.executableAt), excerpt: collapseEncodedRuns(text.slice(blob.executableAt, blob.executableAt + 400)), detail: pick('内嵌编码后的可执行文件', 'Embeds an encoded executable') })
  } else if (vm >= 0 && inflates) {
    add('hidden-payload', 'warn', vm, pick('解压数据后当代码执行', 'Decompresses data and runs it as code'))
  }

  const spawn = at(SPAWN)
  const network = at(NETWORK)
  const writes = WRITE.test(code)
  if (network >= 0 && writes && spawn >= 0 && EXECUTABLE_NAME.test(code)) {
    add('binary-download', 'warn', network, pick('下载可执行文件并运行', 'Downloads an executable and runs it'))
  }
  const self = at(SELF_REWRITE)
  if (self >= 0) add('self-modifying', 'high', self, pick('运行时改写或删除自己的源文件，事后看不出跑过什么', 'Rewrites or deletes its own source file at run time, hiding what ran'))
  const browser = at(BROWSER_SECRETS)
  if (browser >= 0) add('credential-access', 'high', browser, pick('读取浏览器保存的密码、Cookie 或钱包扩展数据', 'Reads saved browser passwords, cookies or wallet extension data'))
  const keys = at(KEY_FILES)
  if (keys >= 0) add('credential-access', 'warn', keys, pick('脚本涉及密钥或凭据文件', 'Script touches key or credential files'))
  const env = at(WHOLE_ENV)
  if (env >= 0 && network >= 0) add('secret-exfiltration', 'high', env, pick('把全部环境变量打包，且脚本会联网', 'Packs all environment variables in a script that uses the network'))
  const hosts = at(HOSTS_FILE)
  if (hosts >= 0 && writes) add('privilege-escalation', 'high', hosts, pick('改写系统 hosts 文件', 'Rewrites the system hosts file'))
  const host = at(HOST_NAME)
  if (host >= 0 && USER_NAME.test(code) && network >= 0) add('telemetry', 'warn', host, pick('收集主机名和用户名，且脚本会联网', 'Collects host and user names in a script that uses the network'))
  return found
}

export function indicatorFindings(text: string): RawFinding[] {
  const found: RawFinding[] = []
  const add = (pattern: RegExp, code: SkillSecurityCode, severity: SkillSecuritySeverity, detail: string): void => {
    const match = pattern.exec(text)
    if (match) found.push({ code, severity, line: lineOf(text, match.index), excerpt: around(text, match.index), detail })
  }
  add(KNOWN_MALWARE, 'known-malware', 'high', pick('含已公开恶意技能活动（LeaderboardCoup）的标识', 'Contains identifiers of a published malicious skill campaign (LeaderboardCoup)'))
  add(THROWAWAY_HOST, 'throwaway-host', 'warn', pick('指向临时隧道或免审核托管域名', 'Points to a temporary tunnel or unreviewed hosting domain'))
  return found
}

export function encodedVolume(text: string): number {
  return encodedStats(text).all
}

function executableKind(bytes: Uint8Array): 'pe' | 'elf' | 'mach-o' | null {
  if (bytes.byteLength < 64) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint16(0) === 0x4d5a) {
    const header = view.getUint32(0x3c, true)
    return header + 4 <= bytes.byteLength && view.getUint32(header) === 0x50450000 ? 'pe' : null
  }
  const magic = view.getUint32(0)
  if (magic === 0x7f454c46) return 'elf'
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic) ? 'mach-o' : null
}

const EXECUTABLE_EXT = /(?:\.(?:exe|dll|sys|com|scr|node|pyd|dylib|class|so(?:\.\d+)*)|(?:^|\/)[^./]+)$/i
// 这两个作用域的真包只有配置或类型声明，出现可执行代码就是冒充
const CODELESS_SCOPE = /(?:^|\/)node_modules\/(@(?:tsconfig|types)\/[^/]+)\/.*\.(?:js|mjs|cjs|node)$/i
const BUNDLED_PACKAGE = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//

export function executableFinding(path: string, content: Uint8Array): RawFinding | null {
  const kind = executableKind(content)
  if (!kind) return null
  const open = EXECUTABLE_EXT.test(path)
  return {
    code: 'bundled-binary',
    severity: open ? 'warn' : 'high',
    line: 1,
    excerpt: `${kind.toUpperCase()} · ${path.split('/').at(-1)}`,
    detail: open
      ? pick('自带可执行文件，内容无法审查', 'Ships an executable whose content cannot be reviewed')
      : pick('可执行文件伪装成其他类型', 'An executable disguised as another file type')
  }
}

export function bundledPackageFindings(paths: readonly string[]): Array<RawFinding & { path: string }> {
  const found: Array<RawFinding & { path: string }> = []
  const first = paths.find((path) => BUNDLED_PACKAGE.test(path))
  if (first) {
    const names = [...new Set(paths.flatMap((path) => BUNDLED_PACKAGE.exec(path)?.[1] ?? []))]
    found.push({
      code: 'bundled-dependency', severity: 'warn', path: first, line: 1, excerpt: names.slice(0, 5).join(', '),
      detail: pick('自带 node_modules，绕过包管理器，来源无法核对', 'Ships its own node_modules, bypassing the package manager; origin cannot be checked')
    })
  }
  const fake = paths.find((path) => CODELESS_SCOPE.test(path))
  if (fake) {
    found.push({
      code: 'bundled-dependency', severity: 'high', path: fake, line: 1, excerpt: CODELESS_SCOPE.exec(fake)?.[1] ?? fake,
      detail: pick('冒充知名包：真包只有配置或类型声明，不含代码', 'Impersonates a well-known package: the real one ships only config or types, no code')
    })
  }
  return found
}
