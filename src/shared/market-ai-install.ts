import type { MarketItem } from './market'
import type { PiCompatLevel } from './pi-package-compat'

export interface AiInstallPromptOptions {
  item: MarketItem
  lang: string
  scope?: 'global' | 'project'
  cwd?: string
  /** 多账号/多实例 MCP 的别名（如 work / personal） */
  accountAlias?: string
  /** 非机密 MCP 设置项（目录路径、非密钥环境变量或参数） */
  mcpSettings?: Record<string, string>
}

function compatGuidance(level: PiCompatLevel, item: MarketItem, en: boolean): string[] {
  const issues = (item.compat?.issues ?? []).slice(0, 4).map((i) => (en ? i.detailEn : i.detail))
  const filter = item.compat?.recommendedFilter
  if (en) {
    switch (level) {
      case 'full':
        return ['Compatibility check: expected full compatibility with Inkstone (tools/skills/commands/RPC UI).']
      case 'adapted':
        return [
          'Compatibility check: ADAPTABLE — core tools/skills work, while terminal-only TUI parts should be degraded or filtered.',
          ...(issues.length ? [`Detected notes: ${issues.join('; ')}`] : []),
          ...(filter ? [`After installation, apply the selective pi package filter in settings.json: ${JSON.stringify(filter)}`] : ['After installation, inspect package.json and filter out incompatible pi.themes or TUI-only extensions if present.'])
        ]
      case 'partial':
        return [
          'Compatibility check: NEEDS SETUP — check OS/platform or local CLI prerequisites before enabling.',
          ...(issues.length ? [`Detected notes: ${issues.join('; ')}`] : [])
        ]
      case 'tui-only':
        return [
          'Compatibility warning: TUI-ONLY — this package appears to target terminal TUI only (themes or full-screen pi-tui overlays) and likely has no effect in Inkstone desktop.',
          ...(issues.length ? [`Detected notes: ${issues.join('; ')}`] : []),
          'Please inspect its package metadata/source first; if it has no usable tools/skills/prompts for Inkstone, report that clearly and do not force install unless I confirm.'
        ]
    }
  }
  switch (level) {
    case 'full':
      return ['兼容度评估：预计与砚完全兼容（工具 / 技能 / 命令 / 标准 RPC 交互均可运行）。']
    case 'adapted':
      return [
        '兼容度评估：可适配运行——核心工具与技能可用，但包含部分终端 TUI 特性需要降级或过滤。',
        ...(issues.length ? [`检测到的问题：${issues.join('；')}`] : []),
        ...(filter
          ? [`安装后请按以下 pi 原生包过滤配置适配 settings.json：${JSON.stringify(filter)}`]
          : ['安装后请检查 package.json 与扩展源码，屏蔽对桌面端无效的 pi.themes 或纯 TUI 扩展文件。'])
      ]
    case 'partial':
      return [
        '兼容度评估：需前置条件——请先核查操作系统兼容性和本机依赖环境，再决定是否启用。',
        ...(issues.length ? [`检测到的问题：${issues.join('；')}`] : [])
      ]
    case 'tui-only':
      return [
        '兼容度预警：仅终端 TUI——该包大概率只针对命令行终端界面（如纯终端配色主题或全屏 pi-tui 组件），在砚桌面端可能完全无效。',
        ...(issues.length ? [`检测到的问题：${issues.join('；')}`] : []),
        '请先帮我核实其元数据和源码：若确实没有砚可用的工具、技能或提示词模板，请直接告诉我并暂缓安装。'
      ]
  }
}

export function buildAiInstallPrompt({ item, lang, scope = 'global', cwd, accountAlias, mcpSettings }: AiInstallPromptOptions): string {
  const en = lang === 'en-US'
  const lines: string[] = []
  const target = item.actionTarget
  const scopeText = scope === 'project' && cwd
    ? (en ? `project scope (${cwd})` : `仅当前项目（${cwd}）`)
    : (en ? 'global scope (all sessions)' : '全局（所有会话）')

  if (en) {
    lines.push(`Please help me install and set up "${item.name}" from the Inkstone Plugin Market.`)
  } else {
    lines.push(`请帮我从砚插件市场安装并配置「${item.name}」。`)
  }

  lines.push(en
    ? `- Kind: ${item.kind} | Source: ${item.origin}${item.version ? ` | Version: ${item.version}` : ''}${item.url ? ` | URL: ${item.url}` : ''}`
    : `- 类型：${item.kind}｜来源：${item.origin}${item.version ? `｜版本：${item.version}` : ''}${item.url ? `｜主页：${item.url}` : ''}`
  )

  if (target.type === 'bundled' || target.type === 'minecraft') {
    lines.push(en
      ? `- Action: run \`yan plugin install --id ${target.id}\` (submit through Inkstone's approval panel).`
      : `- 安装步骤：请先核对 \`yan plugin list\`，再运行 \`yan plugin install --id ${target.id}\`（经宿主审批面板确认）。`
    )
    if (target.id === 'voice-input') {
      lines.push(en
        ? '- Post-install: guide me on downloading the local transcription engine and speech model in Settings → Local tools.'
        : '- 装后引导：提醒并引导我在「设置 → 本机工具」下载本机语音转写程序与推荐模型。'
      )
    } else if (target.id === 'commandcode-proxy') {
      lines.push(en
        ? '- Post-install: remind me to enter my API key in Settings → Models → Custom services (yan-commandcode-proxy). Never ask me to paste secrets into chat.'
        : '- 装后引导：安装后引导我去「设置 → 模型 → 自定义服务」编辑 yan-commandcode-proxy 并填入 Key；切勿在对话里索取或保存明文密钥。'
      )
    } else if (target.id === 'inkstone-minecraft') {
      lines.push(en
        ? '- Post-install: check whether local Java 21/25 is available and ask if I also want Fabric mod development tools enabled.'
        : '- 装后引导：检查本机 Java 21 / 25 环境是否就绪，并询问我是否需要额外开启 Fabric 模组开发工具与技能。'
      )
    } else if (target.id === 'comfyui') {
      lines.push(en
        ? '- Post-install: check local ComfyUI availability and list available workflows once loaded.'
        : '- 装后引导：安装生效后帮我检查本机 ComfyUI 服务状态与可用工作流。'
      )
    }
  } else if (target.type === 'codegraph') {
    lines.push(en
      ? '- Action: first check if `codegraph` CLI is installed (if missing, help install `@colbymchenry/codegraph`), then add the MCP server via `yan mcp add --name codegraph --command codegraph --arg serve --arg --mcp`.'
      : '- 安装步骤：先检查本机是否已安装 `codegraph` 命令（未装则引导执行 `npm i -g @colbymchenry/codegraph`），再通过 `yan mcp add --name codegraph --command codegraph --arg serve --arg --mcp` 添加 MCP 服务，并询问是否为当前项目建立 `.codegraph` 索引。'
    )
  } else if (target.type === 'export') {
    lines.push(en
      ? `- Action: help me export and set up this integration (${target.id}). Explain the target directory and check if Inkstone remote access needs to be enabled.`
      : `- 配置步骤：这是一个外部配套集成（${target.id}）。请指导我导出插件到目标目录，并帮我核对砚的远程接入与配对步骤。`
    )
  } else if (target.type === 'github-skill') {
    const repo = `${target.spec.owner}/${target.spec.repo}`
    lines.push(en
      ? `- Action: acquire skill "${item.name}" from GitHub repo ${repo} (dir: ${target.spec.dir || '.'}, commit: ${target.spec.commit.slice(0, 12)}) via \`yan capabilities discover --repo ${repo}\` and \`yan capabilities acquire\`.`
      : `- 安装步骤：从 GitHub 仓库 ${repo}（目录：${target.spec.dir || '.'}，提交：${target.spec.commit.slice(0, 12)}）接入技能「${item.name}」。请使用 \`yan capabilities discover --repo ${repo}\` 与 \`yan capabilities acquire\` 走哈希校验和安全审查流程，装完后读取 SKILL.md 向我简述用法。`
    )
  } else if (target.type === 'mcp') {
    const cleanAlias = accountAlias?.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
    const instanceName = cleanAlias ? `${target.spec.name}-${cleanAlias}` : target.spec.name
    const nonSecretSettings = Object.entries(mcpSettings ?? {})
      .map(([k, v]) => [k, v.trim()] as const)
      .filter(([, v]) => v.length > 0)
    const cmdLine = target.spec.url
      ? `yan mcp add --name ${instanceName} --url ${target.spec.url}`
      : `yan mcp add --name ${instanceName} --command ${target.spec.command ?? ''}${(target.spec.args ?? []).map((a) => ` --arg ${a}`).join('')}`
    lines.push(en
      ? `- Action: add MCP server "${instanceName}" in ${scopeText} using \`${cmdLine}\` (through Inkstone's approval panel).`
      : `- 安装步骤：按${scopeText}添加 MCP 服务「${instanceName}」，参考命令：\`${cmdLine}\`（经宿主审批面板确认）。`
    )
    if (cleanAlias) {
      lines.push(en
        ? `- Multi-account / profile: configure this as a separate named instance "${instanceName}" (label: "${cleanAlias}") without modifying or overwriting any existing "${target.spec.name}" instances.`
        : `- 多账号 / 多实例配置：请作为独立实例「${instanceName}」（账号/环境标识：${cleanAlias}）新增，不要覆盖已有的「${target.spec.name}」实例。`
      )
    }
    if (nonSecretSettings.length > 0) {
      const formatted = nonSecretSettings.map(([k, v]) => `${k}=${v}`).join(en ? ', ' : '、')
      lines.push(en
        ? `- Non-secret settings provided by user: ${formatted} (apply via --arg or --env as appropriate).`
        : `- 用户填写的非机密设置项：${formatted}（请按该 MCP 规范填入对应的 --arg 或 --env）。`
      )
    }
    if (target.spec.requiredEnv?.length || target.spec.configFields?.some((f) => f.kind === 'secret')) {
      const secretNames = [
        ...(target.spec.requiredEnv ?? []),
        ...(target.spec.configFields ?? []).filter((f) => f.kind === 'secret').map((f) => f.key)
      ]
      const uniqueSecrets = [...new Set(secretNames)]
      lines.push(en
        ? `- Environment / Auth note: this server requires credentials (${uniqueSecrets.join(', ')}). Never write secrets in plaintext into mcp.json or chat; use pi-native OAuth 2.1, \${ENV_VAR} references, or !command evaluation.`
        : `- 凭据与环境提示：该服务声明需要鉴权凭据（${uniqueSecrets.join(', ')}）。请严守砚的安全红线——绝不把密钥明文写入 mcp.json 或留在对话里，优先使用 pi 原生 OAuth 2.1、\${ENV_VAR} 引用或 !command 动态求值。`
      )
    }
  } else if (target.type === 'pi-package') {
    lines.push(en
      ? `- Action: install pi package \`${target.source}\` in ${scopeText} using \`yan package install --source ${target.source}\` (through Inkstone's approval and security review flow).`
      : `- 安装步骤：按${scopeText}安装 pi 扩展包 \`${target.source}\`，请通过 \`yan package install --source ${target.source}\` 走宿主审批、安全扫描与试加载流程。`
    )
    if (item.compat) {
      for (const note of compatGuidance(item.compat.level, item, en)) lines.push(`- ${note}`)
    }
  } else if (target.type === 'archive') {
    lines.push(en
      ? `- Action: verify SHA-256 (${target.spec.sha256.slice(0, 16)}...) and install external archive plugin "${target.spec.id}" v${target.spec.version} from ${target.spec.archiveUrl}.`
      : `- 安装步骤：校验 SHA-256（${target.spec.sha256.slice(0, 16)}…）并安装外置归档插件「${target.spec.id}」v${target.spec.version}（来源：${target.spec.archiveUrl}）。`
    )
  } else {
    lines.push(en
      ? `- Action: inspect the source at ${target.url} (it may be a Claude Code plugin, MCP config, or skill repository), explain what capabilities it provides, and help adapt it into Inkstone native skills / MCP servers safely after my approval.`
      : `- 适配安装：请先查看来源 ${target.url} 的结构（可能包含 Claude Code 插件、.mcp.json、SKILL.md 或 pi 包），先向我说明它提供的能力与风险，经我确认后转换为砚原生的技能或 MCP 服务。`
    )
  }

  if (item.risk) {
    lines.push(en ? `- Risk note: ${item.risk}` : `- 风险提示：${item.risk}`)
  }
  if (item.prerequisites?.length) {
    const pre = item.prerequisites.map((p) => p.label).join(en ? '; ' : '；')
    lines.push(en ? `- Prerequisites to check: ${pre}` : `- 需核查的前置条件：${pre}`)
  }

  lines.push(en
    ? 'Review only the target plugin/MCP/Skill itself (do not scan host or pi-runtime internals), proceed directly with the command above through Inkstone approval gates, run a minimal verification afterward, and tell me what changed, when it takes effect, and one quick example to try.'
    : '只需核查目标插件/MCP/Skill 本身的来源与参数（不要扫描宿主或 pi-runtime 源码），直接按上述步骤推进并自动完成安全审查与兼容性核查（按砚宿主审批流程推进）；完成后做一次最小可用性检查，并告诉我：改动了什么、何时生效，以及一句可以立刻试用的示例。'
  )

  return lines.join('\n')
}
