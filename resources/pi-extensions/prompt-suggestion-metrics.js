import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_BYTES = 512 * 1024

export function predictionUsage(usage) {
  const tokenCount = n => Number.isSafeInteger(n) && n >= 0 ? n : null
  const input = tokenCount(usage?.input)
  const cacheRead = tokenCount(usage?.cacheRead)
  const cacheWrite = tokenCount(usage?.cacheWrite)
  // pi 的 input 已扣除缓存读写，cacheWrite1h 是 cacheWrite 的子集。
  const totalInput = input === null || cacheRead === null ? null : input + cacheRead + (cacheWrite ?? 0)
  return { input, cacheRead, cacheWrite, output: tokenCount(usage?.output), cacheHitRate: totalInput ? cacheRead / totalInput : null }
}

// 只接受明确列出的数值、标识和分类，不保存消息、错误原文、请求体或会话 ID。
export async function recordPredictionMetric({ turn, provider, model, api, outcome, lowered, prepareMs, requestMs, totalMs, usage }) {
  const root = process.env.YAN_DATA_DIR?.trim()
  if (!root) return
  const dir = join(root, 'cache', 'prompt-suggestion')
  const path = join(dir, 'metrics.jsonl')
  const line = JSON.stringify({ at: new Date().toISOString(), pid: process.pid, turn, provider, model, api, outcome, lowered, prepareMs, requestMs, totalMs, ...predictionUsage(usage) }) + '\n'
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const size = (await stat(path).catch(() => null))?.size ?? 0
  if (size + Buffer.byteLength(line) > MAX_BYTES) await rename(path, `${path}.1`)
  await appendFile(path, line, { mode: 0o600 })
}
