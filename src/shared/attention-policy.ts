import type { SoundEvent, SoundSettings } from './ipc'

type SoundLike = Partial<Pick<SoundSettings, 'enabled' | 'notifications' | 'events' | 'popups'>> | null | undefined

const EVENTS: readonly SoundEvent[] = ['done', 'question', 'error']

/** 这个事件是否响提示音：只看提示音总开关和该事件的声音开关 */
export function soundOn(sound: SoundLike, event: SoundEvent): boolean {
  return sound?.enabled === true && sound.events?.[event] !== false
}

/** 这个事件是否弹系统通知：只看系统通知总开关和该事件的弹窗开关，与提示音无关 */
export function popupOn(sound: SoundLike, event: SoundEvent): boolean {
  return sound?.notifications !== false && sound?.popups?.[event] !== false
}

/**
 * 旧设置没有逐事件的弹窗开关。旧规则是：提问只看系统通知总开关，完成和出错还要提示音与事件开关都开着。
 * 迁移时原来能弹的保持能弹；完成、出错按事件开关取值，所以只因提示音关着而收不到的通知会恢复。
 */
export function migratePopups(raw: unknown, events: Record<SoundEvent, boolean>): Record<SoundEvent, boolean> {
  const given = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  const out = {} as Record<SoundEvent, boolean>
  for (const event of EVENTS) {
    const value = given?.[event]
    out[event] = typeof value === 'boolean' ? value : event === 'question' ? true : events[event]
  }
  return out
}
