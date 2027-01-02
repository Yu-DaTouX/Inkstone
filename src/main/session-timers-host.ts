import { readFileSync } from 'node:fs'
import type { MainPush } from '../shared/ipc'
import { buildTimerNotice, type SessionTimer } from '../shared/session-timer'
import { atomicWriteFileSync } from './atomic-write'
import { quotaResumes } from './quota-resume-link'
import { withRemoteSession } from './remote-host'
import { SessionTimers, type TimerDelivery } from './session-timers'
import { bindSessionTimers } from './session-timers-link'

/** 送进会话：没开着就在后台打开，正在跑就插进当前这一轮，空闲就开新一轮 */
export async function deliverTimers(sessionId: string, timers: readonly SessionTimer[], has: (id: string) => boolean): Promise<TimerDelivery> {
  // 额度用完在等自动续跑：那边恢复后会先开工，到时再插进去
  if (quotaResumes?.view(sessionId)) return 'wait'
  let outcome: TimerDelivery = 'retry'
  const result = await withRemoteSession(sessionId, async (agent, _run, summary, generation, current) => {
    if (summary.archivedAt) {
      outcome = 'gone'
      return { ok: false }
    }
    // 上次发出后砚就退出、或回执超时：会话里已经有的不再送一遍
    const texts = (await agent.getMessages({ includeStreaming: true })).filter((message) => message.role === 'user').map((message) => message.text)
    const rest = timers.filter((timer) => has(timer.id) && !texts.some((text) => text.includes(timer.id)))
    if (!rest.length) {
      outcome = 'sent'
      return { ok: true }
    }
    const state = agent.getState()
    if (!current() || !state || state.isCompacting) {
      outcome = 'wait'
      return { ok: false }
    }
    const text = buildTimerNotice(rest, Date.now())
    const sent = state.isAgentRunning || state.isStreaming
      ? await agent.steer(text, undefined, generation)
      : await agent.send(text, undefined, 'followUp', undefined, generation)
    if (sent.ok) outcome = 'sent'
    return sent
  })
  // 同目录的另一个会话正忙、运行实例刚换过等：等空出来
  return outcome === 'retry' && !result.ok && result.status === 409 ? 'wait' : outcome
}

export function createTimerHost(file: string, deps: { push(msg: MainPush): void; isStopped(sessionId: string): boolean; userSpoke(sessionId: string): void; changed(): void; error(error: unknown): void }) {
  const service = new SessionTimers({
    save: (json) => atomicWriteFileSync(file, json, { durable: true }),
    publish: (payload) => {
      deps.push({ ch: 'session-timers', payload })
      deps.changed()
    },
    isStopped: deps.isStopped,
    deliver: deliverTimers,
    error: deps.error
  })
  return {
    service,
    start() {
      bindSessionTimers(service)
      try { service.load(readFileSync(file, 'utf8')) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') deps.error(error) }
    },
    command(action: string, id: string | undefined): boolean {
      if (action === 'sync') {
        deps.push({ ch: 'session-timers', payload: service.snapshot() })
        return true
      }
      const timer = service.snapshot().find((item) => item.id === id)
      if (!timer) return false
      if (action === 'cancel') return service.cancel(timer.id)
      if (action !== 'now') return false
      // 点「现在继续」等于用户回来发话，之前按过的停止不再拦着
      deps.userSpoke(timer.sessionId)
      return service.fireNow(timer.id)
    }
  }
}
