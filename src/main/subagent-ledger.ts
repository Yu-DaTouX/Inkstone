import { randomUUID } from 'node:crypto'
import { constants, copyFile, lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ClearedSubagentUsage } from '../shared/ipc'
import { normalizeSubagentId } from '../shared/subagent-id'
import { mergeClearedUsage } from '../shared/subagent-usage'
import { atomicWriteFile } from './atomic-write'
import { trackPendingWrite } from './shutdown'

const FILE = 'cleared-usage.json'
type Pending = ClearedSubagentUsage & { id: string }

function valid(item: ClearedSubagentUsage): boolean {
  return !!item && (typeof item.parentSessionId === 'string' || typeof item.parentRunId === 'string') &&
    Number.isFinite(item.cost) && item.cost >= 0 && Number.isFinite(item.tokens) && item.tokens >= 0
}

export async function readUsageLedger(dir: string, beforeWrite = false): Promise<ClearedSubagentUsage[]> {
  const file = join(dir, FILE)
  let raw: Buffer
  try { raw = await readFile(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  let data: { version?: number; usage: ClearedSubagentUsage[]; pending?: Pending[] }
  try {
    data = JSON.parse(raw.toString('utf8'))
    if (!Array.isArray(data.usage) || !data.usage.every(valid) || (data.pending !== undefined &&
        (!Array.isArray(data.pending) || !data.pending.every(item => valid(item) && normalizeSubagentId(item.id) === item.id)))) {
      throw new Error('Invalid usage ledger')
    }
  } catch {
    if (beforeWrite) await copyFile(file, `${file}.${randomUUID()}.bak`, constants.COPYFILE_EXCL)
    return []
  }
  if (beforeWrite && data.version !== undefined && data.version !== 1) throw new Error('Unsupported usage ledger')
  // 断在预写和合账之间：原件仍在就由原件计费，仅 ENOENT 能确认已删。
  for (const item of data.pending ?? []) {
    try { await lstat(join(dir, `${item.id}.json`)) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      data.usage.push(item)
    }
  }
  return mergeClearedUsage(data.usage)
}

export async function prepareUsagePrune(dir: string, pending: Pending[]): Promise<(removed: string[]) => Promise<void>> {
  if (!pending.length) return async () => {}
  const usage = await readUsageLedger(dir, true)
  const write = (data: object) => trackPendingWrite(atomicWriteFile(join(dir, FILE), JSON.stringify({ version: 1, ...data }), { durable: true, strictReplace: true }))
  await write({ usage, pending })
  return async removed => {
    const gone = new Set(removed)
    const next = mergeClearedUsage([...usage, ...pending.filter(item => gone.has(item.id))])
    // 合账失败时预写记录仍有效；不能让调用方漏掉已成功删除的 ID。
    await write({ usage: next }).catch(() => undefined)
  }
}
