import { sessionSpeed, withSessionSpeed, type FastMode } from '../shared/fast-mode'
import { pick } from '../shared/ui-lang'
import type { AgentController } from './agent'
import { getSettings, updateSettings } from './settings'

const changing = new Set<string>()

export async function setSessionSpeed(id: string, mode: FastMode, agent?: AgentController, current = () => true) {
  if (!id || changing.has(id)) throw new Error(pick('正在切换速度，请稍后重试', 'Speed change in progress. Retry shortly'))
  changing.add(id)
  const matches = () => current() && (!agent || agent.getState()?.sessionId === id)
  const changed = () => new Error(pick('目标会话或模型已变化', 'Target session or model changed'))
  try {
    if (!matches()) throw changed()
    if (agent) {
      const result = await agent.setProviderConfig({ fastMode: mode })
      if (!result.ok) throw new Error(result.error || pick('切换速度失败', 'Speed change failed'))
    }
    try {
      return await updateSettings((settings) => {
        if (!matches()) throw changed()
        return { sessionSpeeds: withSessionSpeed(settings.sessionSpeeds, id, mode) }
      })
    } catch (error) {
      const previous = sessionSpeed((await getSettings()).sessionSpeeds, id)
      if (agent?.getState()?.sessionId === id) await agent.setProviderConfig({ fastMode: previous }).catch(() => undefined)
      throw error
    }
  } finally {
    changing.delete(id)
  }
}
