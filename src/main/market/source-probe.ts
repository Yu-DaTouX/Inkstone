import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parseSkillFrontmatter } from '../capabilities/acquired-skills'
import { inspectPiPackageDir } from './pi-compat'
import type { MarketItem } from '../../shared/market'
import { pick } from '../../shared/ui-lang'

async function readJsonSafe(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * 探测本机目录属于哪种插件生态：
 * 1. Inkstone 原生插件（inkstone-plugin.json）
 * 2. Claude Code / Cursor 风格插件（.claude-plugin/plugin.json）
 * 3. MCP 配置目录（.mcp.json / mcp.json）
 * 4. 独立技能目录（SKILL.md）
 * 5. pi 扩展包（package.json）
 */
export async function probeLocalPluginDir(resolvedDir: string, installedPiSources: ReadonlySet<string>): Promise<MarketItem[]> {
  const out: MarketItem[] = []
  const folderName = basename(resolvedDir)

  const inkstoneManifest = await readJsonSafe(join(resolvedDir, 'inkstone-plugin.json'))
  if (inkstoneManifest && typeof inkstoneManifest.id === 'string') {
    out.push({
      id: `local:inkstone:${resolvedDir}`,
      kind: 'bundle',
      origin: 'local',
      trust: 'community',
      category: 'integration',
      name: String(inkstoneManifest.id),
      version: typeof inkstoneManifest.version === 'string' ? inkstoneManifest.version : '',
      desc: pick(`本机砚插件目录：${resolvedDir}`, `Local Inkstone plugin directory: ${resolvedDir}`),
      tags: ['local', 'inkstone-plugin'],
      installed: false,
      actionTarget: { type: 'external-link', url: resolvedDir }
    })
  }

  const claudeManifest = await readJsonSafe(join(resolvedDir, '.claude-plugin', 'plugin.json'))
  if (claudeManifest) {
    const name = typeof claudeManifest.name === 'string' && claudeManifest.name.trim() ? claudeManifest.name.trim() : folderName
    const desc = typeof claudeManifest.description === 'string' && claudeManifest.description.trim()
      ? claudeManifest.description.trim()
      : pick(`检测到 Claude Code 插件目录（${resolvedDir}），可通过 AI 安装自动适配为砚技能/MCP`, `Detected Claude Code plugin (${resolvedDir}); use AI Install to adapt into Inkstone skills/MCP`)
    out.push({
      id: `local:claude:${resolvedDir}`,
      kind: 'export',
      origin: 'local',
      trust: 'community',
      category: 'integration',
      name,
      version: typeof claudeManifest.version === 'string' ? claudeManifest.version : '',
      desc,
      tags: ['local', 'claude-plugin', 'cross-ecosystem'],
      installed: false,
      actionTarget: { type: 'external-link', url: resolvedDir }
    })
  }

  for (const mcpFile of ['.mcp.json', 'mcp.json']) {
    const mcpDoc = await readJsonSafe(join(resolvedDir, mcpFile))
    const servers = mcpDoc?.mcpServers && typeof mcpDoc.mcpServers === 'object' && !Array.isArray(mcpDoc.mcpServers)
      ? Object.entries(mcpDoc.mcpServers as Record<string, unknown>)
      : []
    for (const [serverName, rawConfig] of servers.slice(0, 8)) {
      if (!rawConfig || typeof rawConfig !== 'object') continue
      const cfg = rawConfig as Record<string, unknown>
      const url = typeof cfg.url === 'string' && /^https:\/\//.test(cfg.url) ? cfg.url : undefined
      const command = typeof cfg.command === 'string' && cfg.command.trim() ? cfg.command.trim() : undefined
      const args = Array.isArray(cfg.args) ? cfg.args.filter((v): v is string => typeof v === 'string') : undefined
      if (!url && !command) continue
      out.push({
        id: `local:mcp:${resolvedDir}:${serverName}`,
        kind: 'mcp',
        origin: 'local',
        trust: 'community',
        category: 'integration',
        name: serverName,
        version: '',
        desc: pick(`从 ${mcpFile} 探测到的 MCP 服务`, `MCP server detected from ${mcpFile}`),
        tags: ['local', 'mcp', url ? 'http' : 'stdio'],
        installed: false,
        actionTarget: {
          type: 'mcp',
          spec: {
            name: serverName,
            transport: url ? 'http' : 'stdio',
            ...(url ? { url } : { command, args })
          }
        }
      })
    }
  }

  if (existsSync(join(resolvedDir, 'SKILL.md'))) {
    const raw = await readFile(join(resolvedDir, 'SKILL.md'), 'utf8').catch(() => '')
    const meta = parseSkillFrontmatter(raw)
    out.push({
      id: `local:skill:${resolvedDir}`,
      kind: 'skill',
      origin: 'local',
      trust: 'community',
      category: 'productivity',
      name: meta.name || folderName,
      version: '',
      desc: meta.description || pick(`本机技能目录：${resolvedDir}`, `Local skill directory: ${resolvedDir}`),
      tags: ['local', 'skill'],
      skillCount: 1,
      installed: false,
      actionTarget: { type: 'external-link', url: resolvedDir }
    })
  }

  if (existsSync(join(resolvedDir, 'package.json')) || out.length === 0) {
    const compat = await inspectPiPackageDir(resolvedDir, resolvedDir)
    out.push({
      id: `direct:local:${resolvedDir}`,
      kind: 'pi-package',
      origin: 'local',
      trust: 'community',
      category: 'coding',
      name: folderName,
      version: '',
      desc: pick(`本地目录 pi 扩展包：${resolvedDir}`, `Local folder pi package: ${resolvedDir}`),
      tags: ['local', 'pi-package'],
      compat,
      installed: installedPiSources.has(resolvedDir),
      actionTarget: { type: 'pi-package', source: resolvedDir }
    })
  }

  return out
}
