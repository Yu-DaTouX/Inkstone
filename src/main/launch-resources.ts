import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const YAN_THIN_EXTENSION_FILES = {
  codemodeExtension: 'codemode-policy.js',
  questionExtension: 'question.js',
  promptSuggestionExtension: 'prompt-suggestion.js',
  shellFallbackExtension: 'shell-fallback.js',
  responseDetailExtension: 'response-detail.js',
  preambleExtension: 'preamble.js',
  languageExtension: 'language.js',
  userAddressExtension: 'user-address.js',
  ultracodeExtension: 'ultracode.js',
  turnModelSwitchExtension: 'turn-model-switch.js',
  capabilityGuideExtension: 'capability-guide.js',
  phoneToolsExtension: 'phone-tools.js',
  computerToolsExtension: 'computer-tools.js',
  autoCompactExtension: 'auto-compact.js',
  contextCompactExtension: 'context-compact.js',
  contextUsageExtension: 'context-usage.js',
  imageLabelsExtension: 'image-labels.js',
  nativeSessionExtension: 'native-session-bridge.js',
  hostToolTokenExtension: 'host-tool-token.js',
  repeatGuardExtension: 'repeat-guard.js',
  dangerGuardExtension: 'danger-guard.js'
} as const

export const PROVIDER_EXTENSION_FILES = ['commandcode.js', 'provider-diagnostics.js', 'anthropic-progress-updates.js', 'cache-retention.js', 'parallel-tool-calls.js', 'native-web-search.js', 'fast-mode.js'] as const
export const MODEL_CALL_PROVIDER_FILES = ['commandcode.js'] as const

export interface LaunchResourcesOptions {
  appDir: string
  resourcesPath?: string | undefined
  cwd?: string | (() => string) | undefined
  pluginExtensionPaths: () => string[]
  pluginSkillPaths: (extensionPaths: string[]) => string[]
  isAgentContextExtension: (path: string) => boolean
  now?: (() => number) | undefined
}

export interface LaunchResourcesHost {
  bundledSkillPaths(): string[]
  yanThinResourcePath(file: string): string | undefined
  yanThinExtensions(): { -readonly [K in keyof typeof YAN_THIN_EXTENSION_FILES]: string | undefined }
  launchResources(): { providers: string[]; skills: string[]; signature: string }
  providerExtensionPaths(): string[]
  yanThinExtensionPaths(): string[]
  invalidate(): void
}

export function createLaunchResources(options: LaunchResourcesOptions): LaunchResourcesHost {
  const appDir = options.appDir
  const resourcesPath = options.resourcesPath
  const cwdSource = options.cwd ?? process.cwd()
  const cwdNow = typeof cwdSource === 'function' ? cwdSource : () => cwdSource
  const now = options.now ?? (() => Date.now())

  function bundledSkillPaths(): string[] {
    const roots = [
      resourcesPath ? join(resourcesPath, 'yan-skills') : '',
      join(appDir, '..', '..', 'resources', 'skills'),
      join(cwdNow(), 'resources', 'skills')
    ].filter(Boolean)
    const root = roots.find((dir) => existsSync(dir))
    if (!root) return []
    try {
      return readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(root, entry.name, 'SKILL.md'))
        .filter((file) => existsSync(file))
    } catch {
      return []
    }
  }

  const foundYanThinResources = new Map<string, string>()

  function yanThinResourcePath(file: string): string | undefined {
    const known = foundYanThinResources.get(file)
    if (known) return known
    const candidates = [
      resourcesPath ? join(resourcesPath, 'yan-thin', file) : '',
      join(appDir, '..', '..', 'resources', 'pi-extensions', file),
      join(cwdNow(), 'resources', 'pi-extensions', file)
    ].filter(Boolean)
    const found = candidates.find((p) => existsSync(p))
    if (found) foundYanThinResources.set(file, found)
    return found
  }

  function yanThinExtensions(): { -readonly [K in keyof typeof YAN_THIN_EXTENSION_FILES]: string | undefined } {
    const entries = Object.entries(YAN_THIN_EXTENSION_FILES).map(([key, file]) => [key, yanThinResourcePath(file)])
    return Object.fromEntries(entries) as { -readonly [K in keyof typeof YAN_THIN_EXTENSION_FILES]: string | undefined }
  }

  let launchResourceCache: { at: number; providers: string[]; skills: string[]; signature: string } | null = null

  function launchResources(): { providers: string[]; skills: string[]; signature: string } {
    if (launchResourceCache && now() - launchResourceCache.at < 2000) return launchResourceCache
    const pluginExtensions = options.pluginExtensionPaths()
    const providers = [...PROVIDER_EXTENSION_FILES.map(yanThinResourcePath).filter((p): p is string => !!p), ...pluginExtensions]
    const skills = [...bundledSkillPaths(), ...options.pluginSkillPaths(pluginExtensions)]
    const signature = JSON.stringify([...providers, ...skills].map((path) => {
      try { return `${path}@${statSync(path).mtimeMs}` } catch { return path }
    }))
    launchResourceCache = { at: now(), providers, skills, signature }
    return launchResourceCache
  }

  function providerExtensionPaths(): string[] {
    return launchResources().providers
  }

  function yanThinExtensionPaths(): string[] {
    return [...Object.values(yanThinExtensions()), ...providerExtensionPaths()]
      .filter((p): p is string => !!p && options.isAgentContextExtension(p))
  }

  function invalidate(): void {
    launchResourceCache = null
  }

  return { bundledSkillPaths, yanThinResourcePath, yanThinExtensions, launchResources, providerExtensionPaths, yanThinExtensionPaths, invalidate }
}
