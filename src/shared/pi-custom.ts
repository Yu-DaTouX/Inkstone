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
  /** pi 新会话是否会读取这一份；未信任项目的 .pi 文件、被项目版取代的全局文件为 false */
  effective: boolean
}

/** 项目上级目录里、pi 会一并读取的 AGENTS.md / CLAUDE.md，只读展示 */
export interface PiInheritedInstructionView {
  path: string
  sizeBytes: number
  preview: string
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
  toggleable: boolean
}

export interface PiEffectiveStackSnapshot {
  ok: boolean
  agentDir: string
  cwd: string
  projectTrusted: boolean
  instructions: PiInstructionLayerView[]
  inheritedInstructions: PiInheritedInstructionView[]
  localExtensions: PiLocalExtensionView[]
  skippedExtensions: Array<{ path: string; reason: string }>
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
  /** 已掩码的敏感请求头名称（不回传明文） */
  maskedHeaders?: string[]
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
  /** 未改动且希望保留原值的既有敏感请求头名称 */
  keepExistingHeaders?: string[]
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
  active: { global?: { id: string; name: string }; project?: { id: string; name: string } }
  error?: string
}

