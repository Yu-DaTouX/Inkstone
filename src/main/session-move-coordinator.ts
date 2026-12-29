import { isAbsolute, resolve } from 'node:path'
import { pick } from '../shared/ui-lang'
import { withDenyFeedback, type ApprovalAnswer, type ApprovalRequest } from '../shared/approval'
import type { MainPush } from '../shared/ipc'
import { RuntimeRef } from '../shared/runs'
import type { PinnedSendTarget } from './ipc/agent-ipc'
import type { RunnerRegistry } from './runners'
import type { SessionHost } from './session-host'
import type { getSettings, patchSettings } from './settings'
import type { moveSessionLayout } from './session-layout'
import {
  beginSessionMove,
  movedSessionContinuationPrompt,
  restoreSessionHeaderCwd,
  rewriteSessionCwd,
  type SessionMoveAnswer,
  type SessionMoveLease,
  type SessionMovePrompt
} from './session-move'

export function normalizeCwdForIdentity(value: string): string {
  return value.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
}

interface SessionMoveJob {
  sessionId: string
  sessionFile: string
  target: string
  registry: RunnerRegistry
  origin: PinnedSendTarget
  continuation: (consume?: boolean) => boolean
  claimed?: boolean
}

export interface SessionMoveCoordinatorDeps {
  runners(): RunnerRegistry | null
  isShuttingDown(): boolean
  pinSendTarget(runId: string): PinnedSendTarget | null
  pinnedTargetMatches(pin: PinnedSendTarget): boolean
  validateCwd(cwd: unknown): Promise<{ ok: true; cwd: string } | { ok: false; error: string }>
  askApproval(
    request: Omit<ApprovalRequest, 'id' | 'createdAt' | 'revision' | 'phase'>
  ): Promise<ApprovalAnswer | 'timeout' | null>
  sessionHost(): SessionHost
  push(msg: MainPush): void
  pushRunners(): void
  reportError(scope: string, error: unknown): void
  getSettings: typeof getSettings
  patchSettings: typeof patchSettings
  moveSessionLayout: typeof moveSessionLayout
  beginSessionMove?: typeof beginSessionMove
  rewriteSessionCwd?: typeof rewriteSessionCwd
  restoreSessionHeaderCwd?: typeof restoreSessionHeaderCwd
  now?: () => number
  wait?: (ms: number) => Promise<void>
}

export class SessionMoveCoordinator {
  readonly pending = new Map<string, SessionMoveJob>()

  constructor(private readonly deps: SessionMoveCoordinatorDeps) {}

  async requestMove(request: SessionMovePrompt): Promise<SessionMoveAnswer> {
    const key = normalizeCwdForIdentity(request.sessionFile)
    const registry = this.deps.runners()
    const hit = registry?.statuses().find(
      (status) => !!status.sessionFile && normalizeCwdForIdentity(status.sessionFile) === key
    )
    const origin = hit ? this.deps.pinSendTarget(hit.id) : null
    if (!registry || !origin || origin.sessionId !== request.sessionId) {
      return { decision: 'invalid', message: pick('来源会话已变化，没有移动。', 'Source session changed; nothing was moved.') }
    }
    if (this.pending.has(key)) {
      return { decision: 'invalid', message: pick('这条会话已有待完成的移动，请勿重复请求。', 'This session already has a pending move; please do not request it again.') }
    }
    const job: SessionMoveJob = {
      sessionId: request.sessionId,
      sessionFile: request.sessionFile,
      target: request.dir,
      registry,
      origin,
      continuation: origin.agent.captureSessionMoveContinuation()
    }
    this.pending.set(key, job)
    let scheduled = false
    try {
      const checked = await this.deps.validateCwd(
        isAbsolute(request.dir) ? request.dir : resolve(request.cwd || process.cwd(), request.dir)
      )
      if (!checked.ok) return { decision: 'invalid', message: pick(`${checked.error}。会话留在当前文件夹。`, `${checked.error}. Session remains in the current folder.`) }
      const target = (job.target = checked.cwd)
      if (normalizeCwdForIdentity(target) === normalizeCwdForIdentity(request.cwd)) {
        return { decision: 'same', target, message: pick('会话已经在这个文件夹里，不需要移动。', 'Session is already in this folder; no move needed.') }
      }
      const choice = await this.deps.askApproval({
        kind: 'move',
        tool: 'session',
        title: pick('允许把这次会话移到另一个文件夹？', 'Allow moving this session to another folder?'),
        detail: target,
        reasons: [
          ...(request.reason ? [request.reason] : []),
          pick('本轮正常结束后切换并继续尚未完成的原任务：对话保留，后续命令在新目录运行；人工停止或失败时不自动继续。', 'Switches after this turn finishes normally and continues the unfinished task: history stays intact, future commands run in the new folder; does not auto-continue on manual stop or failure.')
        ],
        cwd: request.cwd,
        canRemember: false
      })
      const chosen = choice && choice !== 'timeout' ? choice : null
      if (chosen?.choice !== 'once' && chosen?.choice !== 'remember') {
        return {
          decision: chosen?.choice === 'deny' ? 'denied' : 'no-answer',
          target,
          ...(chosen?.feedback ? { feedback: chosen.feedback } : {}),
          message:
            chosen?.choice === 'deny'
              ? withDenyFeedback(pick('用户拒绝移动，继续在当前文件夹工作。', 'Move denied by user; continuing in the current folder.'), chosen.feedback)
              : pick('没有得到答复，会话留在当前文件夹。', 'No response received; session remains in the current folder.')
        }
      }
      if (this.deps.runners() !== registry || !this.deps.pinnedTargetMatches(origin)) {
        return { decision: 'invalid', target, message: pick('批准期间来源会话已变化，没有移动。', 'Source session changed during approval; nothing was moved.') }
      }
      scheduled = true
      void this.moveWhenIdle(job)
        .catch((error) => this.deps.reportError('session-move', error))
        .finally(() => {
          if (this.pending.get(key) === job) this.pending.delete(key)
        })
      return {
        decision: 'approved',
        target,
        message: pick(`已批准：本轮结束后，会话的工作目录切换到 ${target}。请用一两句话说明下一步并结束本轮；正常收尾后宿主会在新目录自动续接一次，不要在当前目录继续操作。人工停止或失败时不会自动续接。`, `Approved: after this turn finishes, the session working directory switches to ${target}. Summarize the next step in a sentence or two and finish this turn; the host will auto-continue once in the new folder after a normal finish. Do not continue working in the current folder.`)
      }
    } finally {
      if (!scheduled && this.pending.get(key) === job) this.pending.delete(key)
    }
  }

  private async continueMoved(
    job: SessionMoveJob,
    projectId?: string
  ): Promise<{ continued: boolean; continuationError?: string }> {
    try {
      if (this.deps.isShuttingDown() || this.deps.runners() !== job.registry || !job.continuation(true)) {
        throw new Error(pick('原回合已停止、失败或失效，未自动继续', 'Original turn stopped, failed, or expired; did not auto-continue'))
      }
      const scope = projectId ? 'project' : 'global'
      const selected = await job.registry.select({
        sessionFile: job.sessionFile,
        sessionId: job.sessionId,
        cwd: job.target,
        projectId,
        scope,
        activate: false
      })
      if (!selected.ok || !selected.id) throw new Error(selected.error ?? pick('无法在新目录恢复会话', 'Could not restore session in the new folder'))
      const pin = this.deps.pinSendTarget(selected.id)
      const fresh = pin?.agent.captureSessionMoveContinuation()
      const selectedRuntime = {
        runId: selected.runId ?? selected.id,
        generation: selected.generation,
        sessionId: selected.sessionId
      }
      const current = (): boolean =>
        !this.deps.isShuttingDown() &&
        this.deps.runners() === job.registry &&
        !!pin &&
        this.deps.pinnedTargetMatches(pin) &&
        RuntimeRef.matches(pin, selectedRuntime, 'envelope') &&
        pin.sessionId === job.sessionId &&
        normalizeCwdForIdentity(pin.agent.getState()?.cwd ?? '') === normalizeCwdForIdentity(job.target) &&
        job.continuation(true) &&
        fresh?.() === true
      if (!pin || !current()) throw new Error(pick('恢复目标已变化，未自动继续', 'Restore target changed; did not auto-continue'))
      const host = this.deps.sessionHost()
      await host.rememberRunnerSession(selected, { cwd: job.target, projectId, scope })
      if (!current()) throw new Error(pick('恢复期间会话已停止或变化，未自动继续', 'Session stopped or changed during restore; did not auto-continue'))
      const guard = job.registry.guardExecute(selected.id)
      if (!guard.ok) throw new Error(guard.error)
      const sent = await pin.agent.send(movedSessionContinuationPrompt(job.target))
      if (!sent.ok) throw new Error(sent.error ?? pick('续接指令没有发出', 'Continuation prompt could not be sent'))
      void host.pushRunnerSnapshot(selected.id)
      return { continued: true }
    } catch (error) {
      return { continued: false, continuationError: error instanceof Error ? error.message : String(error) }
    }
  }

  async moveWhenIdle(job: SessionMoveJob): Promise<void> {
    const key = normalizeCwdForIdentity(job.sessionFile)
    if (this.pending.get(key) !== job || job.claimed) return
    job.claimed = true
    let lease: SessionMoveLease | null = null
    let stopped = false
    let headerCwd: string | undefined
    let failure: string | undefined
    const now = this.deps.now ?? (() => Date.now())
    const wait = this.deps.wait ?? ((ms: number) => new Promise<void>((resolveNext) => setTimeout(resolveNext, ms)))
    const readSettings = this.deps.getSettings
    const writeSettings = this.deps.patchSettings
    const updateLayout = this.deps.moveSessionLayout
    const beginMove = this.deps.beginSessionMove ?? beginSessionMove
    const rewriteCwd = this.deps.rewriteSessionCwd ?? rewriteSessionCwd
    const restoreCwd = this.deps.restoreSessionHeaderCwd ?? restoreSessionHeaderCwd
    try {
      const deadline = now() + 30 * 60_000
      for (;;) {
        if (this.deps.isShuttingDown() || this.deps.runners() !== job.registry || !this.deps.pinnedTargetMatches(job.origin)) {
          throw new Error(pick('来源会话已关闭或变化，没有移动', 'Source session closed or changed; nothing was moved'))
        }
        const state = job.origin.agent.getState()
        const queued = (state?.pendingMessageCount ?? 0) > 0
        if (
          !state?.isAgentRunning &&
          !state?.isStreaming &&
          !state?.isCompacting &&
          !(job.origin.agent.hasRunningBash?.() ?? false) &&
          !queued &&
          job.origin.agent.getPendingUiCount() === 0
        ) {
          break
        }
        if (now() > deadline) throw new Error(pick('等这一轮结束超时，会话没有移动', 'Timed out waiting for the turn to finish; nothing was moved'))
        await wait(500)
      }
      const resume = job.continuation()
      lease = beginMove(job.sessionFile)
      if (!lease) {
        throw new Error(pick('这条会话已有正在进行的移动，没有移动', 'This session is already being moved; nothing was moved'))
      }
      await job.registry.stopOne(job.origin.runId)
      stopped = !job.origin.agent.running
      if (this.deps.isShuttingDown() || job.origin.agent.running) {
        throw new Error(pick('原会话进程未安全关闭，没有改写会话文件', 'Original session process did not stop safely; session file was not modified'))
      }
      const { previousCwd } = await rewriteCwd(job.sessionFile, job.target, lease)
      headerCwd = previousCwd
      let settings = await readSettings()
      const before = settings
      const projectOf = (current: typeof settings) =>
        current.projects.find((p) => !p.archived && normalizeCwdForIdentity(p.cwd) === normalizeCwdForIdentity(job.target))
      const previousProjectId =
        before.projects.find((p) => normalizeCwdForIdentity(p.cwd) === normalizeCwdForIdentity(headerCwd ?? ''))?.id ?? null
      try {
        if (!projectOf(settings)) {
          settings = await writeSettings({ recentCwds: [job.target, ...(settings.recentCwds ?? [])] })
        }
        await updateLayout(
          { sessionId: job.sessionId, sessionFile: job.sessionFile, cwd: job.target },
          projectOf(settings)?.id ?? null
        )
      } catch (error) {
        const rollbackCwd = headerCwd ?? job.origin.agent.getState()?.cwd ?? ''
        const restored = await restoreCwd(job.sessionFile, rollbackCwd, lease)
        if (settings !== before) await writeSettings({ recentCwds: before.recentCwds }).catch(() => undefined)
        await updateLayout(
          { sessionId: job.sessionId, sessionFile: job.sessionFile, cwd: rollbackCwd },
          previousProjectId
        ).catch(() => undefined)
        headerCwd = rollbackCwd
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(
          restored
            ? pick(`保存会话位置失败，已回滚会话文件：${reason}`, `Could not save the session location; the session file was rolled back: ${reason}`)
            : pick(`保存会话位置失败，会话文件回滚失败：${reason}`, `Could not save the session location, and rolling the session file back failed: ${reason}`)
        )
      }
      const continuation = resume
        ? await this.continueMoved(job, projectOf(settings)?.id)
        : { continued: false, continuationError: pick('原回合已停止、失败或有新的输入，未自动继续', 'Original turn stopped, failed, or received new input; did not auto-continue') }
      this.deps.push({
        ch: 'session-moved',
        payload: { sessionId: job.sessionId, sessionFile: job.sessionFile, cwd: job.target, ok: true, ...continuation }
      })
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
      if (stopped && !this.deps.isShuttingDown() && this.deps.runners() === job.registry) {
        const reopened = await job.registry.select({
          sessionFile: job.sessionFile,
          cwd: headerCwd ?? job.origin.agent.getState()?.cwd ?? ''
        })
        if (!reopened.ok && reopened.error) {
          failure = pick(`${failure}；重新打开原会话失败：${reopened.error}`, `${failure}; reopening the original session failed: ${reopened.error}`)
        }
      }
      this.deps.push({
        ch: 'session-moved',
        payload: { sessionId: job.sessionId, sessionFile: job.sessionFile, cwd: job.target, ok: false, error: failure }
      })
    } finally {
      lease?.release()
      this.deps.pushRunners()
    }
  }
}
