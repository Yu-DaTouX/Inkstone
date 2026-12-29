import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { catalogKey, cleanModelCost, describeDiscoveredModels, parseModelEntries } from './model-catalog.mjs'

export const PROVIDER = 'commandcode'
export const BASE_URL = 'https://api.commandcode.ai/provider/v1'
const CACHE_FILE = 'yan-commandcode-models.json'
const FETCH_TIMEOUT_MS = 8000
const here = dirname(fileURLToPath(import.meta.url))

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

export function agentDir(env = process.env) {
  return env.PI_CODING_AGENT_DIR || join(homedir(), '.inkstone', 'pi-agent')
}

export function hasCredential(dir, env = process.env) {
  return !!env.COMMANDCODE_API_KEY || !!readJson(join(dir, 'auth.json'))?.[PROVIDER]
}

export function handWritten(dir) {
  return !!readJson(join(dir, 'models.json'))?.providers?.[PROVIDER]
}

// /models 不返回档位；V4.1 Flash 实测接受 reasoning_effort=max（档位同官方 CLI：off/low/high/max）
/** @type {Array<[RegExp, Record<string, string | null>]>} */
const THINKING_OVERRIDES = [
  [/^deepseek\/deepseek-v4\.1-flash/, { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' }]
]

function thinkingOverride(id) {
  return THINKING_OVERRIDES.find(([re]) => re.test(id))?.[1]
}

export function toPiModels(entries, catalog = {}) {
  return entries.map((m) => ({
    id: m.id,
    name: m.name ?? m.id,
    ...(m.api ? { api: m.api } : {}),
    ...(m.baseUrl ? { baseUrl: m.baseUrl } : {}),
    reasoning: m.reasoning === true,
    ...(m.reasoning && (m.thinkingLevelMap ?? thinkingOverride(m.id)) ? { thinkingLevelMap: { ...(m.thinkingLevelMap ?? thinkingOverride(m.id)) } } : {}),
    input: m.input ?? ['text'],
    cost: cleanModelCost(m.cost) ?? cleanModelCost(catalog[catalogKey(m.id)]?.cost) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: m.contextWindow ?? 128000,
    maxTokens: m.maxTokens ?? 16384,
    // 自 2026-12-23 起 /provider/v1 的生成请求不带会话 ID 会 400 session_id_required；pi 开此项后发 x-session-affinity
    compat: { sendSessionAffinityHeaders: true }
  }))
}

export async function fetchModels(catalog, fetchImpl = fetch) {
  const response = await fetchImpl(`${BASE_URL}/models`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const found = parseModelEntries(await response.json())
  return describeDiscoveredModels(found, { api: 'openai-completions', baseUrl: BASE_URL }, catalog)
}

export function writeCache(path, models) {
  const tmp = `${path}.tmp-${process.pid}`
  try {
    writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), models }))
    renameSync(tmp, path)
  } catch {
    try {
      rmSync(tmp, { force: true })
    } catch {
    }
  }
}

export default async function commandcodeExtension(pi) {
  const dir = agentDir()
  if (!hasCredential(dir) || handWritten(dir)) return
  const catalog = readJson(join(here, 'generated', 'pi-model-catalog.json'))?.models ?? {}
  const cachePath = join(dir, CACHE_FILE)
  const register = (entries) =>
    pi.registerProvider(PROVIDER, {
      name: 'Command Code',
      baseUrl: BASE_URL,
      api: 'openai-completions',
      ...(process.env.COMMANDCODE_API_KEY ? { apiKey: '$COMMANDCODE_API_KEY' } : {}),
      models: toPiModels(entries, catalog)
    })
  const refresh = async () => {
    const entries = await fetchModels(catalog)
    if (!entries.length) return false
    writeCache(cachePath, entries)
    register(entries)
    return true
  }

  const cached = existsSync(cachePath) ? readJson(cachePath)?.models : undefined
  if (Array.isArray(cached) && cached.length) {
    register(cached)
    void refresh().catch(() => {})
    return
  }
  await refresh().catch(() => {})
}
