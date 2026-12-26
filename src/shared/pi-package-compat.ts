export type PiCompatLevel = 'full' | 'adapted' | 'partial' | 'tui-only'

export type PiCompatIssueKind =
  | 'tui-theme-only'
  | 'tui-themes-bundled'
  | 'tui-custom-ui'
  | 'tui-editor-override'
  | 'tui-raw-tty'
  | 'tui-chrome'
  | 'tui-shortcut'
  | 'tui-render'
  | 'builtin-overlap'
  | 'platform-unsupported'
  | 'missing-manifest'

export interface PiCompatIssue {
  kind: PiCompatIssueKind
  severity: 'info' | 'warn' | 'block'
  file?: string
  detail: string
  detailEn: string
}

export interface PiPackageResourceSummary {
  extensions: string[]
  skills: string[]
  prompts: string[]
  themes: string[]
}

export interface PiAdaptFilter {
  source: string
  extensions?: string[]
  skills?: string[]
  prompts?: string[]
  themes?: string[]
}

export interface PiCompatReport {
  level: PiCompatLevel
  /** 仅依赖 npm/目录元数据推断，尚未读取源码 */
  estimated: boolean
  summary: string
  summaryEn: string
  supportedCapabilities: string[]
  issues: PiCompatIssue[]
  resources?: PiPackageResourceSummary
  /** 当 level 为 adapted 且可通过 pi 包对象过滤优化时提供 */
  recommendedFilter?: PiAdaptFilter
}

export interface PiPackageMetaInput {
  name: string
  description?: string
  keywords?: readonly string[]
  os?: readonly string[]
}

export interface PiPackageSourceFile {
  path: string
  content: string
}

export interface PiPackageAnalyzeInput {
  source: string
  manifest: Record<string, unknown> | null
  files: readonly PiPackageSourceFile[]
  platform?: string
}

function defaultPlatform(): string | undefined {
  const proc = (globalThis as { process?: { platform?: unknown } }).process
  if (typeof proc?.platform === 'string' && proc.platform.length > 0) return proc.platform
  if (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string') {
    const ua = navigator.userAgent
    if (/Windows/i.test(ua)) return 'win32'
    if (/Macintosh|Mac OS/i.test(ua)) return 'darwin'
    if (/Linux/i.test(ua)) return 'linux'
  }
  return undefined
}

const THEME_ONLY_NAME = /(?:^|[-_/])(themes?|colorscheme|colors?|palette|catppuccin|dracula|nord|tokyo-?night|gruvbox|solarized|monokai|kanagawa|everforest|rose-?pine)(?:$|[-_])/i
const THEME_ONLY_DESC = /\b(color\s*scheme|terminal\s+themes?|tui\s+themes?|pi\s+themes?|theme\s+pack|themes?\s+for\s+pi)\b/i
const TUI_ONLY_DESC = /\b(tui\s+widget|terminal\s+overlay|custom\s+editor\s+component|status\s*bar\s+theme|footer\s+theme|powerline|tmux\s+status|vim\s+keybindings?|keybinding\s+mode)\b/i
const FUNCTIONAL_HINT = /\b(tool|tools|skill|skills|mcp|prompt|prompts|agent|provider|model|browser|search|git|github|lsp|lint|test|review|plan|workflow|memory|fetch|sql|db|docker|k8s|translate|i18n|zh-?cn)\b/i

export function assessPiPackageMeta(meta: PiPackageMetaInput, platform: string | undefined = defaultPlatform()): PiCompatReport {
  const name = meta.name ?? ''
  const desc = meta.description ?? ''
  const keywords = (meta.keywords ?? []).map((item) => item.toLowerCase())
  const combined = `${name} ${desc} ${keywords.join(' ')}`
  const issues: PiCompatIssue[] = []

  if (platform && Array.isArray(meta.os) && meta.os.length > 0) {
    const allowed = meta.os.filter((item) => !item.startsWith('!'))
    const denied = meta.os.filter((item) => item.startsWith('!')).map((item) => item.slice(1))
    const unsupported = denied.includes(platform) || (allowed.length > 0 && !allowed.includes(platform))
    if (unsupported) {
      issues.push({
        kind: 'platform-unsupported',
        severity: 'block',
        detail: `包声明仅支持平台 ${meta.os.join(', ')}，与当前系统（${platform}）不匹配`,
        detailEn: `Package declares OS ${meta.os.join(', ')}, which does not match ${platform}`
      })
      return {
        level: 'partial',
        estimated: true,
        summary: '平台声明与当前系统不匹配，可能无法运行',
        summaryEn: 'Declared OS does not match the current platform',
        supportedCapabilities: [],
        issues
      }
    }
  }

  const hasFunctionalSignal = FUNCTIONAL_HINT.test(combined) || keywords.some((k) => ['pi-skill', 'pi-tools', 'mcp', 'skill', 'skills', 'tools', 'prompts'].includes(k))
  const looksTheme = THEME_ONLY_NAME.test(name) || THEME_ONLY_DESC.test(desc) || keywords.some((k) => k === 'pi-theme' || k === 'theme' || k === 'themes')
  const looksTuiOnly = TUI_ONLY_DESC.test(desc) || keywords.some((k) => k === 'pi-tui' || k === 'tui-only')

  if (looksTheme && !hasFunctionalSignal) {
    issues.push({
      kind: 'tui-theme-only',
      severity: 'block',
      detail: '疑似终端 TUI 配色主题包；砚使用独立的桌面主题系统，安装后不会生效',
      detailEn: 'Appears to be a terminal TUI theme package; Inkstone uses its own desktop theme system'
    })
    return {
      level: 'tui-only',
      estimated: true,
      summary: '仅适用于命令行终端 TUI，对砚桌面端无效',
      summaryEn: 'Terminal TUI only; has no effect in Inkstone desktop',
      supportedCapabilities: [],
      issues
    }
  }

  if (looksTuiOnly && !hasFunctionalSignal) {
    issues.push({
      kind: 'tui-custom-ui',
      severity: 'warn',
      detail: '描述偏重终端 TUI 界面定制，安装前将按源码检测实际兼容能力',
      detailEn: 'Description focuses on terminal TUI customization; source will be inspected before enabling'
    })
    return {
      level: 'adapted',
      estimated: true,
      summary: '含终端 TUI 定制特性，砚会按兼容度自动降级或过滤',
      summaryEn: 'Contains terminal TUI features; Inkstone adapts or filters incompatible parts',
      supportedCapabilities: [],
      issues
    }
  }

  if (looksTheme && hasFunctionalSignal) {
    issues.push({
      kind: 'tui-themes-bundled',
      severity: 'info',
      detail: '同时包含功能与终端主题；安装后可自动屏蔽无效的终端主题部分',
      detailEn: 'Bundles both features and terminal themes; terminal themes can be filtered out automatically'
    })
    return {
      level: 'adapted',
      estimated: true,
      summary: '核心功能可用，附带的终端主题将自动忽略',
      summaryEn: 'Core features work; bundled terminal themes are skipped',
      supportedCapabilities: [],
      issues
    }
  }

  return {
    level: 'full',
    estimated: true,
    summary: '预计与砚完整兼容（支持工具、技能、命令、钩子与标准交互）',
    summaryEn: 'Expected full compatibility with Inkstone (tools, skills, commands, hooks, RPC UI)',
    supportedCapabilities: [],
    issues
  }
}

const STRING_ARRAY = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : []

const OVERLAP_PATTERNS: ReadonlyArray<{ re: RegExp; label: string; labelEn: string }> = [
  { re: /registerTool\s*\(\s*\{[\s\S]{0,120}?name\s*:\s*['"`](?:question|ask_user|askUser)['"`]/, label: '提问工具（与砚内置 question 重叠）', labelEn: 'Question tool (overlaps Inkstone built-in question)' },
  { re: /registerTool\s*\(\s*\{[\s\S]{0,120}?name\s*:\s*['"`](?:todos?|task_?plan|todo_?write)['"`]/, label: '待办工具（与砚内置 todos 重叠）', labelEn: 'Todo tool (overlaps Inkstone built-in todos)' },
  { re: /\.on\s*\(\s*['"`]session_before_compact['"`]/, label: '自定义上下文压缩钩子（可能与砚压缩保真逻辑冲突）', labelEn: 'Custom compaction hook (may overlap Inkstone compaction)' }
]

const COMPAT_CAPABILITY_CHECKS: ReadonlyArray<{ re: RegExp; name: string }> = [
  { re: /\.registerTool\s*\(/, name: 'tool' },
  { re: /\.registerCommand\s*\(/, name: 'command' },
  { re: /\.registerProvider\s*\(/, name: 'provider' },
  { re: /\.on\s*\(\s*['"`](?:before_agent_start|tool_call|tool_result|context|turn_start|turn_end|session_start|agent_start|agent_end)['"`]/, name: 'hook' },
  { re: /ctx\.ui\.(?:select|confirm|input|editor|notify|setStatus|setTitle|setEditorText)\s*\(/, name: 'rpc-ui' }
]

export function analyzePiPackageCompat(input: PiPackageAnalyzeInput): PiCompatReport {
  const platform = input.platform ?? defaultPlatform()
  const manifest = input.manifest
  const issues: PiCompatIssue[] = []
  const supported = new Set<string>()

  if (!manifest) {
    issues.push({
      kind: 'missing-manifest',
      severity: 'warn',
      detail: '未找到 package.json，无法确定包声明的资源结构',
      detailEn: 'Missing package.json; cannot inspect declared resources'
    })
    return {
      level: 'partial',
      estimated: false,
      summary: '缺少 package.json 清单，需人工核对',
      summaryEn: 'Missing package.json manifest; manual check needed',
      supportedCapabilities: [],
      issues
    }
  }

  const osField = STRING_ARRAY(manifest.os)
  if (platform && osField.length > 0) {
    const allowed = osField.filter((item) => !item.startsWith('!'))
    const denied = osField.filter((item) => item.startsWith('!')).map((item) => item.slice(1))
    if (denied.includes(platform) || (allowed.length > 0 && !allowed.includes(platform))) {
      issues.push({
        kind: 'platform-unsupported',
        severity: 'block',
        file: 'package.json',
        detail: `包仅支持 ${osField.join(', ')}，当前系统为 ${platform}`,
        detailEn: `Package supports only ${osField.join(', ')}, current platform is ${platform}`
      })
    }
  }

  const pi = manifest.pi && typeof manifest.pi === 'object' && !Array.isArray(manifest.pi)
    ? manifest.pi as Record<string, unknown>
    : null

  const resources: PiPackageResourceSummary = {
    extensions: pi ? STRING_ARRAY(pi.extensions) : input.files.some((f) => f.path.startsWith('extensions/')) ? ['extensions'] : [],
    skills: pi ? STRING_ARRAY(pi.skills) : input.files.some((f) => f.path.startsWith('skills/')) ? ['skills'] : [],
    prompts: pi ? STRING_ARRAY(pi.prompts) : input.files.some((f) => f.path.startsWith('prompts/')) ? ['prompts'] : [],
    themes: pi ? STRING_ARRAY(pi.themes) : input.files.some((f) => f.path.startsWith('themes/')) ? ['themes'] : []
  }

  if (resources.skills.length > 0) supported.add('skill')
  if (resources.prompts.length > 0) supported.add('prompt')

  const codeFiles = input.files.filter((file) => /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/i.test(file.path) && !file.path.startsWith('node_modules/'))
  const blockedExtensionFiles = new Set<string>()
  let hasFunctionalCode = false
  let hasTuiHardBlock = false
  let hasSoftDegrade = false

  for (const file of codeFiles) {
    const text = file.content
    let fileHasFunctional = false
    for (const check of COMPAT_CAPABILITY_CHECKS) {
      if (check.re.test(text)) {
        supported.add(check.name)
        fileHasFunctional = true
        hasFunctionalCode = true
      }
    }

    let fileHardBlocked = false
    if (/ctx\.ui\.custom\s*\(/.test(text) || /from\s+['"`]@mariozechner\/pi-tui['"`]/.test(text)) {
      fileHardBlocked = true
      hasTuiHardBlock = true
      issues.push({
        kind: 'tui-custom-ui',
        severity: fileHasFunctional ? 'warn' : 'block',
        file: file.path,
        detail: '使用 @mariozechner/pi-tui 或 ctx.ui.custom() 全屏终端组件，砚桌面 RPC 模式无法渲染该交互',
        detailEn: 'Uses @mariozechner/pi-tui or ctx.ui.custom() terminal overlay, unsupported in Inkstone RPC mode'
      })
    }

    if (/ctx\.ui\.setEditorComponent\s*\(/.test(text)) {
      fileHardBlocked = true
      hasTuiHardBlock = true
      issues.push({
        kind: 'tui-editor-override',
        severity: fileHasFunctional ? 'warn' : 'block',
        file: file.path,
        detail: '替换终端编辑器组件（setEditorComponent），砚使用独立桌面输入框，此能力不生效',
        detailEn: 'Replaces terminal editor via setEditorComponent, ignored by Inkstone desktop composer'
      })
    }

    if (/process\.stdin\.setRawMode\s*\(/.test(text)) {
      fileHardBlocked = true
      hasTuiHardBlock = true
      issues.push({
        kind: 'tui-raw-tty',
        severity: 'block',
        file: file.path,
        detail: '直接接管终端 raw TTY 输入（setRawMode），在桌面子进程模式下不可用',
        detailEn: 'Requires raw TTY stdin (setRawMode), unavailable in desktop RPC child process'
      })
    }

    if (/ctx\.ui\.(?:setFooter|setHeader|setWorkingMessage|setToolsExpanded)\s*\(/.test(text) || /ctx\.ui\.setWidget\s*\([^,]+,\s*(?:\(|async\s*\(|function\b)/.test(text)) {
      hasSoftDegrade = true
      issues.push({
        kind: 'tui-chrome',
        severity: 'info',
        file: file.path,
        detail: '包含终端页眉/页脚或函数式 TUI 挂件，砚会安全忽略这些终端装饰并保持核心功能运行',
        detailEn: 'Uses terminal header/footer or functional TUI widget; Inkstone safely skips chrome while keeping core features'
      })
    }

    if (/\.registerShortcut\s*\(/.test(text)) {
      hasSoftDegrade = true
      issues.push({
        kind: 'tui-shortcut',
        severity: 'info',
        file: file.path,
        detail: '注册了终端快捷键（registerShortcut），在桌面端请通过命令面板或斜杠命令触发',
        detailEn: 'Registers terminal shortcuts (registerShortcut); use slash commands or command palette in Inkstone'
      })
    }

    if (/\b(?:renderCall|renderResult)\s*[:(]/.test(text)) {
      hasSoftDegrade = true
      issues.push({
        kind: 'tui-render',
        severity: 'info',
        file: file.path,
        detail: '自定义终端工具渲染（renderCall/renderResult），砚会改为使用原生结构化工具卡片展示',
        detailEn: 'Defines custom terminal tool renderers; Inkstone displays structured tool cards instead'
      })
    }

    for (const overlap of OVERLAP_PATTERNS) {
      if (overlap.re.test(text)) {
        hasSoftDegrade = true
        issues.push({
          kind: 'builtin-overlap',
          severity: 'warn',
          file: file.path,
          detail: overlap.label,
          detailEn: overlap.labelEn
        })
      }
    }

    if (fileHardBlocked && !fileHasFunctional) blockedExtensionFiles.add(file.path)
  }

  const hasNonThemeResources = resources.extensions.length > 0 || resources.skills.length > 0 || resources.prompts.length > 0

  if (resources.themes.length > 0 && !hasNonThemeResources) {
    issues.push({
      kind: 'tui-theme-only',
      severity: 'block',
      file: 'package.json',
      detail: '此包仅包含终端主题（pi.themes），对砚的桌面外观系统无效',
      detailEn: 'Package only provides terminal themes (pi.themes), which do not apply to Inkstone desktop UI'
    })
    return {
      level: 'tui-only',
      estimated: false,
      summary: '纯终端 TUI 主题包，对砚桌面端无效',
      summaryEn: 'Terminal TUI theme-only package; no effect in Inkstone desktop',
      supportedCapabilities: [],
      issues,
      resources
    }
  }

  if (resources.themes.length > 0 && hasNonThemeResources) {
    hasSoftDegrade = true
    issues.push({
      kind: 'tui-themes-bundled',
      severity: 'info',
      file: 'package.json',
      detail: `附带 ${resources.themes.length} 项终端主题，适配安装时将自动屏蔽 themes 字段`,
      detailEn: `Bundles ${resources.themes.length} terminal theme(s); adaptive install disables themes automatically`
    })
  }

  const platformBlocked = issues.some((item) => item.kind === 'platform-unsupported')
  if (platformBlocked) {
    return {
      level: 'partial',
      estimated: false,
      summary: '当前操作系统不满足包的平台声明',
      summaryEn: 'Current OS does not satisfy package platform requirements',
      supportedCapabilities: [...supported],
      issues,
      resources
    }
  }

  const hasUsableSurface = resources.skills.length > 0 || resources.prompts.length > 0 || hasFunctionalCode
  if (hasTuiHardBlock && !hasUsableSurface) {
    return {
      level: 'tui-only',
      estimated: false,
      summary: '核心交互依赖命令行终端 TUI，无法在砚桌面端工作',
      summaryEn: 'Core interaction depends on terminal TUI and cannot run in Inkstone desktop',
      supportedCapabilities: [],
      issues,
      resources
    }
  }

  const needsFilter = resources.themes.length > 0 || blockedExtensionFiles.size > 0
  const recommendedFilter: PiAdaptFilter | undefined = needsFilter
    ? {
        source: input.source,
        ...(resources.themes.length > 0 ? { themes: [] } : {}),
        ...(blockedExtensionFiles.size > 0
          ? { extensions: [...resources.extensions, ...[...blockedExtensionFiles].map((file) => `!${file}`)] }
          : {})
      }
    : undefined

  if (hasTuiHardBlock || hasSoftDegrade) {
    return {
      level: 'adapted',
      estimated: false,
      summary: recommendedFilter
        ? '核心能力可用，已生成适配过滤方案（自动屏蔽不兼容的终端主题/TUI 扩展）'
        : '核心能力可用，部分终端 TUI 装饰会自动降级',
      summaryEn: recommendedFilter
        ? 'Core capabilities work; adaptive filter ready to skip incompatible TUI themes/extensions'
        : 'Core capabilities work; terminal-only TUI decorations degrade gracefully',
      supportedCapabilities: [...supported],
      issues,
      resources,
      ...(recommendedFilter ? { recommendedFilter } : {})
    }
  }

  return {
    level: 'full',
    estimated: false,
    summary: '与砚完全兼容，所有声明的资源和扩展均可直接运行',
    summaryEn: 'Fully compatible with Inkstone; all declared resources and extensions run natively',
    supportedCapabilities: [...supported],
    issues,
    resources
  }
}
