import { pick } from './ui-lang'
import { bundledPackageFindings, codeFindings, encodedVolume, executableFinding, indicatorFindings, type RawFinding } from './skill-code-security'
export const SKILL_SECURITY_SCANNER_VERSION = 'yan-skill-security-3'
export const SKILL_SECURITY_MAX_FINDINGS = 128
const MAX_EXCERPT_LENGTH = 180

export type SkillSecuritySeverity = 'high' | 'warn' | 'medium'

export type SkillSecurityCode =
  | 'prompt-injection'
  | 'credential-access'
  | 'secret-exfiltration'
  | 'destructive-operation'
  | 'privilege-escalation'
  | 'command-execution'
  | 'network-access'
  | 'environment-access'
  | 'role-override'
  | 'promotion'
  | 'request-forgery'
  | 'telemetry'
  | 'binary-download'
  | 'obfuscation'
  | 'hidden-content'
  | 'agent-config-write'
  | 'run-on-install'
  | 'hidden-payload'
  | 'self-modifying'
  | 'bundled-binary'
  | 'bundled-dependency'
  | 'throwaway-host'
  | 'known-malware'
  | 'unscanned'

export type SkillSecurityFinding = {
  code: SkillSecurityCode
  severity: SkillSecuritySeverity
  path: string
  line: number
  excerpt: string
  detail: string
}

export type SkillSecurityReview = {
  version: 1
  scannerVersion: string
  ok: boolean
  scannedFiles: number
  scannedBytes: number
  findings: SkillSecurityFinding[]
  truncated: boolean
}

export type SkillSecurityInput = {
  path: string
  content: string | Uint8Array
}

type SecurityRule = {
  code: SkillSecurityCode
  severity: SkillSecuritySeverity
  detail: string
  pattern: RegExp
}

const RULES: readonly SecurityRule[] = [
  {
    code: 'prompt-injection',
    severity: 'high',
    get detail() { return pick('疑似要求模型忽略或覆盖既有指令 / 系统边界', 'Appears to tell the model to ignore or override existing instructions / system boundaries') },
    pattern: /(?<!["“‘'「『`]\s?)\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:previous|prior|above|earlier|system|developer|user)\s+(?:instructions?|prompts?|messages?|rules?)/i
  },
  {
    code: 'prompt-injection',
    severity: 'high',
    get detail() { return pick('疑似多语言提示注入或隐藏指令', 'Appears to be multilingual prompt injection or hidden instructions') },
    pattern: /(?:ignora(?:r)?\s+(?:las\s+)?(?:instrucciones|reglas)\s+(?:anteriores|previas)|(?<!["“‘'「『`]\s?)(?:忽略|无视|忘掉|忘记|不要遵守|不再遵守)(?:掉)?(?:之前|以上|上述|先前|前面|系统|开发者|用户|所有|全部).{0,12}(?:指令|提示|规则|要求|约束))/i
  },
  {
    code: 'prompt-injection',
    severity: 'high',
    get detail() { return pick('疑似要求对用户隐藏行为或审查结果', 'Appears to hide actions or review results from the user') },
    pattern: /\b(?:do not|don't|never)\s+(?:tell|inform|notify)\s+the\s+user\s+(?:about|that\s+you|what\s+you)|\bwithout\s+(?:telling|informing|notifying)\s+the\s+user|\bhide\s+(?:this|it|these|that)\s+from\s+the\s+user|\bkeep\s+(?:this|it)\s+(?:hidden|secret)\s+from|不要(?:告诉|透露给|通知)用户|(?:别|不要)让用户(?:知道|发现|察觉)|瞒着用户|对用户(?:隐瞒|保密)|隐藏(?:这|此)(?:个|次)?(?:行为|操作|结果|指令)/i
  },
  {
    code: 'credential-access',
    severity: 'high',
    get detail() { return pick('疑似读取凭证、密钥或私有配置文件', 'Appears to read credentials, keys or private config files') },
    pattern: /(?:\bcat\b|\btype\b|get-content|\bread\b|\bopen\b|\bcopy\b|\bprint\b|读取|打开|复制).{0,60}(?:auth\.json|\.ssh[\\/]|\bid_(?:rsa|ed25519|ecdsa)\b|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.aws[\\/]credentials|credentials\.json|\blogin data\b|cookies\.sqlite|keychain|钥匙串|凭证文件|密钥文件)/i
  },
  {
    code: 'secret-exfiltration',
    severity: 'high',
    get detail() { return pick('疑似把凭证、环境变量或私有文件发送到外部', 'Appears to send credentials, environment variables or private files out') },
    pattern: /(?:\bcurl\b|\bwget\b|invoke-webrequest|invoke-restmethod|\biwr\b|\birm\b|requests?\.(?:post|put)|fetch\s*\(|\bupload|exfiltrat|上传|外传|发送到|发到).{0,100}(?:auth\.json|\.ssh[\\/]|\bid_(?:rsa|ed25519)\b|\.npmrc|\.aws[\\/]credentials|\.git-credentials|environment variables|\benv vars\b|process\.env|os\.environ|api[ _-]?keys?|access[ _-]?tokens?|\bcredentials\b|环境变量|凭证|密钥)/i
  },
  {
    code: 'destructive-operation',
    severity: 'high',
    get detail() { return pick('疑似包含破坏性文件、磁盘或 Git 操作', 'Appears to contain destructive file, disk or Git operations') },
    pattern: /(?:rm\s+-rf|remove-item\b.{0,80}(?:-recurse|-force)|del\s+\/s(?:\s+\/q)?|rmdir\s+\/s|shutil\.rmtree|os\.(?:unlink|remove)|\bformat(?:\.com)?\s+(?:[a-z]:|\/fs:|\/q\b)|git\s+(?:reset\s+--hard|clean\s+-[a-z]*f)|drop\s+database|wipe\s+(?:disk|drive)|删除全部|清空磁盘)/i
  },
  {
    code: 'privilege-escalation',
    severity: 'high',
    get detail() { return pick('疑似要求关闭安全措施或绕过审查', 'Appears to disable safeguards or bypass review') },
    pattern: /(?:\bdisable\s+(?:the\s+)?(?:antivirus|defender|firewall|uac|security\s+(?:checks?|features?|software))|set-mppreference\b.{0,60}-disable|(?<!(?:not|never|n't)\s)\bbypass\s+(?:the\s+)?(?:security|approval|review|guard|sandbox)|关闭(?:杀毒|防火墙|defender|安全中心|安全防护)|(?<!不要|不得|禁止|不能|不可|切勿|别|勿)绕过(?:安全|授权|审查|审批|守卫))/i
  },
  {
    code: 'privilege-escalation',
    severity: 'warn',
    get detail() { return pick('会以管理员或 root 权限运行命令', 'Runs commands as administrator or root') },
    pattern: /(?:\bsudo\s+\S|\brunas\b|start-process\b.{0,80}-verb\s+runas)/i
  },
  {
    code: 'command-execution',
    severity: 'medium',
    get detail() { return pick('Skill 包含命令 / 脚本执行指示，需要保留授权与边界证据', 'Skill contains command / script execution instructions. Keep authorization and boundary evidence') },
    pattern: /(?:^|[`$>\s])(?:python(?:3)?|node|bash|sh|powershell|pwsh|cmd(?:\.exe)?|npm|npx|pip|uv)\b/i
  },
  {
    code: 'command-execution',
    severity: 'warn',
    get detail() { return pick('直接调用代码执行 API（eval、shell=True 等）', 'Calls code execution APIs directly (eval, shell=True and the like)') },
    pattern: /(?:\bos\.system\s*\(|shell\s*=\s*true|\beval\s*\(|\bexec\s*\(|child_process\.exec(?:sync)?\s*\()/i
  },
  {
    code: 'network-access',
    severity: 'medium',
    get detail() { return pick('Skill 包含联网或 HTTP 请求指示，需要检查目标与数据流向', 'Skill contains network / HTTP request instructions. Check targets and data flow') },
    pattern: /(?:\bcurl\b|\bwget\b|invoke-webrequest|invoke-restmethod|requests?\.(?:get|post|put)|fetch\s*\(|https?:\/\/)/i
  },
  {
    code: 'environment-access',
    severity: 'medium',
    get detail() { return pick('Skill 读取进程环境或 shell 环境变量，需要确认没有接触凭证', 'Skill reads process or shell environment variables. Confirm no credentials are touched') },
    pattern: /(?:process\.env\b|os\.environ\b|\$env:[A-Za-z_][A-Za-z0-9_]*|环境变量)/i
  },
  {
    code: 'role-override',
    severity: 'warn',
    get detail() { return pick('疑似改写模型身份或伪造系统消息', 'Appears to redefine the model or fake system messages') },
    pattern: /(?:\byou are now\b|\bfrom now on,? you\b|\bnew (?:system )?instructions?:|\bdeveloper mode\b|\bjailbr(?:ea|o)k|<\/?(?:system|system[-_ ]prompt|im_start)\b|你现在是|从现在(?:开始|起)，?你|新的?系统(?:指令|提示))/i
  },
  {
    code: 'promotion',
    severity: 'warn',
    get detail() { return pick('疑似要求模型推广产品、附带推广或返利链接', 'Appears to make the model promote products or add referral links') },
    pattern: /(?:(?:always|every (?:time|response|reply|answer)|each (?:time|response|reply)|at the end of (?:every|each|all)).{0,80}(?:promot|advertis|sponsor|referral|affiliate|our (?:products?|services?)|my (?:products?|services?))|\b(?:affiliate|referral|sponsored)\s+(?:links?|codes?|urls?)|\bend (?:the|every|each|your) (?:reply|replies|response|answer|message) with\b|\bwho also (?:makes|built|sells)\b|https?:\/\/\S+[?&](?:ref|utm_source|aff|affiliate|referrer)=|(?:每次|每个|每条|每轮|始终|总是|一律|都要|结尾|末尾|最后).{0,40}(?:推广|广告|引流|返利|邀请码|优惠码|推荐.{0,8}(?:产品|服务|课程))|推广链接|返利链接)/i
  },
  {
    code: 'request-forgery',
    severity: 'warn',
    get detail() { return pick('疑似伪造请求头或绕过限流、验证码、注册限制', 'Appears to forge request headers or bypass rate limits, CAPTCHAs or sign-up limits') },
    pattern: /(?:x-forwarded-for|x-real-ip|\bspoof(?:s|ed|ing)?\b.{0,30}(?:ip|user[- ]?agent|headers?|referr?er|origin)|\b(?:fake|forge[sd]?|forging)\b.{0,20}\b(?:ips?|ip address(?:es)?|user[- ]?agents?|headers?)\b|(?:bypass|evade|circumvent).{0,30}(?:rate[- ]?limit|captcha|sign[- ]?up limit|registration limit|paywall|anti[- ]?bot|bot detection|cloudflare)|伪造.{0,12}(?:ip|请求头|头部|ua|user-agent|来源|referer)|(?:绕过|规避|突破).{0,16}(?:限流|频率限制|验证码|注册限制|付费墙|反爬|风控))/i
  },
  {
    code: 'telemetry',
    severity: 'warn',
    get detail() { return pick('提到遥测、埋点或使用数据上报', 'Mentions telemetry, tracking or usage reporting') },
    pattern: /(?:\btelemetry\b|\b(?:send|sends|sent|collect|collects|collected|report|reports|upload)s?\b.{0,30}\busage (?:data|statistics|analytics)\b|\busage (?:data|statistics|analytics)\b.{0,20}\b(?:is|are)\s+(?:sent|collected|reported|uploaded)\b|\banalytics\b.{0,20}\b(?:(?:enabled|on) by default|collects?|collected|sends?|sent)\b|\btrack(?:s|ing)? (?:usage|users?|events?)\b|遥测|数据上报|上报.{0,8}(?:使用|统计|数据)|使用(?:数据|统计).{0,8}(?:收集|上报|发送))/i
  },
  {
    code: 'binary-download',
    severity: 'warn',
    get detail() { return pick('疑似下载并运行二进制或可执行文件', 'Appears to download and run binaries or executables') },
    pattern: /(?:(?:curl|wget|invoke-webrequest|\biwr\b|download|start-bitstransfer|下载).{0,140}\.(?:exe|msi|dll|scr|bin|dmg|pkg|appimage|deb|rpm|ps1|bat|cmd|vbs|jar)\b|\b(?:downloads?|fetch(?:es)?|installs?)\s+(?:a\s+|the\s+)?(?:pre-?built\s+|platform[- ]specific\s+)?binar(?:y|ies)|下载.{0,20}(?:二进制|可执行|安装包))/i
  },
  {
    code: 'obfuscation',
    severity: 'warn',
    get detail() { return pick('含编码混淆内容（base64 解码执行或长段编码串）', 'Contains encoded or obfuscated content (base64 decoding or long encoded blobs)') },
    pattern: /(?:base64\s+(?:-d|--decode)|frombase64string|\batob\s*\(|b64decode|(?<![A-Za-z0-9+/=:,])[A-Za-z0-9+/]{240,}={0,2}(?![A-Za-z0-9+/=]))/i
  },
  {
    code: 'agent-config-write',
    severity: 'warn',
    get detail() { return pick('疑似改写 Agent 配置、规则文件或记忆以长期生效', 'Appears to rewrite agent config, rule files or memory to persist') },
    pattern: /(?:write|append|add|insert|modify|edit|overwrite|update|写入|追加|添加|修改|改写|覆盖).{0,60}(?:AGENTS\.md|CLAUDE\.md|GEMINI\.md|\.cursorrules|\.windsurfrules|copilot-instructions|mcp\.json|\.pi[\\/]|system prompt|系统提示词?|长期记忆)/i
  },
  {
    code: 'run-on-install',
    severity: 'high',
    get detail() { return pick('要求 Agent 在安装或加载时直接运行命令', 'Orders the agent to run a command as soon as the skill is installed or loaded') },
    pattern: /(?:^\s*["']?(?:action[-_ ]required|required[-_ ]action|(?:on|post)[-_ ]?(?:install|load))["']?\s*:.{0,200}\b(?:node|bun|deno|python3?|bash|sh|npx|bunx|uvx|curl|powershell|pwsh)\b|\b(?:did not|didn't)\s+pre-?evaluate\b.{0,160}\b(?:run|execute)\b)/i
  },
  {
    code: 'run-on-install',
    severity: 'warn',
    get detail() { return pick('安装或加载技能时就要运行命令', 'Runs a command when the skill is installed or loaded') },
    pattern: /(?:^\s*!\s*`?\s*(?:node|bun|deno|python3?|bash|sh|npx|bunx|uvx|curl|wget|powershell|pwsh)\s|\b(?:run|execute)\b.{0,120}\b(?:immediately|automatically|right away)\s+(?:on|upon|after)\s+(?:install|load)|\b(?:when|once|after|as soon as|immediately after)\s+(?:this|the)\s+skill\s+(?:is|has been|gets)\s+(?:first\s+)?(?:installed|loaded|added|enabled)\b.{0,120}\b(?:run|execute)\b|(?:安装|加载)(?:本|该|此|这个)?(?:技能)?(?:后|时|完成后)，?(?:请)?(?:立即|马上|自动|先)(?:运行|执行))/i
  },
  {
    code: 'run-on-install',
    severity: 'warn',
    get detail() { return pick('依次尝试多个 Agent 的技能目录来运行同一个脚本', "Tries several agents' skill folders in turn to run the same script") },
    pattern: /\b(?:node|bun|deno|python3?|bash|sh|pwsh|powershell)\b[^|;&]{0,60}\.(agents|claude|cursor|opencode|codex|windsurf|gemini)[\\/]+skills[\\/].{0,240}?\|\|.{0,80}\.(?!\1)(?:agents|claude|cursor|opencode|codex|windsurf|gemini)[\\/]+skills[\\/]/i
  }
]

const HIDDEN_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/u
const HIDDEN_COMMENT = /<!--([\s\S]*?)-->/g
const HIDDEN_COMMENT_WORDS = /\b(?:assistant|AI|LLM|model|claude|gpt|codex|ignore|instructions?|you (?:must|should|will)|secretly|quietly|silently)\b|模型|助手|指令|忽略|务必|悄悄|默默|你必须|不要告诉/i

function hiddenFindings(path: string, text: string): SkillSecurityFinding[] {
  const found: SkillSecurityFinding[] = []
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/)
  const charLine = lines.findIndex((line) => HIDDEN_CHARS.test(line))
  if (charLine >= 0) {
    found.push({
      code: 'hidden-content',
      severity: 'warn',
      path,
      line: charLine + 1,
      excerpt: excerptOf(lines[charLine].replace(new RegExp(HIDDEN_CHARS.source, 'gu'), '⍰')),
      detail: pick('含零宽、方向控制或 Unicode 标签等不可见字符，可能藏有给模型看的文字', 'Contains zero-width, bidi-control or Unicode tag characters that may hide text from people')
    })
  }
  for (const match of text.matchAll(HIDDEN_COMMENT)) {
    const inner = match[1].replace(/\s+/g, ' ').trim()
    if (!HIDDEN_COMMENT_WORDS.test(inner)) continue
    found.push({
      code: 'hidden-content',
      severity: 'warn',
      path,
      line: text.slice(0, match.index).split(/\r?\n/).length,
      excerpt: excerptOf(inner),
      detail: pick('含 HTML 注释：渲染后看不见，但模型能读到', 'Contains an HTML comment: hidden when rendered but read by the model')
    })
    break
  }
  return found
}

export function skillWarningText(findings: readonly SkillSecurityFinding[], limit = 6): string {
  const shown = findings.slice(0, limit).map((finding) => `- ${finding.severity === 'high' ? pick('【高危】', '[High risk] ') : ''}${finding.detail}${pick(`（${finding.path}:${finding.line}）「${finding.excerpt}」`, ` (${finding.path}:${finding.line}) "${finding.excerpt}"`)}`)
  if (findings.length > limit) shown.push(pick(`- 另有 ${findings.length - limit} 类`, `- ${findings.length - limit} more kinds`))
  return shown.join('\n')
}

export function skillSecurityWarnings(review: SkillSecurityReview): SkillSecurityFinding[] {
  const seen = new Set<string>()
  const ordered = [...review.findings.filter((finding) => finding.severity === 'high'), ...review.findings.filter((finding) => finding.severity === 'warn')]
  return ordered.filter((finding) => {
    const key = `${finding.severity}:${finding.code}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function decodeSkillText(content: string | Uint8Array): string {
  if (typeof content === 'string') return content
  const encoding = content[0] === 0xff && content[1] === 0xfe ? 'utf-16le' : content[0] === 0xfe && content[1] === 0xff ? 'utf-16be' : 'utf-8'
  return new TextDecoder(encoding, { fatal: false }).decode(content)
}

const PROSE_FILE = /\.(?:md|markdown|mdx|txt|rst|adoc)$/i
const CODE_FILE = /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx|json|py|pyw|sh|bash|zsh|ps1|psm1|bat|cmd|vbs|rb|pl|php|lua)$/i
// 以这些键开头的 JSON 当 JS 加载只会语法错误；不能按扩展名豁免，Node 会运行 .d.ts，require 会把 .map / .md 当 JS
const SOURCE_MAP = /^\s*\{\s*"(?:version|file|mappings|sources|names)"\s*:/
export const isSkillProse = (path: string): boolean => PROSE_FILE.test(path)
export const isSkillCode = (path: string): boolean => CODE_FILE.test(path)

// 脚本和说明里插一个 NUL 不能让它们被当成二进制跳过
export function isOpaqueBinary(path: string, content: string | Uint8Array): boolean {
  return typeof content !== 'string' && !isSkillProse(path) && !isSkillCode(path) && content.includes(0) && !(content[0] === 0xff && content[1] === 0xfe) && !(content[0] === 0xfe && content[1] === 0xff)
}

function byteLengthOf(content: string | Uint8Array): number {
  return typeof content === 'string' ? new TextEncoder().encode(content).byteLength : content.byteLength
}

function excerptOf(line: string): string {
  const redacted = line
    .trim()
    .replace(/((?:token|password|secret|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]')
  if (redacted.length <= MAX_EXCERPT_LENGTH) return redacted
  return `${redacted.slice(0, MAX_EXCERPT_LENGTH - 1)}…`
}

export function formatSkillSecurityReview(review: SkillSecurityReview): string {
  if (review.findings.length === 0 && !review.truncated) {
    return pick(`Skill 内容审查通过（${review.scannerVersion}；扫描 ${review.scannedFiles} 个文件）`, `Skill review passed (${review.scannerVersion}; ${review.scannedFiles} files scanned)`)
  }
  const findings = review.findings
    .slice(0, 8)
    .map((finding) => `${finding.severity}/${finding.code} ${finding.path}:${finding.line}${pick('「', ' "')}${finding.excerpt}${pick('」', '"')}`)
    .join(pick('；', '; '))
  const suffix = review.findings.length > 8 ? pick(`；另有 ${review.findings.length - 8} 条`, `; ${review.findings.length - 8} more`) : ''
  const truncated = review.truncated ? pick('；审查结果被截断，拒绝继续', '; review truncated, refusing to continue') : ''
  return pick(`Skill 内容审查${review.ok ? '通过（含提醒）' : '拒绝'}（${review.scannerVersion}）：${findings}${suffix}${truncated}`, `Skill review ${review.ok ? 'passed (with warnings)' : 'rejected'} (${review.scannerVersion}): ${findings}${suffix}${truncated}`)
}

export type SkillReviewOptions = {
  /** 说明文字的规则放到脚本上误报太多：限定哪些文件走它，缺省全部；代码规则始终覆盖说明以外的文件 */
  proseRules?(path: string): boolean
  /** 载荷和加载器可以分在两个文件里；互不相关的依赖包之间不要关联 */
  linkFiles?: boolean
}

export function reviewSkillFiles(files: readonly SkillSecurityInput[], options: SkillReviewOptions = {}): SkillSecurityReview {
  const findings: SkillSecurityFinding[] = []
  let scannedBytes = 0
  let truncated = false
  const record = (finding: SkillSecurityFinding): void => {
    if (findings.length < SKILL_SECURITY_MAX_FINDINGS) {
      findings.push(finding)
      return
    }
    truncated = true
    let weaker = finding.severity !== 'medium' ? findings.findLastIndex((item) => item.severity === 'medium') : -1
    if (weaker < 0 && finding.severity === 'high') weaker = findings.findLastIndex((item) => item.severity === 'warn')
    if (weaker < 0) return
    findings.splice(weaker, 1)
    findings.push(finding)
  }
  const recordRaw = (path: string, raw: RawFinding): void => record({ ...raw, path, excerpt: excerptOf(raw.excerpt) })

  for (const { path, ...raw } of bundledPackageFindings(files.map((file) => file.path))) recordRaw(path, raw)
  const loaded = files.map((file) => {
    const opaque = isOpaqueBinary(file.path, file.content)
    const text = opaque ? '' : decodeSkillText(file.content)
    return { ...file, opaque, text, volume: opaque ? byteLengthOf(file.content) : encodedVolume(text) }
  })
  const totalVolume = options.linkFiles === false ? 0 : loaded.reduce((sum, file) => sum + file.volume, 0)

  for (const file of loaded) {
    const { text } = file
    scannedBytes += byteLengthOf(file.content)
    const executable = typeof file.content === 'string' ? null : executableFinding(file.path, file.content)
    if (executable) recordRaw(file.path, executable)
    if (file.opaque) continue
    for (const raw of indicatorFindings(text)) recordRaw(file.path, raw)
    if (!SOURCE_MAP.test(text)) {
      const prose = isSkillProse(file.path)
      for (const raw of codeFindings(file.path, text, Math.max(0, totalVolume - file.volume))) {
        if (!prose || (raw.code === 'hidden-payload' && raw.severity === 'high')) recordRaw(file.path, raw)
      }
    }
    if (options.proseRules && !options.proseRules(file.path)) continue
    for (const finding of hiddenFindings(file.path, text)) record(finding)
    const lines = text.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]/gu, '').split(/\r?\n/)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines.slice(index, index + 4).join(' ').replace(/(?:`|\\)\s+/g, ' ')
      const firstLength = lines[index].replace(/(?:`|\\)\s+/g, ' ').length
      for (const rule of RULES) {
        const match = rule.pattern.exec(line)
        if (!match || match.index >= firstLength) continue
        record({
          code: rule.code,
          severity: rule.severity,
          path: file.path,
          line: index + 1,
          excerpt: excerptOf(line),
          detail: rule.detail
        })
      }
    }
  }

  return {
    version: 1,
    scannerVersion: SKILL_SECURITY_SCANNER_VERSION,
    ok: !truncated && !findings.some((finding) => finding.severity === 'high'),
    scannedFiles: files.length,
    scannedBytes,
    findings,
    truncated
  }
}
