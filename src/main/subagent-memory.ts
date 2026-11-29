import { freemem } from 'node:os'
import { pick } from '../shared/ui-lang'

const MIB = 1024 * 1024

export const SUBAGENT_MEMORY_ESTIMATE_BYTES = 150 * MIB
export const SUBAGENT_MCP_MEMORY_ESTIMATE_BYTES = 300 * MIB
export const SUBAGENT_MEMORY_RESERVE_BYTES = 1024 * MIB
export const SUBAGENT_MEMORY_ERROR_CODE = 'subagent_memory_low'

export interface SubagentMemoryShortfall {
  freeMiB: number
  needMiB: number
  eachMiB: number
  pending: number
}

export function subagentMemoryEstimate(mcp?: boolean): number {
  return mcp ? SUBAGENT_MCP_MEMORY_ESTIMATE_BYTES : SUBAGENT_MEMORY_ESTIMATE_BYTES
}

function pendingMemory(pending: readonly number[]): number {
  return pending.reduce((sum, bytes) => sum + bytes, 0)
}

export function subagentMemoryShortfall(input: { freeBytes: number; pending: readonly number[]; mcp?: boolean }): SubagentMemoryShortfall | null {
  const free = Number.isFinite(input.freeBytes) ? Math.max(0, input.freeBytes) : 0
  const each = subagentMemoryEstimate(input.mcp)
  const need = pendingMemory(input.pending) + each + SUBAGENT_MEMORY_RESERVE_BYTES
  if (free >= need) return null
  return { freeMiB: Math.floor(free / MIB), needMiB: Math.ceil(need / MIB), eachMiB: each / MIB, pending: input.pending.length }
}

export function subagentMemoryError(shortfall: SubagentMemoryShortfall): string {
  const each = shortfall.eachMiB
  const reserve = SUBAGENT_MEMORY_RESERVE_BYTES / MIB
  return pick(`可用内存不足，没有启动子 Agent：当前可用约 ${shortfall.freeMiB} MB；本次预计占用 ${each} MB，加上正在启动的 ${shortfall.pending} 个子 Agent 和系统保留 ${reserve} MB，需要约 ${shortfall.needMiB} MB。先用提问工具问用户：是否仍要启动（可能导致系统变慢），或者先等其他子 Agent 结束、少开几个。用户同意后带 --confirm-memory（请求文件写 "memoryConfirmed": true）重试；不要自行认定用户已同意。`, `Not enough free memory to start a subagent: about ${shortfall.freeMiB} MB available; this subagent needs about ${each} MB, plus ${shortfall.pending} subagents still starting and a ${reserve} MB system reserve, so about ${shortfall.needMiB} MB is needed. Ask the user with the question tool whether to start anyway (the system may slow down) or wait for other subagents / start fewer. Only after the user agrees, retry with --confirm-memory (request file: "memoryConfirmed": true); do not assume consent.`)
}

export function checkSubagentMemory(pending: readonly number[], confirmed: boolean | undefined, freeBytes: () => number = freemem, mcp?: boolean): string | null {
  if (confirmed) return null
  const shortfall = subagentMemoryShortfall({ freeBytes: freeBytes(), pending, mcp })
  return shortfall ? subagentMemoryError(shortfall) : null
}

export function subagentMemoryRoom(pending: readonly number[], freeBytes: () => number = freemem): { freeMiB: number; perSubagentMiB: number; perSubagentWithMcpMiB: number; room: number; roomWithMcp: number } {
  const free = Math.max(0, freeBytes())
  const available = free - SUBAGENT_MEMORY_RESERVE_BYTES - pendingMemory(pending)
  const room = (each: number): number => Math.max(0, Math.floor(available / each))
  return {
    freeMiB: Math.floor(free / MIB),
    perSubagentMiB: SUBAGENT_MEMORY_ESTIMATE_BYTES / MIB,
    perSubagentWithMcpMiB: SUBAGENT_MCP_MEMORY_ESTIMATE_BYTES / MIB,
    room: room(SUBAGENT_MEMORY_ESTIMATE_BYTES),
    roomWithMcp: room(SUBAGENT_MCP_MEMORY_ESTIMATE_BYTES)
  }
}

export function memoryConfirmedParam(params: Record<string, unknown>): boolean {
  const value = params.memoryConfirmed ?? params['confirm-memory']
  return value === true || value === 'true'
}
