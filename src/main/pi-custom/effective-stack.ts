import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { listPackages } from '../packages'
import { PI_AGENT_DIR, YAN_DIR } from '../paths'
import { allUserSkillPaths } from '../user-skills'
import type { McpSettingsSnapshot } from '../../shared/mcp-settings'
import type {
  PiBundledExtensionView,
  PiEffectiveMcpItem,
  PiEffectiveStackSnapshot,
  PiNativeFileEntry
} from '../../shared/pi-custom'
import { listInstructionLayers } from './instructions'
import { listLocalExtensions } from './local-assets'
import { readPiPackageSettingsEntry } from './package-components'

const INKSTONE_BUNDLED_EXTENSIONS: readonly PiBundledExtensionView[] = [
  { name: 'danger-guard.js', category: 'guard', protected: true },
  { name: 'danger-review.js', category: 'guard', protected: true },
  { name: 'external-content.js', category: 'guard', protected: true },
  { name: 'codemode-policy.js', category: 'behavior', protected: false },
  { name: 'compaction-fidelity.js', category: 'behavior', protected: false },
  { name: 'repeat-guard.js', category: 'behavior', protected: false },
  { name: 'preamble.js', category: 'behavior', protected: false },
  { name: 'response-detail.js', category: 'behavior', protected: false },
  { name: 'language.js', category: 'behavior', protected: false },
  { name: 'memory.js', category: 'behavior', protected: false },
  { name: 'question.js', category: 'behavior', protected: false },
  { name: 'prompt-suggestion.js', category: 'behavior', protected: false },
  { name: 'shell-fallback.js', category: 'behavior', protected: false }
]

async function countSkillsInDir(dir: string): Promise<number> {
  if (!existsSync(dir)) return 0
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  let count = 0
  for (const e of entries) {
    if (e.isDirectory() && !e.name.startsWith('.') && existsSync(join(dir, e.name, 'SKILL.md'))) count++
  }
  return count
}

async function countPromptTemplates(agentDir: string, cwd: string): Promise<number> {
  const dirs = [join(agentDir, 'prompts'), ...(cwd ? [join(resolve(cwd), '.pi', 'prompts')] : [])]
  let total = 0
  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    total += entries.filter((e) => e.isFile() && e.name.endsWith('.md')).length
  }
  return total
}

export interface EffectiveStackDeps {
  agentDir?: string
  dataDir?: string
  cwd: string
  projectTrusted: boolean
  mcpSnapshot: () => Promise<McpSettingsSnapshot | null>
  skippedExtensions?: () => Array<{ path: string; reason: string }>
  sessionSkillCount?: () => Promise<number>
}

export async function buildEffectiveStackSnapshot(deps: EffectiveStackDeps): Promise<PiEffectiveStackSnapshot> {
  const agentDir = deps.agentDir ?? PI_AGENT_DIR
  const dataDir = deps.dataDir ?? YAN_DIR
  const cwd = deps.cwd.trim()

  const [instructions, localExtensions, mcpSnap, userYanSkills, piGlobalSkills, projectPiSkills, projectAgentsSkills, sessionSkills, promptTemplateCount] =
    await Promise.all([
      listInstructionLayers(cwd, agentDir),
      listLocalExtensions(cwd, agentDir),
      deps.mcpSnapshot().catch(() => null),
      allUserSkillPaths(dataDir).then((arr) => arr.length, () => 0),
      countSkillsInDir(join(agentDir, 'skills')),
      cwd ? countSkillsInDir(join(resolve(cwd), '.pi', 'skills')) : Promise.resolve(0),
      cwd ? countSkillsInDir(join(resolve(cwd), '.agents', 'skills')) : Promise.resolve(0),
      deps.sessionSkillCount ? deps.sessionSkillCount().catch(() => 0) : Promise.resolve(0),
      countPromptTemplates(agentDir, cwd)
    ])

  const pkgListing = listPackages(cwd, agentDir)
  const packages = await Promise.all(
    (pkgListing.ok ? pkgListing.entries : []).map(async (entry) => {
      const settingsPath = entry.scope === 'project' && cwd ? join(cwd, '.pi', 'settings.json') : join(agentDir, 'settings.json')
      const { filtered } = await readPiPackageSettingsEntry(settingsPath, entry.source)
      return {
        source: entry.source,
        scope: entry.scope,
        name: entry.name,
        version: entry.version,
        installed: entry.installed,
        filtered
      }
    })
  )

  const mcps: PiEffectiveMcpItem[] = []
  if (mcpSnap) {
    const activeList = cwd && mcpSnap.project ? mcpSnap.projectServices : mcpSnap.global
    for (const svc of activeList) {
      if (svc.special) continue
      mcps.push({
        name: svc.name,
        scope: svc.scope,
        transport: svc.transport,
        enabled: svc.enabled,
        exposure: svc.exposure ?? 'codemode',
        toolExposureCount: svc.toolExposureCount ?? 0,
        overridden: svc.overridden,
        hasOAuth: Boolean(svc.hasOAuth),
        hasHeaders: Boolean(svc.hasHeaders)
      })
    }
  }

  const nativeFiles: PiNativeFileEntry[] = [
    { id: 'global-settings', label: 'settings.json', path: join(agentDir, 'settings.json'), scope: 'global', exists: existsSync(join(agentDir, 'settings.json')) },
    { id: 'global-mcp', label: 'mcp.json', path: join(agentDir, 'mcp.json'), scope: 'global', exists: existsSync(join(agentDir, 'mcp.json')) },
    { id: 'global-models', label: 'models.json', path: join(agentDir, 'models.json'), scope: 'global', exists: existsSync(join(agentDir, 'models.json')) },
    { id: 'global-agents', label: 'AGENTS.md', path: join(agentDir, 'AGENTS.md'), scope: 'global', exists: existsSync(join(agentDir, 'AGENTS.md')) },
    { id: 'global-append', label: 'APPEND_SYSTEM.md', path: join(agentDir, 'APPEND_SYSTEM.md'), scope: 'global', exists: existsSync(join(agentDir, 'APPEND_SYSTEM.md')) }
  ]
  if (cwd) {
    const root = resolve(cwd)
    nativeFiles.push(
      { id: 'project-settings', label: '.pi/settings.json', path: join(root, '.pi', 'settings.json'), scope: 'project', exists: existsSync(join(root, '.pi', 'settings.json')) },
      { id: 'project-mcp', label: '.pi/mcp.json', path: join(root, '.pi', 'mcp.json'), scope: 'project', exists: existsSync(join(root, '.pi', 'mcp.json')) },
      { id: 'project-agents', label: 'AGENTS.md', path: join(root, 'AGENTS.md'), scope: 'project', exists: existsSync(join(root, 'AGENTS.md')) }
    )
  }

  const userCount = userYanSkills + piGlobalSkills
  const projectCount = projectPiSkills + projectAgentsSkills

  return {
    ok: true,
    agentDir,
    cwd,
    projectTrusted: deps.projectTrusted,
    instructions,
    localExtensions,
    bundledExtensions: [...INKSTONE_BUNDLED_EXTENSIONS],
    packages,
    mcps,
    skillCounts: {
      user: userCount,
      project: projectCount,
      session: sessionSkills,
      total: userCount + projectCount + sessionSkills
    },
    promptTemplateCount,
    skippedExtensions: deps.skippedExtensions ? deps.skippedExtensions() : [],
    nativeFiles
  }
}
