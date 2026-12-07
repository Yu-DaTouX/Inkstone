import { existsSync, realpathSync } from 'node:fs'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileUrl } from '../shared/file-url'

export interface RebasePrefixPair {
  from: string
  to: string
}

export interface RebaseDataRootInput {
  oldRoots: {
    sessions?: string[]
    yan?: string[]
    piAgent?: string[]
  }
  newRoots: {
    sessions: string
    yan: string
    piAgent: string
  }
  cleanMachinePaths?: boolean
}

function slash(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

function isWindowsPathOrUrl(value: string): boolean {
  return /^(?:[a-z]:\/|\/\/|file:\/\/\/[a-z]:\/)/i.test(value)
}

function normalizeMatchKey(value: string): string {
  const normalized = slash(value)
  return isWindowsPathOrUrl(normalized) ? normalized.toLowerCase() : normalized
}

function collectRealVariants(paths: readonly string[] | undefined): string[] {
  const out = new Set<string>()
  for (const raw of paths ?? []) {
    const trimmed = raw?.trim()
    if (!trimmed) continue
    out.add(resolve(trimmed))
    try {
      if (existsSync(trimmed)) out.add(realpathSync.native(trimmed))
    } catch {
    }
  }
  return [...out]
}

export function buildRebasePairs(input: RebaseDataRootInput): RebasePrefixPair[] {
  const rawPairs: RebasePrefixPair[] = []
  const addGroup = (fromList: readonly string[] | undefined, target: string): void => {
    const targetAbs = resolve(target)
    const targetUrl = fileUrl(targetAbs)
    for (const source of collectRealVariants(fromList)) {
      if (normalizeMatchKey(source) === normalizeMatchKey(targetAbs)) continue
      rawPairs.push({ from: source, to: targetAbs })
      rawPairs.push({ from: fileUrl(source), to: targetUrl })
    }
  }
  // Longer/more specific prefixes first (sessions & yan before piAgent)
  addGroup(input.oldRoots.sessions, input.newRoots.sessions)
  addGroup(input.oldRoots.yan, input.newRoots.yan)
  addGroup(input.oldRoots.piAgent, input.newRoots.piAgent)

  const dedup = new Map<string, RebasePrefixPair>()
  for (const pair of rawPairs) {
    const key = normalizeMatchKey(pair.from)
    if (!key || dedup.has(key)) continue
    dedup.set(key, pair)
  }
  return [...dedup.values()].sort((a, b) => normalizeMatchKey(b.from).length - normalizeMatchKey(a.from).length)
}

export function rebaseString(value: string, pairs: readonly RebasePrefixPair[]): string {
  if (!value || !pairs.length) return value
  const normalized = slash(value)
  const key = normalizeMatchKey(normalized)
  for (const pair of pairs) {
    const fromNorm = slash(pair.from)
    const fromKey = normalizeMatchKey(fromNorm)
    if (key === fromKey) return pair.to
    if (key.startsWith(`${fromKey}/`)) {
      const rest = normalized.slice(fromNorm.length + 1)
      if (pair.to.startsWith('file://')) return `${slash(pair.to)}/${rest}`
      const useBackslash = pair.to.includes('\\') || value.includes('\\')
      return useBackslash ? join(pair.to, ...rest.split('/')) : `${slash(pair.to)}/${rest}`
    }
  }
  return value
}

export function rebaseValue(value: unknown, pairs: readonly RebasePrefixPair[]): unknown {
  if (typeof value === 'string') return rebaseString(value, pairs)
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const updated = rebaseValue(item, pairs)
      if (updated !== item) changed = true
      return updated
    })
    return changed ? next : value
  }
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    let changed = false
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(source)) {
      const nk = rebaseString(k, pairs)
      const nv = rebaseValue(v, pairs)
      if (nk !== k || nv !== v) changed = true
      next[nk] = nv
    }
    return changed ? next : value
  }
  return value
}

function sanitizeCrossMachineDesktop(doc: Record<string, unknown>, newYanDir: string): Record<string, unknown> {
  const next: Record<string, unknown> = { ...doc }
  next.cwd = newYanDir
  next.recentCwds = []
  next.projects = []
  next.projectNames = {}
  next.guardAllowRoots = []
  delete next.cloneDir
  delete next.piBin
  if (next.voiceInput && typeof next.voiceInput === 'object' && !Array.isArray(next.voiceInput)) {
    const voice = { ...(next.voiceInput as Record<string, unknown>) }
    delete voice.binaryPath
    if (voice.model && typeof voice.model === 'object' && !Array.isArray(voice.model)) {
      const model = { ...(voice.model as Record<string, unknown>) }
      delete model.path
      voice.model = model
    }
    next.voiceInput = voice
  }
  return next
}

async function rewriteJsonFile(
  file: string,
  pairs: readonly RebasePrefixPair[],
  transform?: (doc: Record<string, unknown>) => Record<string, unknown>
): Promise<boolean> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return false
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return false
  }
  let updated = rebaseValue(parsed, pairs)
  if (transform && updated && typeof updated === 'object' && !Array.isArray(updated)) {
    updated = transform(updated as Record<string, unknown>)
  }
  const serialized = `${JSON.stringify(updated, null, 2)}\n`
  if (serialized === raw || JSON.stringify(updated) === JSON.stringify(parsed)) return false
  await writeFile(file, serialized, 'utf8')
  return true
}

function rebaseNeedles(pairs: readonly RebasePrefixPair[]): string[] {
  const out = new Set<string>()
  for (const pair of pairs) {
    const parts = slash(pair.from).split('/').filter(Boolean)
    const leaf = parts.at(-1)?.toLowerCase()
    if (leaf && leaf.length >= 2) out.add(leaf)
  }
  return [...out]
}

async function rewriteJsonlFile(file: string, pairs: readonly RebasePrefixPair[], needles: readonly string[]): Promise<boolean> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return false
  }
  if (needles.length) {
    const lowerAll = raw.toLowerCase()
    if (!needles.some((needle) => lowerAll.includes(needle))) return false
  }
  const lines = raw.split(/\r?\n/)
  let changed = false
  const out = lines.map((line) => {
    if (!line.trim()) return line
    if (needles.length) {
      const lower = line.toLowerCase()
      if (!needles.some((needle) => lower.includes(needle))) return line
    }
    try {
      const parsed = JSON.parse(line) as unknown
      const updated = rebaseValue(parsed, pairs)
      if (updated === parsed) return line
      changed = true
      return JSON.stringify(updated)
    } catch {
      return line
    }
  })
  if (!changed) return false
  await writeFile(file, out.join('\n'), 'utf8')
  return true
}

async function walkFiles(dir: string, predicate: (file: string) => boolean, out: string[] = []): Promise<string[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await walkFiles(full, predicate, out)
    else if (entry.isFile() && predicate(full)) out.push(full)
  }
  return out
}

export async function rebaseDataRoot(input: RebaseDataRootInput): Promise<{ updatedFiles: number }> {
  const pairs = buildRebasePairs(input)
  let updatedFiles = 0

  const desktopFile = join(input.newRoots.yan, 'desktop.json')
  if (pairs.length || input.cleanMachinePaths) {
    if (
      await rewriteJsonFile(
        desktopFile,
        pairs,
        input.cleanMachinePaths ? (doc) => sanitizeCrossMachineDesktop(doc, input.newRoots.yan) : undefined
      )
    ) {
      updatedFiles++
    }
  }

  if (!pairs.length) return { updatedFiles }

  const jsonTargets = [
    join(input.newRoots.yan, 'session-chains.json'),
    join(input.newRoots.yan, 'session-layout.json'),
    join(input.newRoots.yan, 'mcp-servers.json'),
    join(input.newRoots.piAgent, 'mcp.json'),
    join(input.newRoots.piAgent, 'settings.json')
  ]
  for (const file of jsonTargets) {
    if (await rewriteJsonFile(file, pairs)) updatedFiles++
  }

  for (const file of await walkFiles(join(input.newRoots.yan, 'interaction-state'), (p) => p.endsWith('.json'))) {
    if (await rewriteJsonFile(file, pairs)) updatedFiles++
  }

  for (const file of await walkFiles(join(input.newRoots.yan, 'artifacts'), (p) => p.endsWith('manifest.json'))) {
    if (await rewriteJsonFile(file, pairs)) updatedFiles++
  }

  const needles = rebaseNeedles(pairs)
  for (const file of await walkFiles(input.newRoots.sessions, (p) => p.endsWith('.jsonl'))) {
    const info = await stat(file).catch(() => null)
    if (!info || info.size > 256 * 1024 * 1024) continue
    if (await rewriteJsonlFile(file, pairs, needles)) updatedFiles++
  }

  // Ensure parent dir references for windows-mcp toml files remain valid if desktop was moved
  const mcpDir = dirname(join(input.newRoots.yan, 'mcp-servers.json'))
  if (isAbsolute(mcpDir)) {
    // Already rebased via pairs above
  }

  return { updatedFiles }
}
