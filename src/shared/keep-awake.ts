export interface KeepAwakeInput {
  working: boolean
  onBattery: boolean
  always?: boolean
  whileWorking?: boolean
  onBatteryAllowed?: boolean
}

export interface KeepAwakeWork {
  sessions: readonly { running: boolean }[]
  runningSubagents: number
  quotaWaiting: boolean
  timerWaiting: boolean
}

// 等额度、等计时器时会话已停下，但继续靠本机触发，电脑睡了就不会按时
export function hasKeepAwakeWork(work: KeepAwakeWork): boolean {
  return work.quotaWaiting || work.timerWaiting || work.runningSubagents > 0 || work.sessions.some((session) => session.running)
}

export function shouldKeepAwake(input: KeepAwakeInput): boolean {
  if (input.onBattery && input.onBatteryAllowed === false) return false
  return input.always === true || (input.working && input.whileWorking !== false)
}

export const KEEP_AWAKE_RELEASE_MS = 30_000
