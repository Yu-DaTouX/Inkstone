import { redactSecretText } from './redact-diagnostic'
import { pick } from './ui-lang'

/** 正文本身就是凭据的文件：逐行遮不可靠，整份不往外给。示例文件（.env.example 之类）除外 */
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$|dist$)[^/]*)?|\.envrc|\.netrc|\.npmrc|\.pypirc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|(?:auth|api-keys|credentials?|[\w-]*accounts?)(?:[.-][^/]*)?\.(?:json|ya?ml|toml|txt|bak)[^/]*|credentials|[^/]*\.(?:pem|key|p12|pfx|ppk|jks|keystore|kdbx))$/i

export function isSecretFile(path: string): boolean {
  return SECRET_FILE.test(path.replace(/\\/g, '/'))
}

const TOKEN_SHAPES: RegExp[] = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/g,
  /\brt_[A-Za-z0-9._-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?/g
]
const QUOTED_SECRET = /((?:password|passwd|passphrase|pwd|secret|private[_-]?key|api[_-]?key|access[_-]?key|token|credential|_pass)s?["']?\s*[:=]\s*)(["'`])(?:\\.|(?!\2)[^\\]){6,}\2/gi
const ENV_SECRET = /^(\s*(?:export\s+)?[A-Z][A-Z0-9_]{0,60}(?:PASS|PASSWORD|SECRET|KEY|TOKEN|PWD)\s*=\s*)\S.*$/
const KEY_BODY = /^\s*["']?[A-Za-z0-9+/]{60,}={0,2}["']?,?\s*$/

/** 遮蔽规则碰到很长的不间断串，耗时随长度平方涨，会卡住主进程；这么长的行在手机上也没法看 */
const MAX_LINE = 1_000

function redactLine(text: string): string {
  if (text.length > MAX_LINE) return pick(`（这一行有 ${text.length} 个字符）`, `(${text.length} characters on this line)`)
  if (KEY_BODY.test(text)) return '[redacted]'
  let out = text.replace(ENV_SECRET, '$1[redacted]').replace(QUOTED_SECRET, '$1$2[redacted]$2')
  for (const shape of TOKEN_SHAPES) out = out.replace(shape, '[redacted]')
  return redactSecretText(out)
}

/** 逐行遮蔽，行数和行首的 +、-、空格不变：整段一起替换会跨行吞掉内容，手机上的行号就全错了 */
export function redactPatch(patch: string): string {
  let inKey = false
  return patch.split('\n').map((line) => {
    if (line.startsWith('diff --git ')) inKey = false
    const body = line.slice(1)
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(body)) inKey = true
    const next = inKey ? '[redacted]' : redactLine(body)
    if (body.includes('-----END ')) inKey = false
    return line ? line[0] + next : line
  }).join('\n')
}
