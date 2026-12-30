export interface ShutdownStep {
  name: string
  run: () => unknown
  timeoutMs?: number
}

export interface ShutdownOutcome {
  name: string
  ok: boolean
  timedOut?: boolean
  error?: unknown
}

export interface ShutdownOptions {
  defaultTimeoutMs?: number
  totalTimeoutMs?: number
}

export const DEFAULT_STEP_TIMEOUT_MS = 30_000
export const DEFAULT_TOTAL_TIMEOUT_MS = 90_000
const MIN_STEP_TIMEOUT_MS = 500

let activeRun: Promise<ShutdownOutcome[]> | undefined
const pendingWrites = new Set<Promise<unknown>>()
let writeFailure: { error: unknown } | undefined

// 仅记录真实落盘失败，供退出前更新预检阻断安装。
export function recordPendingWriteFailure(error: unknown): void {
  if (activeRun) writeFailure ??= { error }
}

// 跟踪整笔在途事务的排空，不把业务校验/冲突拒绝当成写盘失败；真实写盘阶段另由 trackPendingWrite/recordPendingWriteFailure 记录。
export function trackPendingTransaction<T>(task: Promise<T>): Promise<T> {
  pendingWrites.add(task)
  const settled = (): void => { pendingWrites.delete(task) }
  void task.then(settled, settled)
  return task
}

// 跟踪整笔纯写盘操作，既等待排空，又在退出期间失败时记录写盘失败。
export function trackPendingWrite<T>(task: Promise<T>): Promise<T> {
  pendingWrites.add(task)
  const settled = (): void => { pendingWrites.delete(task) }
  void task.then(settled, error => {
    recordPendingWriteFailure(error)
    settled()
  })
  return task
}

async function drainWrites(): Promise<void> {
  while (pendingWrites.size) await Promise.allSettled(pendingWrites)
  if (writeFailure) throw writeFailure.error
}

function reportTimeout(name: string, limitMs: number): void {
  try {
    console.warn(`[shutdown] 步骤「${name}」超过 ${limitMs < 1000 ? `${limitMs} 毫秒` : `${(limitMs / 1000).toFixed(1)} 秒`}未完成，跳过该步骤继续清理`)
  } catch {
  }
}

async function runStep(step: ShutdownStep, limitMs: number): Promise<ShutdownOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<ShutdownOutcome>((resolve) => {
    timer = setTimeout(() => {
      reportTimeout(step.name, limitMs)
      resolve({ name: step.name, ok: false, timedOut: true })
    }, limitMs)
  })
  const work = (async (): Promise<ShutdownOutcome> => {
    try {
      await step.run()
      return { name: step.name, ok: true }
    } catch (error) {
      return { name: step.name, ok: false, error }
    }
  })()
  try {
    return await Promise.race([work, deadline])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function runAll(
  steps: ShutdownStep[],
  report: ((outcome: ShutdownOutcome) => void) | undefined,
  options: ShutdownOptions | undefined
): Promise<ShutdownOutcome[]> {
  const defaultTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS
  const deadline = Date.now() + (options?.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS)
  const outcomes: ShutdownOutcome[] = []
  const run = async (step: ShutdownStep): Promise<void> => {
    const limitMs = Math.min(step.timeoutMs ?? defaultTimeoutMs, Math.max(MIN_STEP_TIMEOUT_MS, deadline - Date.now()))
    const outcome = await runStep(step, limitMs)
    outcomes.push(outcome)
    if (!outcome.ok) report?.(outcome)
  }
  for (const step of steps) await run(step)
  if (pendingWrites.size || writeFailure) await run({ name: 'pending-writes', run: drainWrites })
  return outcomes
}

export function shutdownPending(): Promise<ShutdownOutcome[]> | undefined {
  return activeRun
}

export function runShutdownSteps(
  steps: ShutdownStep[],
  report?: (outcome: ShutdownOutcome) => void,
  options?: ShutdownOptions
): Promise<ShutdownOutcome[]> {
  if (activeRun) return activeRun
  writeFailure = undefined
  const task = runAll(steps, report, options)
  activeRun = task
  void task.finally(() => {
    if (activeRun === task) activeRun = undefined
  }).catch(() => {})
  return task
}
