import { activeSpeed, fastModeSupported, sessionSpeed, type SpeedMode } from '../../../../shared/fast-mode'
import type { Store } from '../../state/store'

type ModelView = Pick<Store, 'session' | 'pendingActivation' | 'sessions' | 'peekedSessionId'>

/** 未启动的会话没有 session，模型从激活时要恢复的选择或会话列表里取 */
export function previewModelRef(s: ModelView): string {
  return s.session ? '' : s.pendingActivation?.selection?.model ?? s.sessions.find((item) => item.id === s.peekedSessionId)?.model ?? ''
}

export interface ComposerSpeedView {
  sessionId: string | undefined
  isPending: boolean
  supported: boolean
  ultrafastSupported: boolean
  speed: SpeedMode
}

export function selectComposerSpeed(s: ModelView & Pick<Store, 'peekedPath' | 'settings'>): ComposerSpeedView {
  const sessionId = s.peekedSessionId ?? (s.peekedPath ? undefined : s.session?.sessionId)
  const isPending = !sessionId || sessionId.startsWith('pending:')
  const ref = previewModelRef(s)
  const split = ref.indexOf('/')
  const model = s.session?.model ?? (split > 0 ? { provider: ref.slice(0, split), id: ref.slice(split + 1) } : undefined)
  const saved = isPending ? s.settings?.defaultSessionSpeed : sessionSpeed(s.settings?.sessionSpeeds, sessionId)
  // 极速要问运行中的 pi 才能确认；未启动时只认已经保存为极速的会话，免得把它显示成标准
  const ultrafastSupported = s.session ? s.session.model?.ultrafastSupported === true : saved === 'ultrafast'
  return {
    sessionId,
    isPending,
    supported: fastModeSupported(model) && (!s.peekedPath || !!sessionId),
    ultrafastSupported,
    speed: activeSpeed(saved, ultrafastSupported)
  }
}
