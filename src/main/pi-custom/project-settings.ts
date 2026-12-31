import { readOptionalText, writeIfUnchanged } from '../persisted-document'
import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { atomicWriteFile } from '../atomic-write'
import { pick } from '../../shared/ui-lang'
import { THINKING_LEVELS } from '../../shared/thinking-levels'
import type {
  PiCustomActionResult,
  PiProjectSettingsOverride,
  PiProjectSettingsView
} from '../../shared/pi-custom'

type JsonObj = Record<string, unknown>
const isObj = (v: unknown): v is JsonObj => !!v && typeof v === 'object' && !Array.isArray(v)

export function projectPiSettingsPath(cwd: string): string {
  return join(resolve(cwd.trim()), '.pi', 'settings.json')
}

export function extractProjectSettingsOverride(doc: JsonObj): PiProjectSettingsOverride {
  const out: PiProjectSettingsOverride = {}
  if (typeof doc.defaultProvider === 'string' && doc.defaultProvider.trim()) out.defaultProvider = doc.defaultProvider.trim()
  if (typeof doc.defaultModel === 'string' && doc.defaultModel.trim()) out.defaultModel = doc.defaultModel.trim()
  if (typeof doc.defaultThinkingLevel === 'string' && THINKING_LEVELS.includes(doc.defaultThinkingLevel)) {
    out.defaultThinkingLevel = doc.defaultThinkingLevel
  }
  if (doc.steeringMode === 'all' || doc.steeringMode === 'one-at-a-time') out.steeringMode = doc.steeringMode
  if (doc.followUpMode === 'all' || doc.followUpMode === 'one-at-a-time') out.followUpMode = doc.followUpMode
  const compaction = isObj(doc.compaction) ? doc.compaction : null
  if (compaction && typeof compaction.enabled === 'boolean') out.compactionEnabled = compaction.enabled
  const retry = isObj(doc.retry) ? doc.retry : null
  if (retry) {
    if (typeof retry.enabled === 'boolean') out.retryEnabled = retry.enabled
    if (typeof retry.maxRetries === 'number' && Number.isInteger(retry.maxRetries) && retry.maxRetries >= 0 && retry.maxRetries <= 100) {
      out.retryMaxRetries = retry.maxRetries
    }
  }
  return out
}

export async function readProjectPiSettings(cwd: string): Promise<PiProjectSettingsView> {
  const cleanCwd = String(cwd ?? '').trim()
  if (!cleanCwd) {
    return { ok: false, cwd: '', path: '', exists: false, override: {}, rawJson: '{}\n', error: pick('缺少项目目录', 'Missing project folder') }
  }
  const path = projectPiSettingsPath(cleanCwd)
  try {
    const raw = await readOptionalText(path)
    if (raw === null) return { ok: true, cwd: resolve(cleanCwd), path, exists: false, override: {}, rawJson: '{}\n' }
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (!isObj(parsed)) {
      return { ok: false, cwd: resolve(cleanCwd), path, exists: true, override: {}, rawJson: raw, error: pick('.pi/settings.json 顶层必须是 JSON 对象', '.pi/settings.json must be a JSON object') }
    }
    return {
      ok: true,
      cwd: resolve(cleanCwd),
      path,
      exists: true,
      override: extractProjectSettingsOverride(parsed),
      rawJson: `${JSON.stringify(parsed, null, 2)}\n`
    }
  } catch (error) {
    return {
      ok: false,
      cwd: resolve(cleanCwd),
      path,
      exists: true,
      override: {},
      rawJson: '',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function saveProjectPiSettings(
  cwd: string,
  override: PiProjectSettingsOverride
): Promise<PiCustomActionResult> {
  const cleanCwd = String(cwd ?? '').trim()
  if (!cleanCwd) return { ok: false, error: pick('缺少项目目录', 'Missing project folder') }
  const path = projectPiSettingsPath(cleanCwd)

  let doc: JsonObj = {}
  let snapshot: string | null
  try {
    snapshot = await readOptionalText(path)
    if (snapshot !== null) {
      const parsed: unknown = JSON.parse(snapshot.replace(/^\uFEFF/, ''))
      if (!isObj(parsed)) return { ok: false, error: pick('.pi/settings.json 顶层必须是 JSON 对象', '.pi/settings.json must be a JSON object') }
      doc = { ...parsed }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }

  // 按字段更新或删除（留空即恢复继承全局，同时保留 packages 等其他键）
  if (override.defaultProvider?.trim()) doc.defaultProvider = override.defaultProvider.trim()
  else delete doc.defaultProvider

  if (override.defaultModel?.trim()) doc.defaultModel = override.defaultModel.trim()
  else delete doc.defaultModel

  if (override.defaultThinkingLevel && THINKING_LEVELS.includes(override.defaultThinkingLevel)) {
    doc.defaultThinkingLevel = override.defaultThinkingLevel
  } else {
    delete doc.defaultThinkingLevel
  }

  if (override.steeringMode === 'all' || override.steeringMode === 'one-at-a-time') doc.steeringMode = override.steeringMode
  else delete doc.steeringMode

  if (override.followUpMode === 'all' || override.followUpMode === 'one-at-a-time') doc.followUpMode = override.followUpMode
  else delete doc.followUpMode

  const compaction = isObj(doc.compaction) ? { ...doc.compaction } : {}
  if (typeof override.compactionEnabled === 'boolean') compaction.enabled = override.compactionEnabled
  else delete compaction.enabled
  if (Object.keys(compaction).length > 0) doc.compaction = compaction
  else delete doc.compaction

  const retry = isObj(doc.retry) ? { ...doc.retry } : {}
  if (typeof override.retryEnabled === 'boolean') retry.enabled = override.retryEnabled
  else delete retry.enabled
  if (typeof override.retryMaxRetries === 'number' && Number.isInteger(override.retryMaxRetries) && override.retryMaxRetries >= 0 && override.retryMaxRetries <= 100) {
    retry.maxRetries = override.retryMaxRetries
  } else {
    delete retry.maxRetries
  }
  if (Object.keys(retry).length > 0) doc.retry = retry
  else delete doc.retry

  await writeIfUnchanged(path, snapshot, `${JSON.stringify(doc, null, 2)}\n`)
  return {
    ok: true,
    path,
    message: pick('已保存项目级 .pi/settings.json 覆写，新会话或重载后生效。', 'Saved project .pi/settings.json override; applies on reload or new sessions.')
  }
}

export async function saveProjectPiSettingsRaw(cwd: string, rawJson: string): Promise<PiCustomActionResult> {
  const cleanCwd = String(cwd ?? '').trim()
  if (!cleanCwd) return { ok: false, error: pick('缺少项目目录', 'Missing project folder') }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (error) {
    return { ok: false, error: pick(`JSON 格式错误：${error instanceof Error ? error.message : String(error)}`, `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`) }
  }
  if (!isObj(parsed)) {
    return { ok: false, error: pick('.pi/settings.json 顶层必须是 JSON 对象', '.pi/settings.json must be a JSON object') }
  }
  const path = projectPiSettingsPath(cleanCwd)
  await mkdir(dirname(path), { recursive: true })
  await atomicWriteFile(path, `${JSON.stringify(parsed, null, 2)}\n`)
  return {
    ok: true,
    path,
    message: pick('已保存项目 .pi/settings.json 原生源码。', 'Saved raw .pi/settings.json.')
  }
}
