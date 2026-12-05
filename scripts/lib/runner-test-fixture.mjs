export function makeRunnerAgent({ calls: extraCalls, ...overrides } = {}) {
  const calls = { start: 0, stop: 0, switchSession: [], newSession: 0, ...extraCalls }
  return {
    calls,
    state: { sessionId: 's', sessionFile: undefined, isAgentRunning: false, isStreaming: false, isCompacting: false, cwd: 'C:/p' },
    pending: 0,
    bashRunning: false,
    queue: { steering: [], followUp: [] },
    getState() {
      return this.state
    },
    getPendingUiCount() {
      return this.pending
    },
    hasRunningBash() {
      return this.bashRunning
    },
    getConn() {
      return { state: 'ready', detail: '' }
    },
    setRunnerGeneration(generation) {
      this.capabilityGeneration = generation
    },
    async start() {
      calls.start++
      return { ok: true }
    },
    async stop() {
      calls.stop++
    },
    async switchSession(p) {
      calls.switchSession.push(p)
      this.state = { ...this.state, sessionFile: p }
      return { ok: true }
    },
    async newSession() {
      calls.newSession++
      this.state = { ...this.state, sessionFile: undefined }
      return { ok: true }
    },
    queueSnapshot() {
      return structuredClone(this.queue)
    },
    async restoreQueueSnapshot(snapshot) {
      this.queue = structuredClone(snapshot)
      return { ok: true }
    },
    ...overrides
  }
}
