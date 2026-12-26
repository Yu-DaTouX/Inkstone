import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { shell } from 'electron'
import type { IpcRegistrar } from './registrar'
import type { AgentController } from '../agent'
import type { RunnerRegistry } from '../runners'
import type { AppSettings } from '../../shared/ipc'
import { PI_AGENT_DIR, YAN_DIR } from '../paths'
import { listMcpServiceSettings } from '../mcp/service-settings'
import { createMcpSettingsHost } from '../mcp/settings-host'
import { listSessionSkills } from '../capabilities/acquired-skills'
import { pick } from '../../shared/ui-lang'
import type {
  PiAgentProfile,
  PiCreateLocalAssetRequest,
  PiInstructionSlotId,
  PiProjectSettingsOverride,
  PiSaveCustomProviderRequest,
  PiSavePackageComponentsRequest
} from '../../shared/pi-custom'
import { buildEffectiveStackSnapshot } from '../pi-custom/effective-stack'
import { readInstructionLayer, saveInstructionLayer } from '../pi-custom/instructions'
import { listPiPackageComponents, savePiPackageComponents } from '../pi-custom/package-components'
import { createLocalExtension, createLocalSkill, toggleLocalExtension } from '../pi-custom/local-assets'
import { readProjectPiSettings, saveProjectPiSettings, saveProjectPiSettingsRaw } from '../pi-custom/project-settings'
import { readPiModelsJson, removePiCustomProvider, savePiCustomProvider } from '../pi-custom/models-json'
import { applyPiProfile, deletePiProfile, listPiProfiles, savePiProfile } from '../pi-custom/profiles'

export interface PiCustomIpcDeps {
  currentAgent(): AgentController | undefined
  registry(): RunnerRegistry | null
  settings(): Promise<AppSettings>
  isProjectTrusted(cwd: string): Promise<boolean>
}

function isWithinAllowedRoots(target: string, roots: readonly string[]): boolean {
  const normTarget = resolve(target).toLowerCase()
  const sep = process.platform === 'win32' ? '\\' : '/'
  return roots.some((root) => {
    const normRoot = resolve(root).toLowerCase()
    return normTarget === normRoot || normTarget.startsWith(`${normRoot}${sep}`)
  })
}

export function registerPiCustomIpc(ipc: IpcRegistrar, deps: PiCustomIpcDeps): void {
  const { handle } = ipc
  const { currentAgent, registry, settings, isProjectTrusted } = deps

  const activeCwd = (passed?: string): string => {
    const clean = typeof passed === 'string' ? passed.trim() : ''
    if (clean) return clean
    return registry()?.activeRunner()?.cwd ?? currentAgent()?.getState()?.cwd ?? ''
  }

  handle('yan:piCustom:stack', async (cwd?: string) => {
    const effectiveCwd = activeCwd(cwd)
    const trusted = effectiveCwd ? await isProjectTrusted(effectiveCwd).catch(() => false) : false
    const agent = currentAgent()
    return buildEffectiveStackSnapshot({
      cwd: effectiveCwd,
      projectTrusted: trusted,
      mcpSnapshot: async () => {
        const host = await createMcpSettingsHost(
          { registry, settings, isProjectTrusted },
          () => ({ agent: currentAgent(), runner: registry()?.activeRunner() ?? null })
        )
        return listMcpServiceSettings(host)
      },
      skippedExtensions: () => {
        const skip = agent?.extensionSkip()
        if (!skip) return []
        return skip.extensions.map((ext) => ({
          path: ext.path || ext.name,
          reason: ext.reason || (ext.conflict ? 'Extension conflict' : 'Skipped on startup')
        }))
      },
      sessionSkillCount: async () => {
        const sessionId = agent?.getState()?.sessionId
        if (!sessionId) return 0
        return (await listSessionSkills(YAN_DIR, sessionId).catch(() => [])).length
      }
    })
  })

  handle('yan:piCustom:readInstruction', async (id: PiInstructionSlotId, cwd?: string) =>
    readInstructionLayer(id, activeCwd(cwd))
  )

  handle('yan:piCustom:saveInstruction', async (id: PiInstructionSlotId, content: string, expectedOriginal: string | null, cwd?: string) =>
    saveInstructionLayer(id, String(content ?? ''), expectedOriginal ?? null, activeCwd(cwd))
  )

  handle('yan:piCustom:packageComponents', async (source: string, scope: 'user' | 'project', cwd?: string) =>
    listPiPackageComponents(String(source ?? ''), scope === 'project' ? 'project' : 'user', activeCwd(cwd))
  )

  handle('yan:piCustom:savePackageComponents', async (request: PiSavePackageComponentsRequest) =>
    savePiPackageComponents({ ...request, cwd: activeCwd(request?.cwd) })
  )

  handle('yan:piCustom:toggleLocalExtension', async (path: string, enable: boolean, cwd?: string) =>
    toggleLocalExtension(String(path ?? ''), enable === true, activeCwd(cwd))
  )

  handle('yan:piCustom:createLocalExtension', async (request: PiCreateLocalAssetRequest) =>
    createLocalExtension({ ...request, cwd: activeCwd(request?.cwd) })
  )

  handle('yan:piCustom:createLocalSkill', async (request: PiCreateLocalAssetRequest) =>
    createLocalSkill({ ...request, cwd: activeCwd(request?.cwd) })
  )

  handle('yan:piCustom:openPath', async (targetPath: string, cwd?: string) => {
    const raw = String(targetPath ?? '').trim()
    if (!raw) return { ok: false, error: pick('路径为空', 'Path is empty') }
    const effectiveCwd = activeCwd(cwd)
    const roots = [PI_AGENT_DIR, ...(effectiveCwd ? [effectiveCwd] : [])]
    if (!isWithinAllowedRoots(raw, roots)) {
      return { ok: false, error: pick('只能打开 pi 原生目录或当前项目内的文件', 'Can only open files inside pi-agent dir or the active project') }
    }
    const target = existsSync(raw) ? raw : dirname(raw)
    if (!existsSync(target)) return { ok: false, error: pick('目标文件或目录尚不存在', 'File or folder does not exist yet') }
    const err = await shell.openPath(target)
    return err ? { ok: false, error: err } : { ok: true, path: target }
  })

  handle('yan:piCustom:reloadSession', async () => {
    const agent = currentAgent()
    if (!agent) return { ok: false, error: pick('当前没有活跃会话可重载', 'No active session to reload') }
    try {
      await agent.nativeReload()
      await agent.listCommands()
      return { ok: true, message: pick('已热重载当前会话的 pi 原生配置与指令。', 'Hot-reloaded pi-native config and instructions for this session.') }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // ── P3: 项目级 .pi/settings.json 覆写 ──
  handle('yan:piCustom:readProjectSettings', async (cwd?: string) =>
    readProjectPiSettings(activeCwd(cwd))
  )
  handle('yan:piCustom:saveProjectSettings', async (cwd: string, override: PiProjectSettingsOverride) =>
    saveProjectPiSettings(activeCwd(cwd), override ?? {})
  )
  handle('yan:piCustom:saveProjectSettingsRaw', async (cwd: string, rawJson: string) =>
    saveProjectPiSettingsRaw(activeCwd(cwd), String(rawJson ?? ''))
  )

  // ── P3: pi 原生 models.json 高级编辑 ──
  handle('yan:piCustom:readModelsJson', async () => readPiModelsJson())
  handle('yan:piCustom:saveCustomProvider', async (request: PiSaveCustomProviderRequest) =>
    savePiCustomProvider(request)
  )
  handle('yan:piCustom:removeCustomProvider', async (id: string) =>
    removePiCustomProvider(String(id ?? ''))
  )

  // ── P3: 身份与工作流预设（落盘标准 pi 原生文件） ──
  handle('yan:piCustom:listProfiles', async () => listPiProfiles())
  handle('yan:piCustom:saveProfile', async (profile: Omit<PiAgentProfile, 'builtin'>) =>
    savePiProfile(profile)
  )
  handle('yan:piCustom:deleteProfile', async (id: string) => deletePiProfile(String(id ?? '')))
  handle('yan:piCustom:applyProfile', async (id: string, scope: 'global' | 'project', cwd?: string) =>
    applyPiProfile(String(id ?? ''), scope === 'project' ? 'project' : 'global', activeCwd(cwd))
  )
}
