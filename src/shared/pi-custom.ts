import type { PiAdaptFilter } from './pi-package-compat'

export type PiInstructionSlotId =
  | 'global-system'
  | 'global-append'
  | 'global-agents'
  | 'project-system'
  | 'project-append'
  | 'project-agents'

export interface PiInstructionLayerView {
  id: PiInstructionSlotId
  scope: 'global' | 'project'
  kind: 'system' | 'append' | 'agents'
  fileName: string
  path: string
  exists: boolean
  sizeBytes: number
  preview: string
  /** 覆写系统提示词的风险提示位 */
  overridesBase?: boolean
}

export interface PiPackageComponentItem {
  category: 'extensions' | 'skills' | 'prompts' | 'themes'
  path: string
  name: string
  enabled: boolean
}

export interface PiPackageComponentsView {
  ok: boolean
  source: string
  scope: 'user' | 'project'
  settingsPath: string
  packageDir: string | null
  filtered: boolean
  items: PiPackageComponentItem[]
  error?: string
}

export interface PiLocalExtensionView {
  id: string
  name: string
  scope: 'global' | 'project'
  path: string
  enabled: boolean
  sizeBytes: number
}

export interface PiBundledExtensionView {
  name: string
  category: 'guard' | 'behavior' | 'provider'
  protected: boolean
}

export interface PiEffectiveMcpItem {
  name: string
  scope: 'global' | 'project'
  transport: 'stdio' | 'http'
  enabled: boolean
  exposure: string
  toolExposureCount: number
  overridden: boolean
  hasOAuth: boolean
  hasHeaders: boolean
}

export interface PiNativeFileEntry {
  id: string
  label: string
  path: string
  scope: 'global' | 'project'
  exists: boolean
}

export interface PiEffectiveStackSnapshot {
  ok: boolean
  agentDir: string
  cwd: string
  projectTrusted: boolean
  instructions: PiInstructionLayerView[]
  localExtensions: PiLocalExtensionView[]
  bundledExtensions: PiBundledExtensionView[]
  packages: Array<{
    source: string
    scope: 'user' | 'project'
    name: string
    version: string | null
    installed: boolean
    filtered: boolean
  }>
  mcps: PiEffectiveMcpItem[]
  skillCounts: { user: number; project: number; session: number; total: number }
  promptTemplateCount: number
  skippedExtensions: Array<{ path: string; reason: string }>
  nativeFiles: PiNativeFileEntry[]
  error?: string
}

export interface PiCustomActionResult {
  ok: boolean
  path?: string
  message?: string
  error?: string
}

export interface PiSavePackageComponentsRequest {
  source: string
  scope: 'user' | 'project'
  cwd?: string
  filter: PiAdaptFilter
  /** 当全部启用时恢复为简写字符串形式 */
  collapseToString?: boolean
}

export interface PiCreateLocalAssetRequest {
  scope: 'global' | 'project'
  cwd?: string
  name: string
  description?: string
}

// ── P3: 项目级 .pi/settings.json 覆写 ────────────────────────────────────────
export interface PiProjectSettingsOverride {
  defaultProvider?: string
  defaultModel?: string
  defaultThinkingLevel?: string
  steeringMode?: 'one-at-a-time' | 'all'
  followUpMode?: 'one-at-a-time' | 'all'
  compactionEnabled?: boolean
  retryEnabled?: boolean
  retryMaxRetries?: number
}

export interface PiProjectSettingsView {
  ok: boolean
  cwd: string
  path: string
  exists: boolean
  override: PiProjectSettingsOverride
  rawJson: string
  error?: string
}

// ── P3: pi 原生 models.json 高级编辑 ──────────────────────────────────────────
export interface PiCustomModelCompat {
  supportsDeveloperRole?: boolean
  supportsStore?: boolean
  supportsReasoningEffort?: boolean
  supportsOpenAIGrammarTools?: boolean
  sendSessionAffinityHeaders?: boolean
}

export interface PiCustomModelEntry {
  id: string
  name?: string
  reasoning?: boolean
  input?: Array<'text' | 'image'>
  contextWindow?: number
  maxTokens?: number
  compat?: PiCustomModelCompat
}

export interface PiCustomProviderEntry {
  id: string
  baseUrl: string
  api?: string
  /** 非明文引用（${ENV} 或 !command）直接回传；明文 Key 仅用 hasLiteralKey 标记不回传明文 */
  apiKeyRef?: string
  hasLiteralKey?: boolean
  headers?: Record<string, string>
  models: PiCustomModelEntry[]
}

export interface PiModelsJsonView {
  ok: boolean
  path: string
  exists: boolean
  providers: PiCustomProviderEntry[]
  error?: string
}

export interface PiSaveCustomProviderRequest {
  id: string
  baseUrl: string
  api?: string
  /** 留空且 keepExistingKey=true 时保留原有 apiKey；支持 ${ENV} / !command */
  apiKey?: string
  keepExistingKey?: boolean
  headers?: Record<string, string>
  models: PiCustomModelEntry[]
}

// ── P3: 身份与工作流预设（全部落盘为标准 pi 原生文件） ─────────────────────────
export interface PiAgentProfile {
  id: string
  name: string
  description: string
  builtin?: boolean
  defaultProvider?: string
  defaultModel?: string
  defaultThinkingLevel?: string
  appendSystem?: string
}

export interface PiProfilesView {
  ok: boolean
  profiles: PiAgentProfile[]
  error?: string
}

