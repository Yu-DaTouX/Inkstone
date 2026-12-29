import { net } from 'electron'
import type { IpcRegistrar } from './registrar'
import type { AgentController } from '../agent'
import type { RunnerRegistry } from '../runners'
import type { AppSettings } from '../../shared/ipc'
import type {
  MarketAdaptPiRequest,
  MarketArchiveSpec,
  MarketInstallMcpRequest,
  MarketInstallSkillRequest,
  MarketSearchRequest
} from '../../shared/market'
import { createMcpSettingsHost, type McpSettingsTarget } from '../mcp/settings-host'
import { changeMcpServiceSettings, listMcpServiceSettings } from '../mcp/service-settings'
import { minecraftPluginStatus, type MinecraftPluginPaths } from '../minecraft-plugin'
import { ensureNodeLauncher, nodeLauncherPath } from '../yan-cli'
import { PI_AGENT_DIR, YAN_DIR } from '../paths'
import { join } from 'node:path'
import {
  adaptPiPackageSetting,
  getMarketOverview,
  inspectPiPackageBySource,
  installMarketArchive,
  installMarketGithubSkill,
  installMarketMcp,
  removeMarketArchive,
  searchMarket,
  updateMarketSources,
  type MarketServiceDeps
} from '../market/market-service'

export interface MarketIpcDeps {
  currentAgent(): AgentController | undefined
  registry(): RunnerRegistry | null
  settings(): Promise<AppSettings>
  isProjectTrusted(cwd: string): Promise<boolean>
  bundledStatus(id: string): Promise<{ ok: boolean; installed?: boolean; error?: string }>
}

function minecraftPaths(): MinecraftPluginPaths {
  const binDir = join(YAN_DIR, 'bin')
  return {
    pluginDir: join(YAN_DIR, 'plugins', 'inkstone-minecraft'),
    skillsDir: join(YAN_DIR, 'skills'),
    agentDir: PI_AGENT_DIR,
    runtime: nodeLauncherPath(binDir),
    tempDir: join(YAN_DIR, 'tmp'),
    prepareRuntime: () => void ensureNodeLauncher({ execPath: process.execPath, binDir })
  }
}

export function registerMarketIpc(ipc: IpcRegistrar, deps: MarketIpcDeps): void {
  const activeTarget = (): McpSettingsTarget => ({ agent: deps.currentAgent(), runner: deps.registry()?.activeRunner() ?? null })
  const mcpHost = () => createMcpSettingsHost({
    registry: deps.registry,
    settings: deps.settings,
    isProjectTrusted: deps.isProjectTrusted
  }, activeTarget)

  const serviceDeps: MarketServiceDeps = {
    fetch: (input, init) => net.fetch(input as Parameters<typeof net.fetch>[0], init as Parameters<typeof net.fetch>[1]),
    bundledStatus: deps.bundledStatus,
    minecraftStatus: () => minecraftPluginStatus(minecraftPaths()).catch(() => null),
    mcpSnapshot: async () => listMcpServiceSettings(await mcpHost()),
    mcpChange: async (mutation) => changeMcpServiceSettings(await mcpHost(), mutation),
    reloadMcp: async () => { await deps.registry()?.reloadMcpServers() }
  }

  ipc.handle('yan:market:overview', async (cwd: unknown, refresh: unknown) =>
    getMarketOverview(serviceDeps, { cwd: typeof cwd === 'string' ? cwd : '', refresh: refresh === true })
  )
  ipc.handle('yan:market:search', async (request: unknown) => {
    const input = (request && typeof request === 'object' ? request : {}) as Partial<MarketSearchRequest>
    return searchMarket(serviceDeps, {
      query: typeof input.query === 'string' ? input.query : '',
      cwd: typeof input.cwd === 'string' ? input.cwd : '',
      ...(Array.isArray(input.kinds) ? { kinds: input.kinds } : {}),
      ...(Array.isArray(input.origins) ? { origins: input.origins } : {}),
      ...(input.hideTuiOnly === true ? { hideTuiOnly: true } : {}),
      ...(typeof input.offset === 'number' && Number.isFinite(input.offset) ? { offset: Math.max(0, Math.floor(input.offset)) } : {}),
      ...(input.sort === 'downloads' ? { sort: 'downloads' as const } : {})
    })
  })
  ipc.handle('yan:market:inspectPi', async (source: unknown, cwd: unknown) =>
    inspectPiPackageBySource(typeof source === 'string' ? source : '', typeof cwd === 'string' ? cwd : '')
  )
  ipc.handle('yan:market:adaptPi', async (request: unknown) => {
    const input = (request && typeof request === 'object' ? request : {}) as MarketAdaptPiRequest
    return adaptPiPackageSetting(input)
  })
  ipc.handle('yan:market:installSkill', async (request: unknown) => {
    const input = (request && typeof request === 'object' ? request : {}) as MarketInstallSkillRequest
    return installMarketGithubSkill(serviceDeps, input)
  })
  ipc.handle('yan:market:installMcp', async (request: unknown) => {
    const input = (request && typeof request === 'object' ? request : {}) as MarketInstallMcpRequest
    return installMarketMcp(serviceDeps, input)
  })
  ipc.handle('yan:market:installArchive', async (spec: unknown, enabledFeatures: unknown) => {
    const input = (spec && typeof spec === 'object' ? spec : {}) as MarketArchiveSpec
    const features = Array.isArray(enabledFeatures) ? enabledFeatures.filter((v): v is string => typeof v === 'string') : undefined
    return installMarketArchive(serviceDeps, input, features)
  })
  ipc.handle('yan:market:removeArchive', async (spec: unknown) => {
    const input = (spec && typeof spec === 'object' ? spec : {}) as MarketArchiveSpec
    return removeMarketArchive(serviceDeps, input)
  })
  ipc.handle('yan:market:saveSources', async (config: unknown) => updateMarketSources(config))
}
