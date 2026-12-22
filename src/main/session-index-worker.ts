import { createSessionIndex, runSessionIndexJob, type SessionIndex, type SessionIndexJob } from './session-index'

export interface SessionIndexRequest {
  id: string
  sessionsDir: string
  indexFile: string
  job: SessionIndexJob
}

let index: SessionIndex | null = null

const port = process.parentPort
port.on('message', (event: { data: unknown }) => {
  const request = event.data as SessionIndexRequest | null
  if (!request || typeof request !== 'object' || typeof request.id !== 'string') return
  index ??= createSessionIndex({ sessionsDir: request.sessionsDir, indexFile: request.indexFile })
  void runSessionIndexJob(index, request.job).then(
    (value) => port.postMessage({ id: request.id, value }),
    (error: unknown) => port.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  )
})
