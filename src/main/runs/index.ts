import { RunPublisher, type RunUpdatePayload } from './publisher'
import { RunRegistry, type RunError, type RunRegistryOptions } from './registry'
import { SessionCodeStore } from './session-codes'

export interface RunPipelineOptions {
  root?: string
  codes?: SessionCodeStore
  publish?: (payload: RunUpdatePayload) => void
  onError?: (error: RunError) => void
  now?: () => number
  newRunId?: () => string
  batchMs?: number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

export interface RunPipeline {
  registry: RunRegistry
  codes: SessionCodeStore
  publisher: RunPublisher | null
  dispose(): Promise<void>
}

export async function createRunPipeline(options: RunPipelineOptions = {}): Promise<RunPipeline> {
  const root = options.root
  const codes = options.codes ?? new SessionCodeStore(root ? { root } : {})
  await codes.load()

  const publisher = options.publish
    ? new RunPublisher({
        emit: options.publish,
        ...(options.batchMs !== undefined ? { intervalMs: options.batchMs } : {}),
        ...(options.setTimeout ? { setTimeout: options.setTimeout } : {}),
        ...(options.clearTimeout ? { clearTimeout: options.clearTimeout } : {})
      })
    : null

  const registryOptions: RunRegistryOptions = {
    codes,
    ...(options.now ? { now: options.now } : {}),
    ...(options.newRunId ? { newRunId: options.newRunId } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
    onChange: (change) => publisher?.pushChange(change)
  }
  const registry = new RunRegistry(registryOptions)

  return {
    registry,
    codes,
    publisher,
    async dispose() {
      publisher?.dispose()
      registry.dispose()
      await codes.whenIdle()
    }
  }
}

export { RunRegistry } from './registry'
export type { RunChange, RunContext, RunError, RunRegistryOptions } from './registry'
export { RunPublisher } from './publisher'
export type { RunPublisherOptions, RunUpdatePayload } from './publisher'
export { SessionCodeStore, formatRunCode, sessionCodesPath } from './session-codes'
export type { CodeKind, SessionCodeEntry } from './session-codes'
export { signalsFromPiEvent, runSignalFromUiRequest, runSignalFromUiResolved, runSignalFromDangerConfirmation, runSignalFromPiExit } from './pi-events'
export { subagentModel, subagentRunContext, subagentScopeId } from './subagent'
export type { SubagentRunIdentity } from './subagent'
