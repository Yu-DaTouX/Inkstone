import type { IpcRegistrar } from './registrar'
import { withRestoredReadonlyGuard } from './restored-guard'
import type { IpcChannel } from '../../shared/ipc-channels'
import { isRestoredReadonly, restoredReadonlyMessage } from '../restored-readonly'
import type { SessionHost } from '../session-host'
import type { ExpectedRuntimeOwner, PeekOptions } from '../../shared/ipc'
import { requiredSessionActionAgent, sessionActionChanged } from './session-action-target'
import { net, shell } from 'electron'
import { createSessionPreview } from '../session-preview'
import { boundCodex } from '../codex-bindings'
import { readSessionSelection } from '../session-selection'
import { existsSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { sameSessionFile } from '../native-session-io'
import { isNetworkPath } from '../../shared/network-path'
import { YAN_DIR } from '../paths'
import { listArtifactLibrary } from '../artifact-library'
import { INLINE_ARTIFACT_MAX_BYTES, inlineArtifactFilename, type SaveInlineArtifactInput } from '../../shared/artifact-library'
import { cachedTitles, generateTitle, manualTitles, setManualTitle } from '../title'
import { getSettings } from '../settings'
import { createRatesService } from '../exchange-rates'
import { compactionInfo } from '../compaction'
import { DEFAULT_AUTO_COMPACT_TOKENS } from '../../shared/context-limits'
import { listSessionArchiveCandidates, listSessions, readTitleSamples, restoreSession, restoreSessionStatus, isSessionFileInSessionsDir, sessionsToDelete } from '../sessions'
import { searchSessionText, yearIndexMaterial, yearRecap } from '../session-search'
import { joinMaterial } from '../year-material'
import { cancelYearLetter, writeYearLetter } from '../year-letter'
import { archiveSessionsBatch, getSessionLayout, moveSessionLayout, setSessionFlags } from '../session-layout'
import { resolveSessionOpenTarget } from '../session-open-target'
import { beginSessionMove, restoreSessionHeaderCwd, rewriteSessionCwd, sessionMoveInProgress } from '../session-move'
import { AUTO_ARCHIVE_FIRST_SWEEP_MS, AUTO_ARCHIVE_SWEEP_INTERVAL_MS, runAutoArchiveSweep } from '../session-auto-archive'
import { filterChainRepresentatives, notifySessionsChanged } from '../remote-host'
import { effectiveAutoArchiveDays } from '../../shared/session-archive'
import { translateText } from '../translate'
import { archivedCompressionStatus, compressArchivedSessions, COMPRESS_SWEEP_INTERVAL_MS } from '../session-compress'
import { readUsageStatsOffThread } from '../usage-stats-host'
import { resumeMagpieSync, setMagpieSync } from '../magpie'
import { deleteSessionChain } from '../session-delete'
import { closeBrowserForSessions } from '../session-browser-cleanup'
import { isolationCwdKey } from '../session-isolation'
import { pick } from '../../shared/ui-lang'
import type { WorktreeSetupInfo } from '../../shared/worktree-setup'

export interface SelectedSessionTarget {
  sessionFile?: string
  sessionId?: string
  projectId?: string
  scope?: 'global' | 'project' | 'pending'
  cwd: string
  preview?: boolean
}

function moveStageError(stage: string, error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error)
  return pick(`移动工作目录失败（${stage}）：${detail}`, `Moving the folder failed (${stage}): ${detail}`)
}

export async function selectSessionWithHost(host: SessionHost, target: SelectedSessionTarget) {
  if (isRestoredReadonly() && target?.preview !== true) {
    return { ok: false, error: restoredReadonlyMessage() }
  }
  if (target.sessionFile !== undefined && !(await isSessionFileInSessionsDir(target.sessionFile))) {
    return { ok: false, error: pick('不是会话文件', 'Not a session file') }
  }
  if (target.sessionFile && sessionMoveInProgress(target.sessionFile)) {
    return { ok: false, error: pick('这条会话正在移动工作目录，稍后再打开', 'This session is moving folders; open it again shortly') }
  }
  let cwdResult = await host.validateCwd(target.cwd)
  if (!cwdResult.ok && !target.preview && host.relocateMissingCwd && typeof target.sessionFile === 'string' && target.sessionFile.trim() && existsSync(target.sessionFile) && typeof target.cwd === 'string' && target.cwd.trim() && !existsSync(resolve(target.cwd))) {
    const picked = await host.relocateMissingCwd(target.cwd)
    if (!picked) return { ok: false, error: pick(`这个会话的项目文件夹不在了：${target.cwd}`, `The project folder for this session no longer exists: ${target.cwd}`) }
    cwdResult = await host.validateCwd(picked)
  }
  if (!cwdResult.ok) return cwdResult
  if (isRestoredReadonly()) {
    return { ok: true, deferred: true, deferredReason: 'preview' as const, sessionId: target.sessionId, selection: await readSessionSelection(target, cwdResult.cwd) }
  }
  if (!host.runners()) {
    const r = await host.startAgent()
    if (!r.ok) return r
  }
  const settings = await getSettings()
  const recorded = target.sessionFile || target.sessionId
    ? await resolveSessionOpenTarget({
        ...(target.sessionFile ? { sessionFile: target.sessionFile } : {}),
        ...(target.sessionId ? { sessionId: target.sessionId } : {}),
        fallbackCwd: cwdResult.cwd,
        usable: (cwd) => host.validateCwd(cwd),
        projectIdForCwd: (cwd) => host.projectIdForCwd(settings, cwd)
      })
    : null
  if (recorded?.missingCwd && !target.preview && host.relocateMissingCwd) {
    const picked = await host.relocateMissingCwd(recorded.missingCwd)
    const checked = picked ? await host.validateCwd(picked) : null
    if (!checked) {
      return {
        ok: false,
        error: pick(`这个会话的项目文件夹不在了：${recorded.missingCwd}`, `The project folder for this session no longer exists: ${recorded.missingCwd}`)
      }
    }
    if (!checked.ok) return checked
    recorded.cwd = checked.cwd
    recorded.missingCwd = undefined
  }
  const owned = recorded?.fromSession === true && !recorded.missingCwd ? recorded : null
  const cwd = owned?.cwd ?? (recorded?.missingCwd ? recorded.cwd : cwdResult.cwd)
  const scope = owned?.scope ?? recorded?.scope ?? target.scope
  const projectId = scope === 'global'
    ? undefined
    : (owned ? owned.projectId : recorded?.projectId ?? (target.projectId ?? (scope === 'pending' ? undefined : host.projectIdForCwd(settings, cwd))))
  const res = await host.runners()!.select({
    ...target,
    cwd,
    projectId,
    ...(scope ? { scope } : {})
  })
  if (!res.deferred) {
    await host.rememberRunnerSession(res, {
      ...target,
      cwd,
      projectId,
      scope: scope ?? (projectId ? 'project' : 'global')
    })
  }
  if (res.ok && res.id) void host.pushRunnerSnapshot(res.id)
  host.pushRunners()
  if (res.ok && res.deferred) res.selection = await readSessionSelection(target, cwd)
  return res
}

const READ_ONLY_SESSION_CHANNELS = new Set<IpcChannel>([
  'yan:usageStats',
  'yan:yearRecap',
  'yan:yearMaterial',
  'yan:listArtifactLibrary',
  'yan:sessionExclusiveMemories',
  'yan:runnerStatuses',
  'yan:compactionInfo',
  'yan:cachedTitles',
  'yan:manualTitles',
  'yan:refreshTodos',
  'yan:searchSessions',
  'yan:resolveSessionLink',
  'yan:listAllSessionRefs',
  'yan:listSessions',
  'yan:peekSession'
])

export function registerSessionIpc(ipc: IpcRegistrar, host: SessionHost): void {
  const { handle, rawHandle } = withRestoredReadonlyGuard(ipc, {
    readOnly: READ_ONLY_SESSION_CHANNELS,
    allow(channel, args) {
      if (channel === 'yan:archivedCompression') return args[0] !== true
      if (channel === 'yan:selectSession') return (args[0] as SelectedSessionTarget | undefined)?.preview === true
      return false
    },
    onBlocked(channel, error) {
      if (channel === 'yan:archivedCompression') return archivedCompressionStatus()
      if (channel === 'yan:setMagpieSync') return 'failed'
      if (channel === 'yan:cancelYearLetter') return undefined
      if (channel === 'yan:usageRates') return null
      return { ok: false, error }
    }
  })
  handle('yan:usageStats', async (range: 'all' | '30d' | '7d') => readUsageStatsOffThread(range))
  handle('yan:setMagpieSync', (on: boolean) => setMagpieSync(on === true))
  handle('yan:yearRecap', async (year) => yearRecap(Number(year)))
  handle('yan:yearMaterial', async (year) => {
    const settings = await getSettings()
    const [indexed, listed] = await Promise.all([yearIndexMaterial(Number(year)), listSessions(Number.MAX_SAFE_INTEGER, settings.projects)])
    return indexed && joinMaterial(indexed, listed, settings.projects)
  })
  handle('yan:writeYearLetter', async (request) => writeYearLetter(request))
  handle('yan:cancelYearLetter', async () => cancelYearLetter())
  const usageRates = createRatesService({ fetch: (url, init) => net.fetch(url, init) })
  handle('yan:usageRates', async () => usageRates.get())
  handle('yan:fork', async (entryId: string, expected: ExpectedRuntimeOwner) => requiredSessionActionAgent(host, expected)?.fork(entryId) ?? { ok: false, error: sessionActionChanged() })
  handle('yan:clone', async (expected: ExpectedRuntimeOwner) => requiredSessionActionAgent(host, expected)?.clone() ?? { ok: false, error: sessionActionChanged() })
  handle('yan:exportHtml', async (outputPath: string | undefined, expected: ExpectedRuntimeOwner) => {
    if (outputPath !== undefined && (typeof outputPath !== 'string' || !outputPath.trim())) return { ok: false, error: pick('导出路径无效', 'Invalid export path') }
    const agent = requiredSessionActionAgent(host, expected)
    if (!agent) return { ok: false, error: sessionActionChanged() }
    const path = outputPath === undefined ? undefined : resolve(agent.workingDirectory, outputPath)
    const sessionId = agent.getState()?.sessionId
    const sessionFile = agent.getState()?.sessionFile
    if (path && sessionFile && await sameSessionFile(sessionFile, path)) return { ok: false, error: pick('不能覆盖原始会话文件', 'Cannot overwrite the original session file') }
    if (path && existsSync(path)) {
      const confirmed = await agent.confirmNativeOperation({ title: pick('覆盖 HTML 导出文件？', 'Overwrite HTML export file?'), message: pick(`将覆盖 ${path}。`, `${path} will be overwritten.`), acceptLabel: pick('覆盖', 'Overwrite') })
      if (!confirmed) return { ok: false, cancelled: true }
      if (requiredSessionActionAgent(host, expected) !== agent || agent.getState()?.sessionId !== sessionId) return { ok: false, error: pick('会话已切换，导出已取消', 'Session changed; export cancelled') }
    }
    const res = await agent.exportHtml(path)
    if (res.ok && res.path) {
      const ext = extname(res.path).toLowerCase()
      if ((ext === '.html' || ext === '.htm') && !isNetworkPath(res.path)) await shell.openPath(res.path)
      else shell.showItemInFolder(resolve(res.path))
    }
    return res
  })
  handle('yan:listArtifactLibrary', async () => {
    const settings = await getSettings()
    return { items: await listArtifactLibrary(join(YAN_DIR, 'artifacts'), await listSessions(Number.MAX_SAFE_INTEGER, settings.projects)) }
  })
  handle('yan:saveInlineArtifact', async (raw: SaveInlineArtifactInput) => {
    const input = raw && typeof raw === 'object' ? raw : ({} as SaveInlineArtifactInput)
    const filename = typeof input.filename === 'string' ? inlineArtifactFilename(input.filename) : null
    if (!filename) return { ok: false as const, error: 'filename' }
    if (typeof input.content !== 'string' || !input.content || Buffer.byteLength(input.content, 'utf8') > INLINE_ARTIFACT_MAX_BYTES) return { ok: false as const, error: 'size' }
    if (typeof input.sessionId !== 'string' || typeof input.messageId !== 'string' || typeof input.sourceKey !== 'string') return { ok: false as const, error: 'identity' }
    const agent = host.ac()
    if (!agent) return { ok: false as const, error: 'session_mismatch' }
    try {
      const artifact = await agent.saveInlineArtifact({
        sessionId: input.sessionId,
        messageId: input.messageId,
        filename,
        content: input.content,
        sourceId: `inline:${input.messageId.split('#')[0]}:${input.sourceKey.slice(0, 120)}`
      })
      return { ok: true as const, artifact }
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
    }
  })
  handle('yan:sessionExclusiveMemories', async (path: unknown) => {
    const targetPath = typeof path === 'string' ? path.trim() : ''
    if (!host.exclusiveMemoriesForSessions || !(await isSessionFileInSessionsDir(targetPath))) return []
    await host.sessionChains.load()
    const chain = host.sessionChains.chainOf(targetPath)
    const targets = chain && chain.segments.length > 1 ? chain.segments.map((seg) => seg.sessionFile) : [targetPath]
    const sessionIds = new Set<string>()
    for (const seg of targets) {
      if (seg !== targetPath && !(await isSessionFileInSessionsDir(seg))) continue
      for (const item of await sessionsToDelete(seg).catch(() => [])) {
        if (item.sessionId) sessionIds.add(item.sessionId)
      }
    }
    return host.exclusiveMemoriesForSessions(sessionIds)
  })
  handle('yan:deleteSession', async (path: string, opts?: unknown) => {
    const raw = opts && typeof opts === 'object' ? (opts as { forgetMemoryIds?: unknown }) : undefined
    const forgetMemoryIds = Array.isArray(raw?.forgetMemoryIds)
      ? raw.forgetMemoryIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).slice(0, 100)
      : undefined
    const result = await deleteSessionChain(host, path, forgetMemoryIds?.length ? { forgetMemoryIds } : undefined)
    if (result.ok || result.undoToken) notifySessionsChanged(host)
    return result
  })
  const restoringBatch = new Set<string>()
  handle('yan:restoreSession', async (undoToken: string) => {
    const tokens = [...new Set(
      String(undoToken ?? '')
        .split('|')
        .map((item) => item.trim())
        .filter(Boolean)
    )]
    if (!tokens.length) return { ok: false, error: pick('没有可撤销的删除', 'Nothing to undo') }
    if (tokens.some((token) => restoringBatch.has(token) || restoreSessionStatus(token) === 'restoring')) {
      return { ok: false, error: pick('此删除已无法撤销', 'This deletion can no longer be undone') }
    }
    const pending = tokens.filter((token) => restoreSessionStatus(token) !== 'restored')
    if (!pending.length) return { ok: false, error: pick('此删除已无法撤销', 'This deletion can no longer be undone') }
    for (const token of tokens) restoringBatch.add(token)
    let firstError: string | null = null
    try {
      for (const token of pending) {
        try {
          await restoreSession(token)
        } catch (error) {
          firstError ??= error instanceof Error ? error.message : String(error)
        }
      }
    } finally {
      for (const token of tokens) restoringBatch.delete(token)
      notifySessionsChanged(host)
    }
    return firstError ? { ok: false, error: firstError } : { ok: true }
  })

  handle('yan:moveSession', async (sessionId: string, projectId: string | null, cwd?: string) => {
    const settings = await getSettings()
    if (projectId !== null && !settings.projects.some((project) => project.id === projectId)) {
      return { ok: false, error: pick('目标项目不存在或已被移除', 'Target project does not exist or was removed') }
    }
    const target = await locateSession(sessionId)
    if (!target) return { ok: false, error: pick('找不到要移动的会话', 'Session to move not found') }
    const lease = beginSessionMove(target.path)
    if (!lease) return { ok: false, error: pick('这条会话正在移动，请稍后再试', 'This session is being moved; try again shortly') }
    try {
      let nextCwd = target.cwd
      let cwdChanged = false
      let previousCwd: string | undefined
      if (typeof cwd === 'string' && cwd) {
        const checked = await host.validateCwd(cwd)
        if (!checked.ok) return checked
        if (resolve(checked.cwd).toLowerCase() !== resolve(target.cwd || '.').toLowerCase()) {
          const sessionFile = resolve(target.path).toLowerCase()
          const live = host.runners()?.statuses().find((status) => !!status.sessionFile && resolve(status.sessionFile).toLowerCase() === sessionFile)
          if (live && (live.running || live.waiting)) return { ok: false, error: pick('会话正在运行，等这一轮结束再移动工作目录', 'Session is running; move the working folder after this turn ends') }
          if (live) await host.runners()?.stopBySessionFile(target.path)
          try {
            const rewritten = await rewriteSessionCwd(target.path, checked.cwd, lease)
            previousCwd = rewritten.previousCwd
          } catch (error) {
            return { ok: false, error: moveStageError(pick('改写会话文件', 'rewriting the session file'), error) }
          }
          nextCwd = checked.cwd
          cwdChanged = true
        }
      }
      let entry
      try {
        entry = await moveSessionLayout({ sessionId, sessionFile: target.path, cwd: nextCwd }, projectId)
      } catch (error) {
        if (!cwdChanged || !previousCwd) return { ok: false, error: moveStageError(pick('保存会话位置', 'saving the session position'), error) }
        const restored = await restoreSessionHeaderCwd(target.path, previousCwd, lease)
        host.pushRunners()
        return {
          ok: false,
          error: restored
            ? moveStageError(pick('保存会话位置', 'saving the session position'), error)
            : pick('保存会话位置失败，工作目录也没能改回去；请重新指定这个会话的文件夹', 'Saving the session position failed and the folder could not be restored; set this session\'s folder again')
        }
      }
      if (cwdChanged) host.pushRunners()
      return { ok: true, entry, cwdChanged }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      lease.release()
    }
  })

  handle('yan:newSession', async (target?: { cwd?: string; projectId?: string; scope?: 'global' | 'project' | 'pending'; worktree?: boolean; setupId?: string; activate?: boolean }) => {
    const settings = await getSettings()
    const cwdResult = await host.validateCwd(target?.cwd ?? settings.cwd)
    if (!cwdResult.ok) return cwdResult
    if (!host.runners()) {
      const r = await host.startAgent()
      if (!r.ok) return r
    }
    if (target?.projectId && !settings.projects.some((project) => project.id === target.projectId)) {
      return { ok: false, error: pick('目标项目不存在或已被移除', 'Target project does not exist or was removed') }
    }
    const projectId = target?.scope === 'global'
      ? undefined
      : (target?.projectId ?? (target?.scope === 'pending' ? undefined : host.projectIdForCwd(settings, cwdResult.cwd)))
    const scope = target?.scope ?? (projectId ? 'project' : 'global')
    let cwd = cwdResult.cwd
    let worktree: WorktreeSetupInfo | undefined
    const setupId = target?.worktree === true && typeof target.setupId === 'string' && target.setupId.length <= 80 ? target.setupId : undefined
    if (target?.worktree === true) {
      const opened = await host.openSessionWorktree(cwd, setupId ? (branch) => host.push({ ch: 'worktree-setup', payload: { id: setupId, step: 'checkout', branch } }) : undefined)
      if (!opened.ok) return opened
      cwd = opened.cwd
      worktree = {
        branch: opened.branch,
        ...(opened.baseBranch ? { baseBranch: opened.baseBranch } : {}),
        path: opened.cwd,
        steps: opened.timings ? [{ key: 'repo', ms: opened.timings.repoMs }, { key: 'checkout', ms: opened.timings.checkoutMs }] : []
      }
    }
    if (worktree && setupId) host.push({ ch: 'worktree-setup', payload: { id: setupId, step: 'start', branch: worktree.branch } })
    const startAt = performance.now()
    const res = await host.runners()!.select({ cwd, projectId, scope, ...(target?.activate === false ? { activate: false } : {}) })
    if (worktree) worktree.steps.push({ key: 'start', ms: Math.round(performance.now() - startAt) })
    await host.rememberRunnerSession(res, { cwd, projectId, scope })
    if (res.ok && res.id) void host.pushRunnerSnapshot(res.id)
    host.pushRunners()
    return res.ok
      ? {
          ok: true,
          id: res.id,
          runId: res.runId,
          sessionId: res.sessionId,
          generation: res.generation,
          ...(worktree ? { worktree } : {})
        }
      : { ok: false, error: res.error }
  })

  handle('yan:selectSession', async (target: SelectedSessionTarget) => selectSessionWithHost(host, target))

  handle('yan:runnerStatuses', async () => host.runners()?.statuses() ?? [])
  handle('yan:compact', async (customInstructions: string | undefined, expected: ExpectedRuntimeOwner) => {
    if (customInstructions !== undefined && typeof customInstructions !== 'string') return { ok: false, error: pick('压缩要求必须是文本', 'Compaction instructions must be text') }
    return requiredSessionActionAgent(host, expected)?.compact(customInstructions) ?? { ok: false, error: sessionActionChanged() }
  })

  handle('yan:compactionInfo', async (cwd: unknown, contextWindow: unknown) => {
    if (typeof cwd !== 'string' || !cwd.trim() || typeof contextWindow !== 'number') return null
    const cap = (await getSettings()).autoCompactTokens ?? DEFAULT_AUTO_COMPACT_TOKENS
    return compactionInfo(resolve(cwd), contextWindow, cap)
  })

  handle('yan:translateText', async (text: unknown) => {
    const settings = await getSettings()
    return translateText(text, { service: settings.translateService ?? 'bing', target: settings.translateTarget, model: settings.translateModel, piBin: settings.piBin })
  })
  handle('yan:cachedTitles', async () => cachedTitles())
  handle('yan:renameSession', async (name: string, expected: ExpectedRuntimeOwner) => requiredSessionActionAgent(host, expected)?.renameSession(name, expected.sessionId) ?? { ok: false, error: sessionActionChanged() })
  handle('yan:manualTitles', async () => manualTitles())
  handle('yan:setManualTitle', async (sessionId: string, name: string) =>
    setManualTitle(String(sessionId ?? ''), String(name ?? ''))
  )
  handle('yan:regenerateTitle', async (sessionId: string) => {
    const sid = String(sessionId ?? '').trim()
    if (!sid) return { ok: false, error: pick('缺少目标会话', 'Missing target session') }

    const live = host.runners()?.agentForSession(sid)
    if (live) return live.regenerateTitle()

    const session = await locateSession(sid)
    if (!session) return { ok: false, error: pick('找不到目标会话，可能已被删除', 'Target session not found; it may have been deleted') }

    const samples = await readTitleSamples(session.path)
    if (!samples.length) return { ok: false, error: pick('该会话没有可用的用户文字，已保留原标题', 'No usable user text in this session; kept the original title') }

    const manual = (await manualTitles())[sid]
    const settings = await getSettings()
    const slot = await boundCodex(sid)
    const selection = slot ? await readSessionSelection({ sessionFile: session.path, sessionId: sid }) : undefined
    if (slot && !selection?.model?.startsWith(`${slot}/`)) return { ok: false, error: pick('请打开会话重新选择账号', 'Open the session and select the account again') }
    const result = await generateTitle({
      sessionId: sid,
      ...(slot ? { model: selection?.model } : {}),
      samples,
      cwd: session.cwd || process.cwd(),
      piBin: settings.piBin,
      force: true,
      allowManual: !!manual,
      persist: !manual,
      instructions: settings.titleInstructions
    })
    if (!result?.title) return { ok: false, error: pick('标题生成失败，已保留原标题', 'Title generation failed; kept the original title') }
    if (!manual) host.push({ ch: 'session-title', payload: { sessionId: sid, title: result.title } })
    return { ok: true, title: result.title }
  })
  handle('yan:refreshTodos', async () => host.ac()?.refreshTodos() ?? [])
  rawHandle('yan:searchSessions', async (event, query: unknown, limit?: unknown) =>
    searchSessionText(typeof query === 'string' ? query.slice(0, 200) : '', typeof limit === 'number' ? limit : 30, `sender:${event.sender.id}`))
  handle('yan:resolveSessionLink', async (sessionId: unknown) => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!sid || !/^[A-Za-z0-9._-]{1,200}$/.test(sid)) return { exists: false as const }
    const settings = await getSettings()
    const all = await filterChainRepresentatives(await listSessionArchiveCandidates(settings.projects))
    let match = all.find((item) => item.id === sid)
    if (!match) {
      await host.sessionChains.load()
      const matchesSegment = (seg: { sessionId?: string; sessionFile: string }): boolean => {
        if (seg.sessionId === sid) return true
        const fileName = basename(seg.sessionFile)
        if (!fileName.toLowerCase().endsWith('.jsonl')) return false
        const stem = fileName.slice(0, -'.jsonl'.length)
        if (stem === sid) return true
        const sep = stem.lastIndexOf('_')
        return sep >= 0 && stem.slice(sep + 1) === sid
      }
      for (const item of all) {
        const chain = item.path ? host.sessionChains.chainOf(item.path) : undefined
        if (chain?.segments.some(matchesSegment)) {
          match = item
          break
        }
      }
    }
    if (!match?.path) return { exists: false as const }
    const titles = { ...(await cachedTitles().catch(() => ({}))), ...(await manualTitles().catch(() => ({}))) }
    const title = titles[match.id] || match.title || pick('未命名会话', 'Untitled session')
    return { exists: true as const, sessionId: match.id, path: match.path, title, ...(match.archivedAt ? { archived: true } : {}) }
  })
  handle('yan:listAllSessionRefs', async () => {
    const settings = await getSettings()
    const all = await filterChainRepresentatives(await listSessionArchiveCandidates(settings.projects))
    return all.map(({ id, path, cwd, projectId, archivedAt }) => ({ id, path, cwd, projectId, archivedAt }))
  })
  handle('yan:listSessions', async () => {
    const settings = await getSettings()
    const requested = Number(process.env.YAN_TEST_SESSION_LIST_LIMIT)
    const limit = Number.isInteger(requested) && requested > 200 && requested <= 1000 ? requested : 200
    const [sessions, worktrees] = await Promise.all([
      filterChainRepresentatives(await listSessions(limit, settings.projects)),
      host.sessionWorktrees?.().catch(() => []) ?? []
    ])
    if (!worktrees.length) return sessions
    const branches = new Map(worktrees.map((item) => [isolationCwdKey(item.cwd), item.branch]))
    return sessions.map((session) => {
      const worktreeBranch = branches.get(isolationCwdKey(session.cwd))
      return worktreeBranch ? { ...session, worktreeBranch } : session
    })
  })

  async function locateSession(sessionId: string): Promise<{ path: string; cwd: string } | undefined> {
    const layout = await getSessionLayout()
    const entry = layout.entries.find((item) => item.sessionId === sessionId)
    if (entry?.sessionFile && existsSync(entry.sessionFile)) return { path: entry.sessionFile, cwd: entry.cwd }
    const settings = await getSettings()
    const summary = (await listSessions(500, settings.projects)).find((item) => item.id === sessionId)
    return summary ? { path: summary.path, cwd: summary.cwd } : undefined
  }

  const sessionBusy = (sessionId: string): boolean => host.runners()?.sessionHasPendingWork(sessionId) ?? false

  function scheduleAutoArchiveSweep(): void {
    const sweep = async (): Promise<void> => {
      try {
        const settings = await getSettings()
        const days = effectiveAutoArchiveDays(settings)
        if (!days) return
        await runAutoArchiveSweep({
          sessions: await filterChainRepresentatives(await listSessionArchiveCandidates(settings.projects)),
          days,
          busyFiles: (host.runners()?.statuses() ?? []).map((runner) => runner.sessionFile),
          archive: async (ids) => {
            const changed = await archiveSessionsBatch(ids)
            if (changed) notifySessionsChanged(host)
            await closeBrowserForSessions(ids, { skip: sessionBusy })
            return changed
          }
        })
      } catch {
        return
      }
    }
    // 首轮避开启动时侧栏列表的首批读取
    const first = setTimeout(() => void sweep(), AUTO_ARCHIVE_FIRST_SWEEP_MS)
    first.unref?.()
    const timer = setInterval(() => void sweep(), AUTO_ARCHIVE_SWEEP_INTERVAL_MS)
    timer.unref?.()
  }
  const busySessionFiles = (): (string | undefined)[] => (host.runners()?.statuses() ?? []).map((runner) => runner.sessionFile)
  const compressNow = () => compressArchivedSessions({ busyFiles: busySessionFiles, ...(host.busySubagents ? { busySubagents: host.busySubagents } : {}) })
  function scheduleCompressionSweep(): void {
    const sweep = async (): Promise<void> => {
      try {
        if ((await getSettings()).compressArchivedSessions === false) return
        await compressNow()
      } catch {
        return
      }
    }
    const first = setTimeout(() => void sweep(), 2 * 60 * 1000)
    first.unref?.()
    const timer = setInterval(() => void sweep(), COMPRESS_SWEEP_INTERVAL_MS)
    timer.unref?.()
  }
  if (!isRestoredReadonly()) {
    scheduleAutoArchiveSweep()
    scheduleCompressionSweep()
    void resumeMagpieSync().catch(() => console.warn('Magpie session sync failed'))
  }
  handle('yan:archivedCompression', async (run: boolean) => (run === true ? compressNow() : archivedCompressionStatus()))

  async function setFlags(sessionId: string, flags: { archived?: boolean; pinned?: boolean; snoozedUntil?: number | null; markedUnread?: boolean }): Promise<{ ok: boolean; error?: string }> {
    const target = await locateSession(sessionId)
    if (!target) return { ok: false, error: pick('找不到这条会话', 'Session not found') }
    try {
      await setSessionFlags({ sessionId, sessionFile: target.path, cwd: target.cwd }, flags)
      if (flags.pinned !== undefined || flags.archived !== undefined) notifySessionsChanged(host)
      if (flags.archived === true) await closeBrowserForSessions([sessionId], { skip: sessionBusy })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  handle('yan:setSessionArchived', async (sessionId: string, archived: boolean) => setFlags(String(sessionId), { archived: archived === true }))
  handle('yan:setSessionPinned', async (sessionId: string, pinned: boolean) => setFlags(String(sessionId), { pinned: pinned === true }))
  handle('yan:setSessionSnoozed', async (sessionId: string, until: number | null) =>
    setFlags(String(sessionId), { snoozedUntil: typeof until === 'number' && Number.isFinite(until) && until > 0 ? until : null })
  )
  handle('yan:setSessionMarkedUnread', async (sessionId: string, marked: boolean) => setFlags(String(sessionId), { markedUnread: marked === true }))

  const peekSession = createSessionPreview(host.readHistoryWithArtifacts, host.historyPreviewVersion, host.readHistoryTail,
    path => !!host.runners()?.statuses().some(r => (r.running || r.waiting) && r.sessionFile && resolve(r.sessionFile).toLowerCase() === resolve(path).toLowerCase()))
  handle('yan:peekSession', async (path: string, opts?: PeekOptions) => {
    if (typeof path !== 'string' || !path) return null
    if (!(await isSessionFileInSessionsDir(path))) return null
    return peekSession(path, opts)
  })
}
