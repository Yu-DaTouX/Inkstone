import { existsSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { cp, lstat, readdir } from 'node:fs/promises'
import { dirname, join, parse, resolve } from 'node:path'
import { pick } from '../shared/ui-lang'
import {
  DEFAULT_INKSTONE_ROOT,
  INKSTONE_ROOT,
  IS_PORTABLE,
  LEGACY_MIGRATION_MARKER,
  LEGACY_PI_AGENT_DIR,
  hasExplicitDataDirOverride,
  readDataRootPointer,
  resolveLegacyMigrationTarget,
  writeDataRootPointer,
  type LegacyMigrationPlan
} from './paths'
import { rebaseDataRoot } from './data-rebase'

export interface LegacyMigrationProgress {
  phase: 'scan' | 'copy' | 'verify' | 'cleanup'
  files: number
  bytes: number
  totalFiles: number
  totalBytes: number
}

export interface LegacyMigrationResult {
  ok: boolean
  mode: LegacyMigrationPlan['mode']
  choice: LegacyMigrationChoice
  from: string
  to: string
  yanMovedInPlace?: boolean
  error?: string
}

// move：原位置不再保留数据（适合不单独使用 pi CLI 的用户）；copy：pi 的文件复制一份，原位置继续给 pi CLI 用
export type LegacyMigrationChoice = 'move' | 'copy'

export interface LegacyMigrationEstimate {
  piBytes: number
  piFiles: number
  yanBytes: number
  yanFiles: number
  sameVolume: boolean
  freeBytes: number | null
  // 选「复制」时比「迁移」多占的空间
  copyExtraBytes: number
}

const SKIP_TOP_LEVEL = new Set(['.runtime-writer', '.runtime-writer-guard'])
// Only copy real pi-agent files/dirs so unrelated third-party folders sitting in ~/.pi/agent are never duplicated.
const PI_AGENT_MIGRATE_ENTRIES = new Set([
  'auth.json',
  'settings.json',
  'models.json',
  'mcp.json',
  'trust.json',
  'sessions',
  'extensions',
  'prompts',
  'skills',
  'bin',
  'npm'
])
const MIN_FREE_MARGIN_BYTES = 512 * 1024 ** 2
const COPY_YAN_HEADROOM_BYTES = 1024 ** 3

function sameVolume(a: string, b: string): boolean {
  const ra = parse(resolve(a)).root.toLowerCase()
  const rb = parse(resolve(b)).root.toLowerCase()
  return !!ra && ra === rb
}

function availableSpaceBytes(targetPath: string): number | null {
  let probe = resolve(targetPath)
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    if (parent === probe) break
    probe = parent
  }
  try {
    const info = statfsSync(probe)
    const avail = Number(info.bavail) * Number(info.bsize)
    return Number.isFinite(avail) && avail >= 0 ? avail : null
  } catch {
    return null
  }
}

export function pendingLegacyPiMigration(): LegacyMigrationPlan | null {
  if (IS_PORTABLE || hasExplicitDataDirOverride()) return null
  if (readDataRootPointer()) return null
  if (existsSync(join(INKSTONE_ROOT, LEGACY_MIGRATION_MARKER))) return null
  if (existsSync(join(INKSTONE_ROOT, 'yan', 'desktop.json'))) return null
  return resolveLegacyMigrationTarget(LEGACY_PI_AGENT_DIR, DEFAULT_INKSTONE_ROOT)
}

async function countFiles(dir: string, allowTopLevel?: ReadonlySet<string>): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  const walk = async (current: string, depth: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (depth === 0) {
        if (SKIP_TOP_LEVEL.has(entry.name)) continue
        if (allowTopLevel && !allowTopLevel.has(entry.name)) continue
      }
      const full = join(current, entry.name)
      try {
        const info = await lstat(full)
        if (info.isSymbolicLink()) continue
        if (info.isDirectory()) await walk(full, depth + 1)
        else if (info.isFile()) {
          files++
          bytes += info.size
        }
      } catch {
      }
    }
  }
  await walk(dir, 0)
  return { files, bytes }
}

async function copyTreeSafe(
  from: string,
  to: string,
  onFile: (size: number) => void,
  options: { skipNames?: ReadonlySet<string>; allowNames?: ReadonlySet<string> } = {}
): Promise<void> {
  mkdirSync(to, { recursive: true })
  const entries = await readdir(from, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (options.skipNames?.has(entry.name)) continue
    if (options.allowNames && !options.allowNames.has(entry.name)) continue
    const src = join(from, entry.name)
    const dst = join(to, entry.name)
    let info
    try {
      info = await lstat(src)
    } catch {
      continue
    }
    if (info.isSymbolicLink()) continue
    await cp(src, dst, {
      recursive: true,
      preserveTimestamps: true,
      force: true,
      filter: async (item) => {
        try {
          const itemInfo = await lstat(item)
          if (itemInfo.isSymbolicLink()) return false
          if (itemInfo.isFile()) onFile(itemInfo.size)
          return true
        } catch {
          return false
        }
      }
    })
  }
}

function hasRealYan(legacyYan: string): boolean {
  return existsSync(legacyYan) && !lstatSync(legacyYan).isSymbolicLink()
}

export async function estimateLegacyPiMigration(plan: LegacyMigrationPlan): Promise<LegacyMigrationEstimate> {
  const from = resolve(plan.legacySource)
  const to = resolve(plan.targetRoot)
  const legacyYan = join(from, 'yan')
  const pi = await countFiles(from, PI_AGENT_MIGRATE_ENTRIES)
  const yan = hasRealYan(legacyYan) ? await countFiles(legacyYan) : { files: 0, bytes: 0 }
  const freeBytes = availableSpaceBytes(to)
  const same = sameVolume(from, to)
  const yanInPlace = yan.files > 0 && same && freeBytes !== null && freeBytes < pi.bytes + yan.bytes + COPY_YAN_HEADROOM_BYTES
  return {
    piBytes: pi.bytes,
    piFiles: pi.files,
    yanBytes: yan.bytes,
    yanFiles: yan.files,
    sameVolume: same,
    freeBytes,
    copyExtraBytes: pi.bytes + (yanInPlace ? 0 : yan.bytes)
  }
}

export async function runLegacyPiMigration(
  plan: LegacyMigrationPlan,
  onProgress?: (progress: LegacyMigrationProgress) => void,
  choice: LegacyMigrationChoice = 'copy'
): Promise<LegacyMigrationResult> {
  const from = resolve(plan.legacySource)
  const to = resolve(plan.targetRoot)
  const targetYan = join(to, 'yan')
  const targetPi = join(to, 'pi-agent')
  const legacyYan = join(from, 'yan')
  const move = choice === 'move'
  const renamed: Array<[string, string]> = []
  const progress: LegacyMigrationProgress = { phase: 'scan', files: 0, bytes: 0, totalFiles: 0, totalBytes: 0 }
  const report = (patch: Partial<LegacyMigrationProgress>): void => {
    Object.assign(progress, patch)
    onProgress?.({ ...progress })
  }

  let yanMovedInPlace = false
  try {
    if (!existsSync(from) || !lstatSync(from).isDirectory()) {
      return { ok: false, mode: plan.mode, choice, from, to, error: pick('旧数据目录不存在', 'Legacy data folder does not exist') }
    }
    report({})
    const piTotals = await countFiles(from, PI_AGENT_MIGRATE_ENTRIES)
    const hasLegacyYan = hasRealYan(legacyYan)
    const yanTotals = hasLegacyYan ? await countFiles(legacyYan) : { files: 0, bytes: 0 }

    const freeBytes = availableSpaceBytes(to)
    // yan/ is Inkstone-only, so it is renamed in place on the same drive when the user chose move or space is tight;
    // in copy mode pi-agent/ is still copied so the standalone pi CLI keeps working.
    const preferMoveYan =
      hasLegacyYan &&
      sameVolume(legacyYan, to) &&
      (move || (freeBytes !== null && freeBytes < piTotals.bytes + yanTotals.bytes + COPY_YAN_HEADROOM_BYTES))
    const renamePi = move && sameVolume(from, to)

    const requiredCopyBytes = (renamePi ? 0 : piTotals.bytes) + (preferMoveYan ? 0 : yanTotals.bytes)
    if (freeBytes !== null && requiredCopyBytes + MIN_FREE_MARGIN_BYTES > freeBytes) {
      const needGb = ((requiredCopyBytes + MIN_FREE_MARGIN_BYTES) / 1024 ** 3).toFixed(2)
      const availGb = (freeBytes / 1024 ** 3).toFixed(2)
      return {
        ok: false,
        mode: plan.mode,
        choice,
        from,
        to,
        error: pick(
          `磁盘剩余空间不足，无法迁移旧数据（至少需要约 ${needGb} GB，当前可用 ${availGb} GB）。请清理空间后重试。`,
          `Not enough free disk space to migrate legacy data (need ~${needGb} GB, available ${availGb} GB). Free up disk space and retry.`
        )
      }
    }

    report({
      phase: 'copy',
      totalFiles: (renamePi ? 0 : piTotals.files) + (preferMoveYan ? 0 : yanTotals.files),
      totalBytes: requiredCopyBytes
    })

    mkdirSync(to, { recursive: true })
    mkdirSync(targetPi, { recursive: true })

    const onFile = (size: number): void => {
      report({ files: progress.files + 1, bytes: progress.bytes + size })
    }

    if (move) {
      for (const name of PI_AGENT_MIGRATE_ENTRIES) {
        const src = join(from, name)
        const dst = join(targetPi, name)
        let info
        try {
          info = lstatSync(src)
        } catch {
          continue
        }
        if (info.isSymbolicLink()) continue
        if (renamePi && !existsSync(dst)) {
          renameSync(src, dst)
          renamed.push([src, dst])
          continue
        }
        await cp(src, dst, { recursive: true, preserveTimestamps: true, force: true })
        if (info.isFile()) onFile(info.size)
        rmSync(src, { recursive: true, force: true })
      }
    } else {
      await copyTreeSafe(from, targetPi, onFile, { allowNames: PI_AGENT_MIGRATE_ENTRIES, skipNames: SKIP_TOP_LEVEL })
    }

    if (hasLegacyYan) {
      if (preferMoveYan) {
        if (existsSync(targetYan)) rmSync(targetYan, { recursive: true, force: true })
        renameSync(legacyYan, targetYan)
        yanMovedInPlace = true
        for (const lockName of SKIP_TOP_LEVEL) {
          rmSync(join(targetYan, lockName), { recursive: true, force: true })
        }
      } else {
        mkdirSync(targetYan, { recursive: true })
        await copyTreeSafe(legacyYan, targetYan, onFile, { skipNames: SKIP_TOP_LEVEL })
        if (move) rmSync(legacyYan, { recursive: true, force: true })
      }
    } else {
      mkdirSync(targetYan, { recursive: true })
    }

    report({ phase: 'verify' })
    const oldAgents = new Set<string>([LEGACY_PI_AGENT_DIR, from])
    try {
      if (existsSync(LEGACY_PI_AGENT_DIR)) oldAgents.add(realpathSync.native(LEGACY_PI_AGENT_DIR))
    } catch {
    }
    const oldYans = [...oldAgents].map((dir) => join(dir, 'yan'))
    const oldSessions = [...oldAgents].map((dir) => join(dir, 'sessions'))
    await rebaseDataRoot({
      oldRoots: {
        sessions: oldSessions,
        yan: oldYans,
        piAgent: [...oldAgents]
      },
      newRoots: {
        sessions: join(targetPi, 'sessions'),
        yan: targetYan,
        piAgent: targetPi
      }
    })

    report({ phase: 'cleanup' })
    writeFileSync(
      join(to, LEGACY_MIGRATION_MARKER),
      `${JSON.stringify({ version: 1, mode: plan.mode, choice, yanMovedInPlace, migratedFrom: from, legacyAgentDir: LEGACY_PI_AGENT_DIR, at: Date.now() }, null, 2)}\n`,
      'utf8'
    )
    if (plan.mode === 'relocated') {
      writeDataRootPointer(to)
    }
    return { ok: true, mode: plan.mode, choice, from, to, yanMovedInPlace }
  } catch (error) {
    if (yanMovedInPlace && existsSync(targetYan) && !existsSync(legacyYan)) {
      try {
        renameSync(targetYan, legacyYan)
      } catch {
      }
    }
    for (const [src, dst] of renamed.reverse()) {
      try {
        if (existsSync(dst) && !existsSync(src)) renameSync(dst, src)
      } catch {
      }
    }
    return {
      ok: false,
      mode: plan.mode,
      choice,
      from,
      to,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
