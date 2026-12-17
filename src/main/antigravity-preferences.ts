import { readFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isAntigravityMode, type AntigravityChoice, type AntigravityModel, type AntigravityTier } from '../shared/antigravity'
import { atomicWriteFile } from './atomic-write'
import { YAN_DIR } from './paths'
import { isSafeSessionId } from './session-id'

export const ANTIGRAVITY_PREFS_DIRNAME = 'antigravity-sessions'

interface Preference {
  model: AntigravityModel
  thinking?: AntigravityChoice
  thinkingKnown?: boolean
  modes?: AntigravityChoice
  tier?: AntigravityTier
  supportsImages?: boolean
  acpSessionId?: string
  acpCwd?: string
  acpHeadEntryId?: string
}

function validToken(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLen || /[\r\n\0]/.test(trimmed)) return undefined
  return trimmed
}

export function antigravityPreferencePath(yanDir: string, sessionId: string): string {
  if (!isSafeSessionId(sessionId)) throw new Error('Invalid Antigravity session ID')
  return join(yanDir, ANTIGRAVITY_PREFS_DIRNAME, sessionId + '.json')
}

function fileOf(sessionId: string): string {
  return antigravityPreferencePath(YAN_DIR, sessionId)
}

export function readAntigravityPreference(sessionId: string): Preference | undefined {
  try {
    const saved = JSON.parse(readFileSync(fileOf(sessionId), 'utf8')) as Preference | null
    if (!saved?.model || typeof saved.model.id !== 'string' || !saved.model.id || typeof saved.model.name !== 'string') return undefined
    const validChoice = (choice: AntigravityChoice | undefined) => typeof choice?.current === 'string' && Array.isArray(choice.options) &&
      choice.options.every((item) => typeof item?.id === 'string' && typeof item.name === 'string') &&
      choice.options.some((item) => item.id === choice.current)
    const { thinking, thinkingKnown, modes, tier, supportsImages } = saved
    const acpSessionId = validToken(saved.acpSessionId, 200)
    const acpCwd = validToken(saved.acpCwd, 4096)
    const acpHeadEntryId = validToken(saved.acpHeadEntryId, 200)
    const validTier = tier && typeof tier.name === 'string' && tier.name.trim()
      ? {
          name: tier.name.trim().slice(0, 120),
          ...(typeof tier.id === 'string' && tier.id.trim() ? { id: tier.id.trim().slice(0, 120) } : {}),
          ...(typeof tier.upgradeUri === 'string' && /^https:\/\/\S{1,400}$/i.test(tier.upgradeUri.trim()) ? { upgradeUri: tier.upgradeUri.trim() } : {})
        }
      : undefined
    return {
      model: saved.model,
      ...(validChoice(thinking) ? { thinking } : {}),
      ...(typeof thinkingKnown === 'boolean' ? { thinkingKnown } : {}),
      ...(validChoice(modes) && isAntigravityMode(modes?.current) && modes?.options.every((item) => isAntigravityMode(item.id)) ? { modes } : {}),
      ...(validTier ? { tier: validTier } : {}),
      ...(typeof supportsImages === 'boolean' ? { supportsImages } : {}),
      ...(acpSessionId && acpCwd ? { acpSessionId, acpCwd, ...(acpHeadEntryId ? { acpHeadEntryId } : {}) } : {})
    }
  } catch {
    return undefined
  }
}

export async function saveAntigravityPreference(sessionId: string, preference: Preference | null): Promise<void> {
  const file = fileOf(sessionId)
  if (preference === null) {
    await rm(file, { force: true })
    return
  }
  await mkdir(dirname(file), { recursive: true })
  await atomicWriteFile(file, JSON.stringify(preference), { durable: true })
}
