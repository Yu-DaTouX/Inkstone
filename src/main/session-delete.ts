import { quotaResumes } from './quota-resume-link'
import { sessionTimers } from './session-timers-link'
import { pick } from '../shared/ui-lang'
import { resolve } from 'node:path'
import type { SessionHost } from './session-host'
import { deleteSession, restoreSession, sessionsToDelete } from './sessions'
import { planHistoryRead } from '../shared/session-chain'
import { closeTerminalsForOwner } from './terminal'
import { closeBrowserForSessions } from './session-browser-cleanup'

function pathKey(file: string): string {
  const resolved = resolve(file)
  return process.platform === 'win32' ? resolved.replace(/\\/g, '/').toLowerCase() : resolved
}

function friendlyDeleteError(error: unknown): string {
  const code = (error as { code?: string } | null)?.code ?? (error instanceof Error && error.cause ? (error.cause as { code?: string }).code : undefined)
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
    return pick('会话文件正在被其他程序占用，关闭后再试', 'The session file is in use by another program; close it and try again')
  }
  return error instanceof Error ? error.message : String(error)
}

export async function deleteSessionChain(
  host: SessionHost,
  path: string,
  options?: { forgetMemoryIds?: string[] }
): Promise<{ ok: boolean; undoToken?: string; error?: string }> {
  const tokens: string[] = []
  try {
    await host.sessionChains.load()
    const chain = host.sessionChains.chainOf(path)
    const targets = chain && chain.segments.length > 1 ? planHistoryRead(chain) : [path]
    const affected = new Set<string>(targets.map((target) => resolve(target)))
    const sessionIds = new Set<string>()
    for (const target of new Set([resolve(path), ...targets.map((item) => resolve(item))])) {
      for (const item of await sessionsToDelete(target).catch(() => [])) {
        affected.add(item.path)
        if (item.sessionId) sessionIds.add(item.sessionId)
      }
    }
    const affectedKeys = new Set([...affected].map(pathKey))
    for (const status of host.runners()?.statuses?.() ?? []) {
      if (status.sessionId && status.sessionFile && affectedKeys.has(pathKey(status.sessionFile))) sessionIds.add(status.sessionId)
    }
    const current = host.ac()?.getState()?.sessionFile
    if (current && affectedKeys.has(pathKey(current))) {
      return { ok: false, error: pick('不能删除当前正在使用的会话', 'Cannot delete the session in use') }
    }
    for (const id of sessionIds) {
      quotaResumes?.cancel(id)
      sessionTimers?.cancelSession(id)
    }
    for (const target of affected) await host.runners()?.stopBySessionFile(target)
    const forgetIds = options?.forgetMemoryIds ?? []
    let archivedMemoryIds: string[] = []
    // 撤销令牌逐段消费；删除事务本身回滚时链尚未移除。
    let remaining = 0
    const onRestore = chain || forgetIds.length ? async (): Promise<void> => {
      if (!remaining) return
      if (--remaining === 0) {
        let restoredChain = false
        try {
          if (chain) {
            await host.sessionChains.restore(chain)
            restoredChain = true
          }
          if (archivedMemoryIds.length && host.restoreSoftForgottenMemories) {
            await host.restoreSoftForgottenMemories(archivedMemoryIds)
          }
        } catch (error) {
          if (restoredChain) await host.sessionChains.forget(path).catch(() => undefined)
          remaining++
          throw error
        }
      }
    } : undefined
    for (const target of targets) {
      try {
        tokens.push(await deleteSession(target, host.ac()?.getState()?.sessionFile, onRestore))
      } catch (error) {
        // 旧链里早已不在磁盘上的段无可删，其余段照常删除
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT' || resolve(target) === resolve(path)) throw error
      }
    }
    for (const target of targets) closeTerminalsForOwner(target)
    await closeBrowserForSessions(sessionIds)
    // 会话都删成了才忘掉习惯，删除失败时习惯原样保留
    if (forgetIds.length && host.softForgetMemories) {
      archivedMemoryIds = await host.softForgetMemories(forgetIds).catch(() => [])
    }
    const forgotChain = await host.sessionChains.forget(path).catch(() => false)
    if (forgotChain || archivedMemoryIds.length) remaining = tokens.length
    host.pushRunners()
    return { ok: true, undoToken: tokens.join('|') }
  } catch (e) {
    const remaining: string[] = []
    for (const token of tokens.reverse()) {
      try {
        await restoreSession(token)
      } catch {
        remaining.push(token)
      }
    }
    host.pushRunners()
    return {
      ok: false,
      error: `${friendlyDeleteError(e)}${remaining.length ? pick('；部分会话恢复失败，仍可使用撤销令牌重试恢复', '; some sessions failed to restore; retry with the undo token') : ''}`,
      ...(remaining.length ? { undoToken: remaining.join('|') } : {})
    }
  }
}
