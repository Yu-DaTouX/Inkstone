import { CODEX, codexNumber } from '../shared/codex-provider'
import type { ModelChoice } from '../shared/model-selection'
import { pick } from '../shared/ui-lang'

export async function applyRememberedModel(agent: {
  getState(): { model?: Pick<ModelChoice, 'provider' | 'id'> | null } | null
  listModels(): Promise<Array<Pick<ModelChoice, 'provider' | 'id'>>>
  setModel(provider: string, id: string): Promise<{ ok: boolean; error?: string }>
}, model?: ModelChoice): Promise<{ ok: boolean; error?: string }> {
  if (!model) return { ok: true }
  const models = await agent.listModels()
  if (!models.some(m => (m.provider === model.provider || (model.provider === CODEX && codexNumber(m.provider))) && m.id === model.id)) {
    return { ok: false, error: pick(`上次使用的模型 ${model.provider}/${model.id} 当前不可用，请重新选择模型后新建会话。`, `The last used model ${model.provider}/${model.id} is unavailable; pick a model and start a new session.`) }
  }
  const current = agent.getState()?.model
  if (current?.provider === model.provider && current.id === model.id) return { ok: true }
  return agent.setModel(model.provider, model.id)
}

// 还没落盘的空会话在运行实例刷新后由 pi 重新新建，模型和思考档会回到默认；把刷新前界面上选好的带过去。
export async function restoreUnsavedSelection(agent: {
  getState(): { model?: Pick<ModelChoice, 'provider' | 'id'> | null; thinkingLevel?: string; availableThinkingLevels?: string[] } | null
  listModels(): Promise<Array<Pick<ModelChoice, 'provider' | 'id'>>>
  setModel(provider: string, id: string): Promise<{ ok: boolean; error?: string }>
  setThinking(level: string): Promise<{ ok: boolean; error?: string }>
}, before: { unsaved: boolean; model?: Pick<ModelChoice, 'provider' | 'id'>; thinkingLevel?: string }, skipProvider?: string): Promise<void> {
  if (!before.unsaved || !before.model || before.model.provider === skipProvider) return
  const current = agent.getState()?.model
  if (current?.provider !== before.model.provider || current.id !== before.model.id) {
    const model = await applyRememberedModel(agent, { provider: before.model.provider, id: before.model.id })
    if (!model.ok) return
  }
  const state = agent.getState()
  const level = before.thinkingLevel
  const levels = state?.availableThinkingLevels ?? []
  if (!level || state?.thinkingLevel === level || (levels.length > 0 && !levels.includes(level))) return
  await agent.setThinking(level)
}
