import type { AgentController } from './agent'
import type { RunnerRegistry } from './runners'
import type { SessionChainStore } from './session-chain-service'
import type { readChainMessages } from './session-history'
import type { getSettings } from './settings'
import type { MainPush } from '../shared/ipc'
import type { OpenedWorktree } from './isolation-view'

export interface SessionHost {
  runners(): RunnerRegistry | null
  ac(): AgentController | null
  sessionChains: SessionChainStore
  push(msg: MainPush): void
  pushRunners(): void
  pushRunnerSnapshot(id: string, opts?: { chainHistory?: boolean }): Promise<void>
  validateCwd(cwd: unknown): Promise<{ ok: true; cwd: string } | { ok: false; error: string }>
  relocateMissingCwd?(missing: string): Promise<string | null>
  startAgent(restore?: { sessionFile?: string }): Promise<{ ok: boolean; error?: string }>
  rememberRunnerSession(
    result: { ok: boolean; id?: string; sessionId?: string },
    target: { sessionFile?: string; projectId?: string; scope?: 'global' | 'project' | 'pending'; cwd: string }
  ): Promise<void>
  openSessionWorktree(cwd: string, onCheckout?: (branch: string) => void): Promise<OpenedWorktree | { ok: false; error: string }>
  busySubagents?(): ReadonlySet<string>
  sessionWorktrees?(): Promise<{ cwd: string; branch: string }[]>
  readHistoryWithArtifacts(sessionFile: string, liveRunId?: string): ReturnType<typeof readChainMessages>
  readHistoryTail?(sessionFile: string): ReturnType<typeof readChainMessages>
  historyPreviewVersion(sessionFile: string): Promise<string | undefined>
  projectIdForCwd(settings: Awaited<ReturnType<typeof getSettings>>, cwd: string): string | undefined
  exclusiveMemoriesForSessions?(sessionIds: ReadonlySet<string>): Promise<Array<{ id: string; text: string }>>
  softForgetMemories?(ids: readonly string[]): Promise<string[]>
  restoreSoftForgottenMemories?(archivedIds: readonly string[]): Promise<void>
}
