import type { PiMcpExposure, PiMcpProjectOverride, PiMcpServerConfig } from './mcp-native'

export type McpSettingsScope = 'global' | 'project'
export type McpSettingsBackend = 'native' | 'host'

export interface McpSettingsService {
  key: string
  name: string
  title: string
  backend: McpSettingsBackend
  owner: 'pi' | 'inkstone'
  scope: McpSettingsScope
  enabled: boolean
  inherited: boolean
  overridden: boolean
  transport: 'stdio' | 'http'
  source: string
  connection: string
  special?: boolean
  conflict?: boolean
  pluginManaged?: boolean
  /** 仅 native 服务提供：完整 pi 原生配置，用于直接编辑与 JSON 双视图 */
  config?: PiMcpServerConfig
  /** 仅项目作用域继承全局服务且存在覆写时提供 */
  projectOverride?: PiMcpProjectOverride
  exposure?: PiMcpExposure
  toolExposureCount?: number
  hasOAuth?: boolean
  hasHeaders?: boolean
}

export interface McpSettingsSnapshot {
  context: string
  revision: string
  project: { id: string; name: string; cwd: string } | null
  projectTrusted: boolean
  global: McpSettingsService[]
  projectServices: McpSettingsService[]
  errors: string[]
  busy: boolean
  nativeConfigChanged: boolean | null
}

export type McpSettingsMutation = {
  context: string
  revision: string
  scope: McpSettingsScope
} & (
  | { action: 'add'; name: string; config: PiMcpServerConfig }
  | { action: 'update'; key: string; config: PiMcpServerConfig }
  | { action: 'override'; key: string; patch: PiMcpProjectOverride }
  | { action: 'enable' | 'disable' | 'inherit' | 'remove' | 'move'; key: string }
)

export interface McpSettingsResult {
  ok: boolean
  error?: string
  takesEffect?: 'new-session' | 'next-call'
  warning?: string
}
