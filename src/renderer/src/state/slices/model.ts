import { modelKeyOf } from '../../../../shared/model-capabilities'
import { uiText } from '../../i18n/ui-text'
import { isCapabilityResponseStale } from '../capability-request'
import { keepRef } from '../stable-ref'
import { coalesce } from '../../lib/coalesce'
import { sessionRuntimeKey, updateSessionRuntime } from '../session-runtime'
import type { Store } from '../store'
import { sessionSettingKey, trackSessionSetting } from '../session-setting-changes'
import { runtimeForState, sessionActionTarget } from './runtime'
import { piCall, pushNotice, type SliceContext } from './shared'

function readCommandUse(): Record<string, number> {
  try {
    const raw = localStorage.getItem('yan.cmdUse')
    const j = raw ? (JSON.parse(raw) as unknown) : null
    if (!j || typeof j !== 'object') return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(j as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

let capabilityRequestSeq = 0

let commandRequestSeq = 0

export type ModelSlice = Pick<Store, 'models' | 'modelsLoadedFor' | 'thinkingLevels' | 'commands' | 'commandsAt' | 'authProviders' | 'authRevision' | 'commandUse' | 'autoRetryEnabled' | 'loadAuthProviders' | 'reloadModels' | 'reloadCommands' | 'markCommandUsed' | 'setModel' | 'setThinking' | 'setAutoCompaction' | 'setAutoRetry' | 'setSteeringMode' | 'setFollowUpMode' | 'abortRetry' | 'cycleModel' | 'cycleModelBack' | 'cycleThinking'>

export function createModelSlice({ set, get }: SliceContext): ModelSlice {
  const loadAuthProviders = coalesce(async () => {
    const list = await window.yan.authProviders()
    set({ authProviders: Array.isArray(list) ? list : [] })
  })
  return {
  models: [],
  modelsLoadedFor: undefined,
  thinkingLevels: [],
  commands: [],
  commandsAt: 0,
  authProviders: [],
  authRevision: 0,
  commandUse: readCommandUse(),
  autoRetryEnabled: true,
  loadAuthProviders,
  reloadModels: async () => {
    const request = ++capabilityRequestSeq
    const initial = get()
    const runnerId = initial.activeRunnerId
    const sessionId = initial.session?.sessionId
    const runtime = runtimeForState(initial)
    try {
      const [models, thinkingLevels] = await Promise.all([
        window.yan.listModels(),
        window.yan.listThinkingLevels()
      ])
      const current = get()
      if (request !== capabilityRequestSeq) return
      const currentRuntime = runtimeForState(current) ?? runtime
      if (
        isCapabilityResponseStale(
          { runnerId, sessionId, generation: runtime?.generation },
          { runnerId: current.activeRunnerId, sessionId: current.session?.sessionId, generation: currentRuntime?.generation }
        )
      ) {
        return
      }
      const nextModels = Array.isArray(models) ? keepRef(current.models, models) : current.models
      const session = current.session
      const authoritative = session?.thinkingLevelsStatus === 'known' || session?.thinkingLevelsStatus === 'unsupported'
      const nextLevels = authoritative && session.availableThinkingLevels ? keepRef(current.thinkingLevels, session.availableThinkingLevels)
        : modelKeyOf(initial.session?.model) === modelKeyOf(session?.model)
          ? (Array.isArray(thinkingLevels) ? keepRef(current.thinkingLevels, thinkingLevels) : current.thinkingLevels)
          : current.thinkingLevels
      const runtimeEntry = currentRuntime ? current.sessionRuntimes[sessionRuntimeKey(currentRuntime)] : undefined
      const stableModels = runtimeEntry ? keepRef(runtimeEntry.models, nextModels) : nextModels
      const stableLevels = runtimeEntry ? keepRef(runtimeEntry.thinkingLevels, nextLevels) : nextLevels
      const runtimeUnchanged =
        !!runtimeEntry &&
        runtimeEntry.models === stableModels &&
        runtimeEntry.thinkingLevels === stableLevels &&
        runtimeEntry.runtime.generation === currentRuntime?.generation
      set({
        models: nextModels,
        modelsLoadedFor: Array.isArray(models) ? sessionId : current.modelsLoadedFor,
        thinkingLevels: nextLevels,
        ...(currentRuntime && !runtimeUnchanged
          ? {
              sessionRuntimes: updateSessionRuntime(current.sessionRuntimes, currentRuntime, {
                models: stableModels,
                thinkingLevels: stableLevels
              })
            }
          : {})
      })
    } catch {
    }
  },
  reloadCommands: async () => {
    const request = ++commandRequestSeq
    const initial = get()
    const runnerId = initial.activeRunnerId
    const sessionId = initial.session?.sessionId
    const runtime = runtimeForState(initial)
    try {
      const commands = await window.yan.listCommands()
      const current = get()
      if (request !== commandRequestSeq) return
      const currentRuntime = runtimeForState(current) ?? runtime
      if (
        isCapabilityResponseStale(
          { runnerId, sessionId, generation: runtime?.generation },
          { runnerId: current.activeRunnerId, sessionId: current.session?.sessionId, generation: currentRuntime?.generation }
        )
      ) {
        return
      }
      const nextCommands = Array.isArray(commands) ? keepRef(current.commands, commands) : current.commands
      const runtimeEntry = currentRuntime ? current.sessionRuntimes[sessionRuntimeKey(currentRuntime)] : undefined
      const stableCommands = runtimeEntry ? keepRef(runtimeEntry.commands, nextCommands) : nextCommands
      set({
        commands: nextCommands,
        commandsAt: Date.now(),
        ...(currentRuntime && !(runtimeEntry && runtimeEntry.commands === stableCommands && runtimeEntry.runtime.generation === currentRuntime.generation)
          ? {
              sessionRuntimes: updateSessionRuntime(current.sessionRuntimes, currentRuntime, {
                commands: stableCommands
              })
            }
          : {})
      })
    } catch {
    }
  },
  markCommandUsed: (name) => {
    const next = { ...get().commandUse, [name]: (get().commandUse[name] ?? 0) + 1 }
    set({ commandUse: next })
    try {
      localStorage.setItem('yan.cmdUse', JSON.stringify(next))
    } catch {
    }
  },
  setModel: (provider, id, quiet = false) => trackSessionSetting(sessionSettingKey(get()), (async () => {
    const target = await sessionActionTarget(get)
    if (!target) return { ok: false, error: uiText('state.error.sessionNotActivated') }
    const res = await piCall(() => window.yan.setModel(provider, id, target.expected))
    if (!res.ok) {
      if (!quiet) set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.setModelFailed')) })
      return res
    }
    if (!target.current()) return { ok: false, error: uiText('state.error.sessionSwitchedCommandSkipped') }
    if (provider === 'antigravity') return res
    const selected = (get().models ?? []).find(m => m.provider === provider && m.id === id)
    try { await get().patchSettings({ lastMainModel: { provider, id, name: selected?.name } }) }
    catch (error) { return { ok: false, error: uiText('state.error.modelPrefSaveFailed', { error: String(error) }) } }
    return res
  })()),
  setThinking: (level) => trackSessionSetting(sessionSettingKey(get()), (async () => {
    try {
      const target = await sessionActionTarget(get)
      if (!target) return
      const res = await window.yan.setThinking(level, target.expected)
      if (!res.ok && target.current()) get().notify('error', res.error ?? uiText('state.error.cannotSwitchThinking'))
    } catch {
      set({ notices: pushNotice(get().notices, 'error', uiText('state.error.cannotSwitchThinking')) })
    }
  })()),
  setAutoCompaction: async (on) => {
    const res = await piCall(() => window.yan.setAutoCompaction(on))
    if (!res.ok) {
      set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.settingFailed')) })
    }
  },
  setAutoRetry: async (on) => {
    const res = await piCall(() => window.yan.setAutoRetry(on))
    if (!res.ok) {
      set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.settingFailed')) })
    } else {
      set({ autoRetryEnabled: on })
    }
  },
  setSteeringMode: async (mode) => {
    const res = await piCall(() => window.yan.setSteeringMode(mode))
    if (!res.ok) set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.settingFailed')) })
  },
  setFollowUpMode: async (mode) => {
    const res = await piCall(() => window.yan.setFollowUpMode(mode))
    if (!res.ok) set({ notices: pushNotice(get().notices, 'error', res.error ?? uiText('state.error.settingFailed')) })
  },
  abortRetry: async () => {
    const target = await sessionActionTarget(get)
    if (!target) return
    try {
      await window.yan.abortRetry(target.expected)
    } catch {
      set({ notices: pushNotice(get().notices, 'error', uiText('state.error.commandFailed')) })
    }
  },
  cycleModel: async () => {
    const target = await sessionActionTarget(get)
    if (!target) return
    const res = await piCall(() => window.yan.cycleModel(target.expected))
    if (!target.current()) return
    if (!res.ok) set({ notices: pushNotice(get().notices, 'info', res.error ?? uiText('state.error.cannotSwitchModel')) })
    else if (res.to) set({ notices: pushNotice(get().notices, 'info', uiText('state.notice.modelSwitched', { model: res.to })) })
  },
  cycleModelBack: async () => {
    const target = await sessionActionTarget(get)
    if (!target) return
    const res = await piCall(() => window.yan.cycleModelBack(target.expected))
    if (!target.current()) return
    if (!res.ok) set({ notices: pushNotice(get().notices, 'info', res.error ?? uiText('state.error.cannotSwitchModel')) })
    else if (res.to) set({ notices: pushNotice(get().notices, 'info', uiText('state.notice.modelSwitched', { model: res.to })) })
  },
  cycleThinking: async () => {
    const target = await sessionActionTarget(get)
    if (!target) return
    const res = await piCall(() => window.yan.cycleThinking(target.expected))
    if (!target.current()) return
    if (!res.ok) set({ notices: pushNotice(get().notices, 'info', res.error ?? uiText('state.error.cannotSwitchThinking')) })
  },
  }
}
