export interface MarketPackage {
  name: string
  version: string
  description: string
  source: string
  publisher: string
  npmUrl: string
  homepage?: string
  keywords?: string[]
  /** 近 30 天 npm 下载量 */
  downloads?: number
}
export interface MarketSearchResult {
  ok: boolean
  entries: MarketPackage[]
  total: number
  error?: string
}
export interface CodegraphStatus {
  cliInstalled: boolean
  configured: boolean
  cwd?: string
  indexed?: boolean
}
export interface MinecraftPluginStatus {
  installed: boolean
  configured: boolean
  registered?: boolean
  conflict: boolean
  skill: boolean
  split?: boolean
  devEnabled?: boolean
  devConflict?: boolean
  pluginDir: string
  installedVersion?: string
  latestVersion?: string
  releaseKey?: string
  updateAvailable?: boolean
}
export interface MinecraftPluginResult {
  ok: boolean
  path?: string
  error?: string
  status?: MinecraftPluginStatus
}
export interface PluginExportResult {
  ok: boolean
  cancelled?: boolean
  path?: string
  error?: string
  existed?: boolean
}
